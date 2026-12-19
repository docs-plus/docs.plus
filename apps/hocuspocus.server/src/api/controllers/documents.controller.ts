import { config } from '../../config/env'
import { fail, ok } from '../../http/envelope'
import {
  firstEditOwner,
  resolveCallerDocumentAccess,
  resolveGeneralAccess
} from '../../lib/documentAccess'
import { sendNewDocumentNotification } from '../../lib/email/newDocumentEmail'
import * as instrument from '../../lib/instrument'
import { getJoinedDocumentIds } from '../../lib/joinedDocuments'
import { type ReadLiveSnapshot, readLiveSnapshot } from '../../lib/liveSnapshotClient'
import { documentsControllerLogger } from '../../lib/logger'
import { getOwnerProfile } from '../../lib/profiles'
import { enqueueTrashPurge } from '../../lib/trashPurgeQueue'
import { createDocumentWithContent } from '../../modules/document-content'
import { attachCard, wantsCard } from '../../modules/social-card'
import type {
  CheckSlugQueryInput,
  CreateDocumentInput,
  DocumentQueryInput,
  DocumentTitlesQueryInput,
  RenameSlugInput,
  SetDocumentFavoriteInput,
  TrashPurgeInput,
  TrashRestoreInput,
  UpdateDocumentMetadataInput
} from '../../schemas/document.schema'
import type { SearchDocumentsParams } from '../../types'
import type { AppContext } from '../../types/hono.types'
import { duplicateDocument as duplicateDocumentService } from '../services/documentDuplicate.service'
import * as documentsService from '../services/documents.service'
import { searchDocuments } from '../services/documentSearch.service'
import {
  authUnavailableResponse,
  deniedAccessResponse,
  handleControllerError
} from './httpResponses'

type DocumentHandler = (c: AppContext) => Promise<Response>

/** Deps that open sockets (email queue, Supabase, trash purge queue). Tests hand their own. */
export interface DocumentsControllerDeps {
  notifyNewDocument: typeof sendNewDocumentNotification
  getOwnerProfile: typeof getOwnerProfile
  enqueueTrashPurge?: typeof enqueueTrashPurge
  largeDecodeWaitMs?: number
  readLiveSnapshot?: ReadLiveSnapshot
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
  checkDocumentSlug: DocumentHandler
  renameDocumentSlug: DocumentHandler
}

const getValidJson = <T>(c: AppContext): T => (c.req as any).valid('json') as T
const getValidQuery = <T>(c: AppContext): T => (c.req as any).valid('query') as T

const handleError = (c: AppContext, error: unknown, context: Record<string, unknown> = {}) =>
  handleControllerError(c, documentsControllerLogger, error, context, 'Document operation failed')

// Strict-owner 403 for lifecycle actions; returned directly (not thrown) so it
// stays out of the 5xx Sentry path, mirroring the private-gate/list-owner checks.
const forbiddenResponse = (c: AppContext) =>
  fail(c, 403, 'FORBIDDEN', 'Only the owner can modify this document')

const getDocumentTitles = async (c: AppContext): Promise<Response> => {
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

const EMPTY_CALLER_ACCESS_REQUEST_STATE = {
  hasPendingRequest: false,
  cooldownUntil: null,
  myAccessRequest: null
} as const

const readCallerAccessRequestState = async (
  prisma: AppContext['var']['prisma'],
  documentId: string,
  requesterId: string | undefined,
  isAnonymous: boolean | undefined
): Promise<{
  hasPendingRequest: boolean
  cooldownUntil: string | null
  myAccessRequest: {
    status: 'pending' | 'declined'
    requestedRole: 'edit' | 'comment' | 'view'
    cooldownUntil: string | null
  } | null
}> => {
  if (!requesterId || isAnonymous) {
    return { ...EMPTY_CALLER_ACCESS_REQUEST_STATE }
  }
  try {
    const now = new Date()
    const rows = await prisma.documentAccessRequest.findMany({
      where: {
        documentId,
        requesterUserId: requesterId,
        OR: [{ status: 'pending' }, { status: 'declined', cooldownUntil: { gt: now } }]
      },
      select: { status: true, requestedRole: true, cooldownUntil: true },
      orderBy: { createdAt: 'desc' },
      take: 5
    })
    const pending = rows.find((row) => row.status === 'pending')
    if (pending && pending.requestedRole !== 'full') {
      return {
        hasPendingRequest: true,
        cooldownUntil: null,
        myAccessRequest: {
          status: 'pending',
          requestedRole: pending.requestedRole,
          cooldownUntil: null
        }
      }
    }
    const activeCooldown = rows.find(
      (row) => row.status === 'declined' && row.cooldownUntil && row.cooldownUntil > now
    )
    if (activeCooldown && activeCooldown.cooldownUntil && activeCooldown.requestedRole !== 'full') {
      const iso = activeCooldown.cooldownUntil.toISOString()
      return {
        hasPendingRequest: false,
        cooldownUntil: iso,
        myAccessRequest: {
          status: 'declined',
          requestedRole: activeCooldown.requestedRole,
          cooldownUntil: iso
        }
      }
    }
    return { ...EMPTY_CALLER_ACCESS_REQUEST_STATE }
  } catch {
    return { ...EMPTY_CALLER_ACCESS_REQUEST_STATE }
  }
}

const getDocumentBySlug = async (c: AppContext): Promise<Response> => {
  const prisma = c.get('prisma')
  const docName = c.req.param('docName')
  if (docName === undefined) return fail(c, 400, 'VALIDATION_ERROR', 'Missing document name')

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
    const resolution = await resolveCallerDocumentAccess(prisma, doc.documentId, doc, caller, {
      want: 'full-resolution'
    })

    if (resolution.status !== 'allow') {
      const requestState =
        resolution.status === 'denied' && requesterId && !user?.is_anonymous
          ? await readCallerAccessRequestState(
              prisma,
              doc.documentId,
              requesterId,
              user?.is_anonymous
            )
          : undefined
      return deniedAccessResponse(c, resolution, requestState) ?? authUnavailableResponse(c)
    }

    // Reload survival for read-only in-pad request CTAs: only for signed-in view/comment on owned docs.
    const shouldLoadMyRequest =
      Boolean(doc.ownerId) &&
      Boolean(requesterId) &&
      !user?.is_anonymous &&
      (resolution.effectiveRole === 'view' || resolution.effectiveRole === 'comment')

    // Skip social-card attachment on old link names: GSSP immediately 307-redirects.
    const shouldAttachCard = withCard && !doc.matchedAlias
    const [withCardDoc, myRequestState] = await Promise.all([
      attachCard({
        prisma,
        doc,
        req: c.req,
        kinds: config.socialCard.kinds,
        withCard: shouldAttachCard
      }),
      shouldLoadMyRequest
        ? readCallerAccessRequestState(prisma, doc.documentId, requesterId, user?.is_anonymous)
        : Promise.resolve(null)
    ])
    return ok(c, {
      ...withCardDoc,
      generalAccess: resolution.generalAccess,
      effectiveRole: resolution.effectiveRole,
      storedGrantRole: resolution.storedGrantRole,
      ...(shouldLoadMyRequest ? { myAccessRequest: myRequestState?.myAccessRequest ?? null } : {})
    })
  } catch (error) {
    return handleError(c, error, { docName })
  }
}

const listDocuments = async (c: AppContext): Promise<Response> => {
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

const updateDocument = async (c: AppContext): Promise<Response> => {
  const prisma = c.get('prisma')
  const docId = c.req.param('docId')
  if (docId === undefined) return fail(c, 400, 'VALIDATION_ERROR', 'Missing document id')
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

const deleteDocument = async (c: AppContext): Promise<Response> => {
  const prisma = c.get('prisma')
  const documentId = c.req.param('documentId')
  if (documentId === undefined) return fail(c, 400, 'VALIDATION_ERROR', 'Missing document id')
  const requesterId = c.get('userId') as string | undefined

  try {
    const result = await documentsService.softDeleteDocument(prisma, documentId, requesterId)
    if (!result.authorized) return forbiddenResponse(c)
    return ok(c, undefined)
  } catch (error) {
    return handleError(c, error, { documentId })
  }
}

const restoreDocument = async (c: AppContext): Promise<Response> => {
  const prisma = c.get('prisma')
  const documentId = c.req.param('documentId')
  if (documentId === undefined) return fail(c, 400, 'VALIDATION_ERROR', 'Missing document id')
  const requesterId = c.get('userId') as string | undefined

  try {
    const result = await documentsService.restoreDocument(prisma, documentId, requesterId)
    if (!result.authorized) return forbiddenResponse(c)
    return ok(c, undefined)
  } catch (error) {
    return handleError(c, error, { documentId })
  }
}

const permanentDeleteDocument = async (c: AppContext): Promise<Response> => {
  const prisma = c.get('prisma')
  const documentId = c.req.param('documentId')
  if (documentId === undefined) return fail(c, 400, 'VALIDATION_ERROR', 'Missing document id')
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

const buildPurgeTrash =
  (enqueue: typeof enqueueTrashPurge = enqueueTrashPurge): DocumentHandler =>
  async (c: AppContext): Promise<Response> => {
    // requireUser guarantees userId (401 upstream on a missing/invalid token).
    // Guard again so a falsy owner can never enqueue a cross-tenant empty-all job.
    const requesterId = c.get('userId') as string | undefined
    if (!requesterId) {
      return fail(c, 401, 'UNAUTHORIZED', 'Authentication required')
    }
    const { ids } = getValidJson<TrashPurgeInput>(c)

    try {
      await enqueue({ ownerId: requesterId, ...(ids !== undefined ? { ids } : {}) })
      return c.json({ success: true, data: { queued: true } }, 202)
    } catch (error) {
      documentsControllerLogger.error(
        { err: error, requesterId },
        'Failed to enqueue trash purge job'
      )
      instrument.captureHttpError(error, { extra: { requesterId } })
      return fail(c, 503, 'SERVICE_UNAVAILABLE', 'Trash purge is temporarily unavailable')
    }
  }

const restoreTrash = async (c: AppContext): Promise<Response> => {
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

const setDocumentFavorite = async (c: AppContext): Promise<Response> => {
  const prisma = c.get('prisma')
  const documentId = c.req.param('documentId')
  if (documentId === undefined) return fail(c, 400, 'VALIDATION_ERROR', 'Missing document id')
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

const touchDocumentOpened = async (c: AppContext): Promise<Response> => {
  const prisma = c.get('prisma')
  const documentId = c.req.param('documentId')
  if (documentId === undefined) return fail(c, 400, 'VALIDATION_ERROR', 'Missing document id')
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
  (largeDecodeWaitMs?: number, liveSnapshotReader?: ReadLiveSnapshot): DocumentHandler =>
  async (c: AppContext): Promise<Response> => {
    const prisma = c.get('prisma')
    const documentId = c.req.param('documentId')
    if (documentId === undefined) return fail(c, 400, 'VALIDATION_ERROR', 'Missing document id')
    const user = c.get('user')
    // Guaranteed by requireUser + requireNonAnonymousUser in documents.router.ts.
    const requesterId = c.get('userId') as string

    try {
      const result = await duplicateDocumentService(
        prisma,
        documentId,
        requesterId,
        user?.email,
        largeDecodeWaitMs,
        liveSnapshotReader
      )
      if (result.status === 'unavailable') {
        return authUnavailableResponse(c)
      }
      if (result.status === 'forbidden') {
        return fail(c, 403, 'FORBIDDEN', 'Duplicating this document is disabled')
      }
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

const slugErrorResponse = (
  c: AppContext,
  result:
    | { status: 'invalid'; message: string }
    | { status: 'not-found' }
    | { status: 'forbidden' }
    | { status: 'document-private' }
): Response => {
  switch (result.status) {
    case 'invalid':
      return fail(c, 400, 'VALIDATION_ERROR', result.message)
    case 'not-found':
      return fail(c, 404, 'NOT_FOUND', 'Document not found')
    case 'forbidden':
      return fail(c, 403, 'FORBIDDEN', 'Only the document owner can rename this link')
    case 'document-private':
      return fail(c, 409, 'DOCUMENT_PRIVATE', 'Private documents cannot have a custom link name')
  }
}

const checkDocumentSlug = async (c: AppContext): Promise<Response> => {
  const prisma = c.get('prisma')
  const documentId = c.req.param('documentId')
  if (documentId === undefined) return fail(c, 400, 'VALIDATION_ERROR', 'Missing document id')
  const { name } = getValidQuery<CheckSlugQueryInput>(c)
  const requesterId = c.get('userId') as string

  try {
    const result = await documentsService.checkDocumentSlugAvailability(
      prisma,
      documentId,
      requesterId,
      name
    )
    if (result.status !== 'ok') return slugErrorResponse(c, result)
    c.header('Cache-Control', 'private, no-store')
    return ok(c, { name: result.name, status: result.availability })
  } catch (error) {
    return handleError(c, error, { documentId })
  }
}

const renameDocumentSlug = async (c: AppContext): Promise<Response> => {
  const prisma = c.get('prisma')
  const documentId = c.req.param('documentId')
  if (documentId === undefined) return fail(c, 400, 'VALIDATION_ERROR', 'Missing document id')
  const { name } = getValidJson<RenameSlugInput>(c)
  const requesterId = c.get('userId') as string

  try {
    const result = await documentsService.renameDocumentSlug(prisma, documentId, requesterId, name)
    switch (result.status) {
      case 'invalid':
      case 'not-found':
      case 'forbidden':
      case 'document-private':
        return slugErrorResponse(c, result)
      case 'slug-reserved':
        return fail(c, 409, 'SLUG_RESERVED', 'docs.plus uses this word. Pick another.')
      case 'slug-taken':
        return fail(c, 409, 'SLUG_TAKEN', 'This link name is already taken')
      case 'alias-limit':
        return fail(
          c,
          409,
          'ALIAS_LIMIT',
          'This document has reached the maximum number of old link names'
        )
      case 'ok':
        return ok(c, { slug: result.slug, previousSlug: result.previousSlug })
    }
  } catch (error) {
    return handleError(c, error, { documentId })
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
  purgeTrash: buildPurgeTrash(deps.enqueueTrashPurge),
  restoreTrash,
  setDocumentFavorite,
  touchDocumentOpened,
  duplicateDocument: buildDuplicateDocument(deps.largeDecodeWaitMs, deps.readLiveSnapshot),
  checkDocumentSlug,
  renameDocumentSlug
})

export const defaultDocumentsController = createDocumentsController({
  notifyNewDocument: sendNewDocumentNotification,
  getOwnerProfile,
  enqueueTrashPurge,
  readLiveSnapshot
})
