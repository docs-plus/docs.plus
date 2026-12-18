import type { Context } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import type { ContentfulStatusCode } from 'hono/utils/http-status'

import { config } from '../../config/env'
import { fail } from '../../http/envelope'
import {
  hasRoleAtLeast,
  resolveCallerDocumentAccess,
  resolveGeneralAccess
} from '../../lib/documentAccess'
import { mediaServiceLogger } from '../../lib/logger'
import {
  MEDIA_SESSION_COOKIE,
  MEDIA_SESSION_PATH,
  MEDIA_SESSION_TTL_S,
  signMediaSession,
  verifyMediaSession
} from '../../lib/mediaSession'
import type { AppContext } from '../../types/hono.types'
import * as mediaService from '../services/media.service'
import {
  authUnavailableResponse,
  deniedAccessResponse,
  handleControllerError
} from './httpResponses'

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
  mediaServiceLogger.info(context, 'Client closed request during media upload')
  return fail(c, 499 as ContentfulStatusCode, 'CLIENT_CLOSED_REQUEST', 'Client closed request')
}

export const getMedia = async (c: AppContext): Promise<Response> => {
  const { documentId, mediaId } = c.req.param()
  if (documentId === undefined || mediaId === undefined) {
    return fail(c, 400, 'VALIDATION_ERROR', 'Missing document or media id')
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
      const resolution = await resolveCallerDocumentAccess(
        prisma,
        documentId,
        meta,
        { userId: uid },
        { want: 'read' }
      )
      if (resolution.status !== 'allow') return fail(c, 404, 'NOT_FOUND', 'Document not found')
    }

    const res = await mediaService.getMedia(documentId, mediaId, c)
    if (isInviteOnly) res.headers.set('Cache-Control', 'private, no-cache')
    return res
  } catch (error) {
    return handleControllerError(
      c,
      mediaServiceLogger,
      error,
      { documentId, mediaId },
      'Media operation failed'
    )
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
  if (documentId === undefined) {
    return fail(c, 400, 'VALIDATION_ERROR', 'Missing document id')
  }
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
    const resolution = await resolveCallerDocumentAccess(prisma, documentId, meta, caller, {
      want: 'write'
    })
    if (resolution.status !== 'allow') {
      return deniedAccessResponse(c, resolution) ?? authUnavailableResponse(c)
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
      return fail(c, 400, 'VALIDATION_ERROR', 'No valid file was uploaded')
    }

    const result = await mediaService.uploadMedia(documentId, mediaFile)
    return c.json(result, 201)
  } catch (error) {
    return handleControllerError(
      c,
      mediaServiceLogger,
      error,
      { documentId, userId },
      'Media operation failed'
    )
  }
}
