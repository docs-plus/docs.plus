import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { Logger } from 'pino'

import { fail } from '../../http/envelope'
import type { DocumentAccessResolution } from '../../lib/documentAccess'
import { AppError, getErrorResponse } from '../../lib/errors'
import * as instrument from '../../lib/instrument'
import { authUnavailableResponse } from '../middleware/auth'

export { authUnavailableResponse }

export interface PrivateGateRequestState {
  hasPendingRequest?: boolean
  cooldownUntil?: string | null
}

// The one response the house envelope cannot build: a top-level `access` hint the
// webapp gate reads to pick its CTA. Widening `fail` for one caller is the wrong trade.
export const privateGateResponse = (
  c: Context,
  access: 'sign-in-required' | 'denied',
  requestState?: PrivateGateRequestState
): Response =>
  c.json(
    {
      success: false,
      error: { code: 'FORBIDDEN', message: 'This document is private' },
      access,
      ...(access === 'denied' && requestState
        ? {
            hasPendingRequest: Boolean(requestState.hasPendingRequest),
            cooldownUntil: requestState.cooldownUntil ?? null
          }
        : {})
    },
    403
  )

export const deniedAccessResponse = (
  c: Context,
  resolution: DocumentAccessResolution,
  requestState?: PrivateGateRequestState
): Response | null => {
  if (resolution.status === 'allow') return null
  if (resolution.status === 'not-found') return fail(c, 404, 'NOT_FOUND', 'Document not found')
  if (resolution.status === 'unavailable') return authUnavailableResponse(c)
  return privateGateResponse(c, resolution.status, requestState)
}

export const handleControllerError = (
  c: Context,
  logger: Logger,
  error: unknown,
  context: Record<string, unknown> = {},
  message = 'Operation failed'
): Response => {
  const statusCode = (error instanceof AppError ? error.statusCode : 500) as ContentfulStatusCode
  if (statusCode >= 500) {
    logger.error({ err: error, ...context }, message)
  } else {
    logger.warn({ err: error, ...context }, message)
  }
  instrument.captureHttpError(error, { extra: context })
  return c.json(
    getErrorResponse(error instanceof Error ? error : new Error(String(error))),
    statusCode
  )
}
