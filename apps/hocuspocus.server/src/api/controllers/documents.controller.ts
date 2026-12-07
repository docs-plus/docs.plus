import type { Context } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import type { ContentfulStatusCode } from 'hono/utils/http-status'

import { config } from '../../config/env'
import { fail, ok } from '../../http/envelope'
import {
  hasRoleAtLeast,
  loadCallerDocumentGrant,
  resolveDocumentAccess,
  resolveGeneralAccess
} from '../../lib/documentAccess'
import { sendNewDocumentNotification } from '../../lib/email/newDocumentEmail'
import { AppError, getErrorResponse } from '../../lib/errors'
import * as instrument from '../../lib/instrument'
import { getJoinedDocumentIds } from '../../lib/joinedDocuments'
import { documentsControllerLogger } from '../../lib/logger'
import {
  MEDIA_SESSION_COOKIE,
  MEDIA_SESSION_PATH,
  MEDIA_SESSION_TTL_S,
  signMediaSession,
  verifyMediaSession
} from '../../lib/mediaSession'
import { firstEditOwner } from '../../lib/ownerAccess'
import { getOwnerProfile } from '../../lib/profiles'
import { createDocumentWithContent } from '../../modules/document-content'
import { attachCard, wantsCard } from '../../modules/social-card'
import type {
  CreateDocumentInput,
  DocumentQueryInput,
  DocumentTitlesQueryInput,
  SetDocumentFavoriteInput,
  TrashPurgeInput,
  TrashRestoreInput,
  UpdateDocumentMetadataInput
} from '../../schemas/document.schema'
import type { SearchDocumentsParams } from '../../types'
import type { AppContext } from '../../types/hono.types'
import { authUnavailableResponse } from '../middleware/auth'
import { duplicateDocument as duplicateDocumentService } from '../services/documentDuplicate.service'
import * as documentsService from '../services/documents.service'
import { searchDocuments } from '../services/documentSearch.service'
import * as mediaService from '../services/media.service'

type DocumentHandler = (c: AppContext) => Promise<Response>

/** Both fields open sockets — the email queue and Supabase. A test hands its own. */
export interface DocumentsControllerDeps {
  notifyNewDocument: typeof sendNewDocumentNotification
  getOwnerProfile: typeof getOwnerProfile
  largeDecodeWaitMs?: number
}

export interface DocumentsHandlers {
  getDocumentTitles: DocumentHandler
  getDocumentBySlug: DocumentHandler
  listDocuments: DocumentHandler
  createDocument: DocumentHandler
  updateDocument: DocumentHandler
  deleteDocument: DocumentHandler
  restoreDocument: DocumentHandler
  permanentDeleteDocument: DocumentHandler
  purgeTrash: DocumentHandler
  restoreTrash: DocumentHandler
  setDocumentFavorite: DocumentHandler
  touchDocumentOpened: DocumentHandler
  duplicateDocument: DocumentHandler
}

const getValidJson = <T>(c: AppContext): T => (c.req as any).valid('json') as T
const getValidQuery = <T>(c: AppContext): T => (c.req as any).valid('query') as T

export const isRequestBodyAbort = (error: unknown, signal?: AbortSignal): boolean => {
  if (signal?.aborted) return true
  if (!error || typeof error !== 'object') return false
  const err = error as { name?: unknown; code?: unknown }
  return err.name === 'AbortError' || err.code === 'ABORT_ERR'
}

export const clientClosedResponse = (
  c: Context,
  context: Record<string, unknown> = {}
): Response => {
  documentsControllerLogger.info(context, 'Client closed request during media upload')
  return fail(c, 499 as ContentfulStatusCode, 'CLIENT_CLOSED_REQUEST', 'Client closed request')
}

const handleError = (c: AppContext, error: unknown, context: Record<string, unknown> = {}) => {
  documentsControllerLogger.error({ err: error, ...context }, 'Document operation failed')
  const statusCode = (error instanceof AppError ? error.statusCode : 500) as 400 | 404 | 500
  instrument.captureHttpError(error, { extra: context })
  return c.json(
    getErrorResponse(error instanceof Error ? error : new Error(String(error))),
    statusCode
  )
}

// The one response the house envelope cannot build: a top-level `access` hint the
// webapp gate reads to pick its CTA. Widening `fail` for one caller is the wrong trade.
const privateGateResponse = (c: AppContext, access: 'sign-in-required' | 'denied') =>
  c.json(
    { success: false, error: { code: 'FORBIDDEN', message: 'This document is private' }, access },
    403
  )

// Strict-owner 403 for lifecycle actions; returned directly (not thrown) so it
// stays out of the 5xx Sentry path, mirroring the private-gate/list-owner checks.
const forbiddenResponse = (c: AppContext) =>
  fail(c, 403, 'FORBIDDEN', 'Only the owner can modify this document')

export const getDocumentTitles = async (c: AppContext): Promise<Response> => {
  const prisma = c.get('prisma')
  const { ids } = getValidQuery<DocumentTitlesQueryInput>(c)
  // requireUser guarantees userId (401 upstream on a missing or invalid token).
  const requesterId = c.get('userId') as string
  const isAnonymous = c.get('user')?.is_anonymous === true

  try {
    const titles = await documentsService.getDocumentTitles(prisma, ids, requesterId, isAnonymous)
    c.header('Cache-Control', 'private, no-store')
    return ok(c, titles)
  } catch (error) {
    return handleError(c, error, { count: ids.length })
  }
}

export const getDocumentBySlug = async (c: AppContext): Promise<Response> => {
  const prisma = c.get('prisma')
  const docName = c.req.param('docName')
  if (docName === undefined) return c.json({ error: 'Missing document name' }, 400)

  const user = c.get('user')
  const requesterId = c.get('userId')

  try {
    const withCard = wantsCard(c.req, config.socialCard.kinds)
    const doc = await documentsService.getDocumentBySlug(prisma, docName, withCard)

    if (!doc) {
      return ok(c, await documentsService.createDraftDocument(prisma, docName))
    }

    // Soft-deleted → hard 404 (never the draft path): drafting mints a NEW documentId under
    // this still-@unique slug, escaping every doc-scoped seal and colliding on persist.
    if (doc.deletedAt) {
      return fail(c, 404, 'NOT_FOUND', 'Document not found')
    }

    const generalAccess = resolveGeneralAccess(doc)
    if (generalAccess === 'invite' && c.get('authUnavailable')) {
      return authUnavailableResponse(c)
    }

    const caller = { userId: requesterId, isAnonymous: user?.is_anonymous }
    const grantLookup = await loadCallerDocumentGrant(prisma, doc.documentId, caller, doc.ownerId)
    const resolution = resolveDocumentAccess(
      doc,
      caller,
      grantLookup.ok ? grantLookup.grant : null,
      {
        grantLookupFailed: !grantLookup.ok
      }
    )

    if (resolution.status === 'not-found') {
      return fail(c, 404, 'NOT_FOUND', 'Document not found')
    }
    if (resolution.status === 'unavailable') {
      return authUnavailableResponse(c)
    }
    if (resolution.status === 'sign-in-required' || resolution.status === 'denied') {
      return privateGateResponse(c, resolution.status)
    }

    const withCardDoc = await attachCard({
      prisma,
      doc,
      req: c.req,
      kinds: config.socialCard.kinds,
      withCard
    })
    return ok(c, {
      ...withCardDoc,
      generalAccess: resolution.generalAccess,
      effectiveRole: resolution.effectiveRole,
      storedGrantRole: resolution.storedGrantRole
    })
  } catch (error) {
    return handleError(c, error, { docName })
  }
}

export const listDocuments = async (c: AppContext): Promise<Response> => {
  const prisma = c.get('prisma')
  const query = getValidQuery<DocumentQueryInput>(c)
  const requesterId = c.get('userId') as string | undefined

  if (query.ownerId) {
    if (!requesterId) {
      return fail(c, 401, 'UNAUTHORIZED', 'Authentication required')
    }
    if (query.ownerId !== requesterId) {
      return fail(c, 403, 'FORBIDDEN', 'Forbidden')
    }
  }

  // Trash is strictly the caller's own soft-deleted docs — auth-gate it and
  // owner-scope to the token subject (never a client-supplied ownerId).
  const wantsTrash = query.deleted === 'true'
  if (wantsTrash && !requesterId) {
    return fail(c, 401, 'UNAUTHORIZED', 'Authentication required')
  }

  const scope = query.scope
  if (scope) {
    if (!requesterId) {
      if (c.get('authUnavailable')) return authUnavailableResponse(c)
      return fail(c, 401, 'UNAUTHORIZED', 'Authentication required')
    }
    if (wantsTrash) {
      return fail(c, 400, 'BAD_REQUEST', 'scope cannot be combined with deleted=true')
    }
  }

  // Read from the token subject only; a failed read is a 503, never an empty list.
  let membership: SearchDocumentsParams['membership']
  if (requesterId && scope === 'shared') {
    membership = { scope: 'shared', documentIds: [] }
  } else if (requesterId && (scope === 'all' || scope === 'joined')) {
    try {
      membership = { scope, documentIds: await getJoinedDocumentIds(requesterId) }
    } catch (error) {
      documentsControllerLogger.warn({ err: error }, 'Joined documents read failed')
      return fail(c, 503, 'SERVICE_UNAVAILABLE', 'Joined documents are unavailable')
    }
  }

  const limit = parseInt(query.limit || '10', 10)
  const offset = parseInt(query.offset || '0', 10)

  try {
    const result = await searchDocuments(prisma, {
      title: query.title,
      keywords: query.keywords,
      description: query.description,
      ownerId:
        wantsTrash || scope === 'owned' ? requesterId : membership ? undefined : query.ownerId,
      requesterId,
      deleted: wantsTrash,
      membership,
      sort: query.sort,
      limit,
      offset
    })

    return ok(c, result)
  } catch (error) {
    return handleError(c, error)
  }
}

// Only this handler reads a dep, so only this one is a factory. The other twelve
// keep the request-scoped client that `src/index.ts` puts on the context.
const buildCreateDocument =
  (deps: DocumentsControllerDeps): DocumentHandler =>
  async (c) => {
    const prisma = c.get('prisma')
    const body = getValidJson<CreateDocumentInput>(c)
    const user = c.get('user')
    const serviceRole = c.get('serviceRole') === true

    if ((body.content || body.ownerId) && !serviceRole) {
      return fail(c, 403, 'FORBIDDEN', 'content and ownerId require service-role authorization')
    }

    try {
      if (serviceRole && body.content) {
        const outcome = await createDocumentWithContent(prisma, {
          slug: body.slug,
          title: body.title,
          description: body.description,
          keywords: body.keywords,
          content: body.content,
          ownerId: body.ownerId ?? null
        })

        if (outcome.status === 'invalid-content') {
          return fail(c, 422, 'UNPROCESSABLE_ENTITY', outcome.detail)
        }

        const created = outcome.document
        // Parity with the worker's first-save path: without this, API-created
        // documents never reach the operators' new-document stream.
        setImmediate(() => {
          deps
            .notifyNewDocument({
              documentId: created.documentId,
              documentName: created.title || created.slug,
              slug: created.slug,
              creatorId: body.ownerId,
              createdAt: created.createdAt
            })
            .catch((err) => {
              documentsControllerLogger.error(
                { err, documentId: created.documentId },
                'Failed to send new document notification email'
              )
            })
        })

        const ownerProfile = body.ownerId ? await deps.getOwnerProfile(body.ownerId) : null
        return ok(c, { ...created, ownerProfile })
      }

      const doc = await documentsService.createDocument(prisma, {
        slug: body.slug,
        title: body.title,
        description: body.description,
        keywords: body.keywords,
        userId: user?.sub ?? (serviceRole ? body.ownerId : undefined),
        email: user?.email
      })

      return ok(c, doc)
    } catch (error) {
      return handleError(c, error, { slug: body.slug })
    }
  }

export const updateDocument = async (c: AppContext): Promise<Response> => {
  const prisma = c.get('prisma')
  const docId = c.req.param('docId')
  if (docId === undefined) return c.json({ error: 'Missing document id' }, 400)
  const body = getValidJson<UpdateDocumentMetadataInput>(c)
  const user = c.get('user')
  const requesterId = c.get('userId')
  // An anonymous Supabase session carries a `sub`, so it must not claim ownership
  // or flip Private/Read-only on create (same rule as firstEditOwner).
  const createOwnerId = user ? firstEditOwner(user).ownerId : (requesterId ?? null)

  try {
    const doc = await documentsService.updateDocument(
      prisma,
      docId,
      body,
      requesterId,
      createOwnerId
    )
    return ok(c, doc)
  } catch (error) {
    return handleError(c, error, { docId })
  }
}

export const deleteDocument = async (c: AppContext): Promise<Response> => {
  const prisma = c.get('prisma')
  const documentId = c.req.param('documentId')
  if (documentId === undefined) return c.json({ error: 'Missing document id' }, 400)
  const requesterId = c.get('userId') as string | undefined

  try {
    const result = await documentsService.softDeleteDocument(prisma, documentId, requesterId)
    if (!result.authorized) return forbiddenResponse(c)
    return ok(c, undefined)
  } catch (error) {
    return handleError(c, error, { documentId })
  }
}

export const restoreDocument = async (c: AppContext): Promise<Response> => {
  const prisma = c.get('prisma')
  const documentId = c.req.param('documentId')
  if (documentId === undefined) return c.json({ error: 'Missing document id' }, 400)
  const requesterId = c.get('userId') as string | undefined

  try {
    const result = await documentsService.restoreDocument(prisma, documentId, requesterId)
    if (!result.authorized) return forbiddenResponse(c)
    return ok(c, undefined)
  } catch (error) {
    return handleError(c, error, { documentId })
  }
}

export const permanentDeleteDocument = async (c: AppContext): Promise<Response> => {
  const prisma = c.get('prisma')
  const documentId = c.req.param('documentId')
  if (documentId === undefined) return c.json({ error: 'Missing document id' }, 400)
  const requesterId = c.get('userId') as string | undefined

  try {
    const result = await documentsService.permanentlyDeleteDocument(prisma, documentId, requesterId)
    if (result.status === 'forbidden') return forbiddenResponse(c)
    if (result.status === 'not-deleted') {
      return fail(
        c,
        400,
        'BAD_REQUEST',
        'Document must be deleted before it can be permanently removed'
      )
    }
    return ok(c, undefined)
  } catch (error) {
    return handleError(c, error, { documentId })
  }
}

export const purgeTrash = async (c: AppContext): Promise<Response> => {
  const prisma = c.get('prisma')
  // requireUser guarantees userId (401 upstream on a missing/invalid token), so
  // trust it like every sibling handler. The service also guards the empty-all
  // query so a missing owner can never widen the scope.
  const requesterId = c.get('userId') as string
  const { ids } = getValidJson<TrashPurgeInput>(c)

  try {
    const result = await documentsService.purgeTrash(prisma, requesterId, ids)
    return ok(c, result)
  } catch (error) {
    return handleError(c, error, { requesterId })
  }
}

export const restoreTrash = async (c: AppContext): Promise<Response> => {
  const prisma = c.get('prisma')
  // Owner-scoped; { ids } required. requireUser already set userId.
  const requesterId = c.get('userId') as string
  const { ids } = getValidJson<TrashRestoreInput>(c)

  try {
    const result = await documentsService.restoreTrash(prisma, requesterId, ids)
    return ok(c, result)
  } catch (error) {
    return handleError(c, error, { requesterId })
  }
}

export const setDocumentFavorite = async (c: AppContext): Promise<Response> => {
  const prisma = c.get('prisma')
  const documentId = c.req.param('documentId')
  if (documentId === undefined) return c.json({ error: 'Missing document id' }, 400)
  const requesterId = c.get('userId') as string
  const isAnonymous = c.get('user')?.is_anonymous === true
  const { favorite } = getValidJson<SetDocumentFavoriteInput>(c)

  try {
    const result = await documentsService.setDocumentFavorite(
      prisma,
      documentId,
      requesterId,
      favorite,
      isAnonymous
    )
    if (result.status === 'unavailable') return authUnavailableResponse(c)
    if (result.status === 'forbidden') return forbiddenResponse(c)
    if (result.status === 'not-found') {
      return fail(c, 404, 'NOT_FOUND', 'Document not found')
    }
    return ok(c, { documentId: result.documentId, isFavorite: result.isFavorite })
  } catch (error) {
    return handleError(c, error, { documentId })
  }
}

export const touchDocumentOpened = async (c: AppContext): Promise<Response> => {
  const prisma = c.get('prisma')
  const documentId = c.req.param('documentId')
  if (documentId === undefined) return c.json({ error: 'Missing document id' }, 400)
  const requesterId = c.get('userId') as string

  try {
    const result = await documentsService.touchDocumentOpened(prisma, documentId, requesterId)
    if (result.status === 'forbidden') return forbiddenResponse(c)
    if (result.status === 'not-found') {
      return fail(c, 404, 'NOT_FOUND', 'Document not found')
    }
    return ok(c, { documentId: result.documentId })
  } catch (error) {
    return handleError(c, error, { documentId })
  }
}

const DUPLICATE_BUSY_RETRY_SECONDS = '10'

const buildDuplicateDocument =
  (largeDecodeWaitMs?: number): DocumentHandler =>
  async (c: AppContext): Promise<Response> => {
    const prisma = c.get('prisma')
    const documentId = c.req.param('documentId')
    if (documentId === undefined) return c.json({ error: 'Missing document id' }, 400)
    const user = c.get('user')
    // Guaranteed by requireUser + requireNonAnonymousUser in documents.router.ts.
    const requesterId = c.get('userId') as string

    try {
      const result = await duplicateDocumentService(
        prisma,
        documentId,
        requesterId,
        user?.email,
        largeDecodeWaitMs
      )
      if (result.status === 'not-found') {
        return fail(c, 404, 'NOT_FOUND', 'Document not found')
      }
      if (result.status === 'busy') {
        c.header('Retry-After', DUPLICATE_BUSY_RETRY_SECONDS)
        return fail(
          c,
          503,
          'SERVICE_UNAVAILABLE',
          'A large document is being read. Try again shortly.'
        )
      }
      return ok(c, result.document)
    } catch (error) {
      return handleError(c, error, { documentId })
    }
  }

export const duplicateDocument = buildDuplicateDocument()

export const getMedia = async (c: AppContext): Promise<Response> => {
  const { documentId, mediaId } = c.req.param()
  if (documentId === undefined || mediaId === undefined) {
    return c.json({ error: 'Missing document or media id' }, 400)
  }
  const prisma = c.get('prisma')

  try {
    // A missing row still serves: a purge already deleted its objects, and older
    // media sits under ids that never had a row.
    const meta = await prisma.documentMetadata.findUnique({
      where: { documentId },
      select: {
        deletedAt: true,
        generalAccess: true,
        isPrivate: true,
        readOnly: true,
        ownerId: true
      }
    })
    if (meta?.deletedAt) {
      return fail(c, 404, 'NOT_FOUND', 'Document not found')
    }

    const isInviteOnly = meta ? resolveGeneralAccess(meta) === 'invite' : false
    if (meta && isInviteOnly) {
      const uid = verifyMediaSession({
        value: getCookie(c, MEDIA_SESSION_COOKIE),
        secret: config.storage.mediaCookieSecret
      })
      const caller = { userId: uid }
      const grantLookup = await loadCallerDocumentGrant(prisma, documentId, caller, meta.ownerId)
      const resolution = resolveDocumentAccess(
        meta,
        caller,
        grantLookup.ok ? grantLookup.grant : null,
        { grantLookupFailed: !grantLookup.ok }
      )
      if (resolution.status !== 'allow') return fail(c, 404, 'NOT_FOUND', 'Document not found')
    }

    const res = await mediaService.getMedia(documentId, mediaId, c)
    if (isInviteOnly) res.headers.set('Cache-Control', 'private, no-cache')
    return res
  } catch (error) {
    return handleError(c, error, { documentId, mediaId })
  }
}

const mediaCookieOptions = {
  httpOnly: true,
  secure: config.app.env === 'production',
  sameSite: 'Lax',
  path: MEDIA_SESSION_PATH
} as const

export const createMediaSession = async (c: AppContext): Promise<Response> => {
  const secret = config.storage.mediaCookieSecret
  if (!secret) return fail(c, 503, 'SERVICE_UNAVAILABLE', 'Private media is not configured')
  // Guaranteed by requireUser + requireNonAnonymousUser in hypermultimedia.router.ts.
  const userId = c.get('userId') as string

  setCookie(c, MEDIA_SESSION_COOKIE, signMediaSession({ uid: userId, secret }), {
    ...mediaCookieOptions,
    maxAge: MEDIA_SESSION_TTL_S
  })
  return c.body(null, 204)
}

// No auth: after sign-out there is no token, and JavaScript cannot clear an
// HttpOnly cookie itself.
export const clearMediaSession = async (c: AppContext): Promise<Response> => {
  setCookie(c, MEDIA_SESSION_COOKIE, '', { ...mediaCookieOptions, maxAge: 0 })
  return c.body(null, 204)
}

export const uploadMedia = async (c: AppContext): Promise<Response> => {
  const documentId = c.req.param('documentId')
  if (documentId === undefined) return c.json({ error: 'Missing document id' }, 400)
  const prisma = c.get('prisma')
  const user = c.get('user')
  const userId = c.get('userId')

  try {
    // The path segment is the storage prefix, so a session alone parks publicly
    // served bytes under an id no purge path can reach. Same gate the conversion
    // import runs. Residual: a draft anchors on editor focus, so an upload racing
    // that write by under a second 404s — allowing a row-less id reopens the hole.
    const meta = await prisma.documentMetadata.findUnique({
      where: { documentId },
      select: {
        ownerId: true,
        deletedAt: true,
        generalAccess: true,
        isPrivate: true,
        readOnly: true
      }
    })
    if (!meta || meta.deletedAt) {
      return fail(c, 404, 'NOT_FOUND', 'Document not found')
    }
    const caller = { userId, isAnonymous: user?.is_anonymous }
    const needsGrant = resolveGeneralAccess(meta) !== 'edit'
    const grantLookup = needsGrant
      ? await loadCallerDocumentGrant(prisma, documentId, caller, meta.ownerId)
      : { ok: true as const, grant: null }
    const resolution = resolveDocumentAccess(
      meta,
      caller,
      grantLookup.ok ? grantLookup.grant : null,
      { grantLookupFailed: !grantLookup.ok }
    )
    if (resolution.status === 'not-found') {
      return fail(c, 404, 'NOT_FOUND', 'Document not found')
    }
    if (resolution.status === 'unavailable') {
      return authUnavailableResponse(c)
    }
    if (resolution.status === 'sign-in-required' || resolution.status === 'denied') {
      return privateGateResponse(c, resolution.status)
    }
    if (!hasRoleAtLeast(resolution.effectiveRole, 'edit')) {
      return fail(c, 403, 'FORBIDDEN', 'This document is read-only')
    }

    // Only multipart request reads can fail from a client disconnect; storage
    // calls below stay in the outer catch so upstream aborts still alert (#803).
    let formData: FormData
    try {
      formData = await c.req.formData()
    } catch (error) {
      if (isRequestBodyAbort(error, c.req.raw.signal)) {
        return clientClosedResponse(c, { documentId, userId })
      }
      throw error
    }
    const mediaFile = formData.get('mediaFile')

    if (!mediaFile || typeof mediaFile === 'string') {
      return c.json({ error: 'No valid file was uploaded' }, 400)
    }

    const result = await mediaService.uploadMedia(documentId, mediaFile)
    return c.json(result, 201)
  } catch (error) {
    return handleError(c, error, { documentId, userId })
  }
}

export const createDocumentsController = (deps: DocumentsControllerDeps): DocumentsHandlers => ({
  getDocumentTitles,
  getDocumentBySlug,
  listDocuments,
  createDocument: buildCreateDocument(deps),
  updateDocument,
  deleteDocument,
  restoreDocument,
  permanentDeleteDocument,
  purgeTrash,
  restoreTrash,
  setDocumentFavorite,
  touchDocumentOpened,
  duplicateDocument: buildDuplicateDocument(deps.largeDecodeWaitMs)
})

export const defaultDocumentsController = createDocumentsController({
  notifyNewDocument: sendNewDocumentNotification,
  getOwnerProfile
})
