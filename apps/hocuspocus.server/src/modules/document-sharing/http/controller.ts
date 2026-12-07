import type { Context } from 'hono'

import { authUnavailableResponse } from '../../../api/middleware/auth'
import { fail, ok } from '../../../http/envelope'
import { clientAddress } from '../../../lib/clientAddress'
import { AppError, getErrorResponse } from '../../../lib/errors'
import { captureHttpError } from '../../../lib/instrument'
import { createFailClosedInviteRateLimiter } from '../infra/inviteRateLimit'
import {
  createEmailInvites,
  createOrGetInviteLink,
  previewInvite,
  redeemInvite,
  resendEmailInvite,
  resetInviteLink,
  revokeEmailInvite,
  updateDocumentSettings,
  updateEmailInviteRole,
  updateInviteLinkExpiry
} from '../infra/inviteStore'
import {
  isMirrorUnavailableError,
  readDocumentPeople,
  revokeDocumentGrant,
  transitionToInviteOnly,
  updateGeneralAccess,
  upsertDocumentGrant
} from '../infra/sharingStore'
import {
  type InitDeps,
  type InviteLinkExpiryDays,
  type InviteLinkRole,
  MAX_DOCUMENT_GRANTS
} from '../types'
import {
  inviteLinkExpiryDaysSchema,
  type PatchEmailInviteInput,
  type PatchGrantInput,
  type PatchInviteLinkInput,
  type PostEmailInvitesInput,
  type PostInviteLinkInput,
  type PostInviteOnlyInput,
  type PostInvitePreviewInput,
  type PostInviteRedeemInput,
  type PutDocumentSettingsInput,
  type PutGeneralAccessInput
} from './schema'

const getValidJson = <T>(c: Context): T => (c.req as any).valid('json') as T

const privateGateResponse = (c: Context, access: 'sign-in-required' | 'denied') =>
  c.json(
    { success: false, error: { code: 'FORBIDDEN', message: 'This document is private' }, access },
    403
  )

const rateLimitedResponse = (c: Context, retryAfter: number) => {
  c.header('Retry-After', retryAfter.toString())
  return fail(c, 429, 'RATE_LIMIT_EXCEEDED', 'Too many requests; try again later')
}

const rateLimitUnavailableResponse = (c: Context) =>
  fail(c, 503, 'SERVICE_UNAVAILABLE', 'Rate limiter unavailable; retry shortly')

const inviteUnconfiguredResponse = (c: Context) =>
  fail(c, 503, 'SERVICE_UNAVAILABLE', 'Invites are not configured')

const invalidInviteResponse = (c: Context) =>
  fail(c, 404, 'NOT_FOUND', 'Invite link is invalid or has expired')

const handleSharingError = (
  c: Context,
  deps: InitDeps,
  error: unknown,
  context: Record<string, unknown>
): Response => {
  if (isMirrorUnavailableError(error)) {
    deps.logger.warn({ err: error, ...context }, 'Document sharing dependency unavailable')
    return fail(c, 503, 'SERVICE_UNAVAILABLE', error.message)
  }
  deps.logger.error({ err: error, ...context }, 'Document sharing operation failed')
  captureHttpError(error, { extra: context })
  const status = (error instanceof AppError ? error.statusCode : 500) as 400 | 404 | 500 | 503
  return c.json(getErrorResponse(error instanceof Error ? error : new Error(String(error))), status)
}

const parseOptionalResetExpiryDays = async (
  c: Context
): Promise<{ ok: true; expiryDays?: InviteLinkExpiryDays } | { ok: false }> => {
  const text = await c.req.text()
  if (!text.trim()) return { ok: true, expiryDays: undefined }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false }
  }
  if (typeof parsed !== 'object' || parsed === null) return { ok: false }
  const raw = (parsed as Record<string, unknown>).expiryDays
  if (raw === undefined) return { ok: true, expiryDays: undefined }
  const checked = inviteLinkExpiryDaysSchema.safeParse(raw)
  return checked.success ? { ok: true, expiryDays: checked.data } : { ok: false }
}

export const createSharingHandlers = (deps: InitDeps) => {
  const consumeRateLimit = deps.consumeRateLimit ?? createFailClosedInviteRateLimiter(deps.redis)

  return {
    getPeople: async (c: Context): Promise<Response> => {
      const documentId = c.req.param('documentId') as string
      const requesterId = c.get('userId') as string
      const isAnonymous = c.get('user')?.is_anonymous === true

      try {
        const outcome = await readDocumentPeople(deps, { documentId, requesterId, isAnonymous })
        if (outcome.status === 'not-found') return fail(c, 404, 'NOT_FOUND', 'Document not found')
        if (outcome.status === 'unavailable') return authUnavailableResponse(c)
        if (outcome.status === 'private-denied') return privateGateResponse(c, outcome.access)

        c.header('Cache-Control', 'private, no-store')
        return ok(c, outcome.data)
      } catch (error) {
        return handleSharingError(c, deps, error, { documentId })
      }
    },

    putGeneralAccess: async (c: Context): Promise<Response> => {
      const documentId = c.req.param('documentId') as string
      const requesterId = c.get('userId') as string
      const { generalAccess } = getValidJson<PutGeneralAccessInput>(c)

      try {
        const outcome = await updateGeneralAccess(deps, { documentId, requesterId, generalAccess })
        if (outcome.status === 'not-found') return fail(c, 404, 'NOT_FOUND', 'Document not found')
        if (outcome.status === 'open-document') {
          return fail(c, 400, 'BAD_REQUEST', 'Cannot change access on an open document')
        }
        if (outcome.status === 'forbidden') {
          return fail(c, 403, 'FORBIDDEN', 'Only the document owner can change general access')
        }
        return ok(c, outcome.data)
      } catch (error) {
        return handleSharingError(c, deps, error, { documentId })
      }
    },

    postInviteOnly: async (c: Context): Promise<Response> => {
      const documentId = c.req.param('documentId') as string
      const requesterId = c.get('userId') as string
      const { keep } = getValidJson<PostInviteOnlyInput>(c)

      try {
        const outcome = await transitionToInviteOnly(deps, { documentId, requesterId, keep })
        if (outcome.status === 'not-found') return fail(c, 404, 'NOT_FOUND', 'Document not found')
        if (outcome.status === 'open-document') {
          return fail(c, 400, 'BAD_REQUEST', 'Cannot make an open document invite only')
        }
        if (outcome.status === 'forbidden') {
          return fail(c, 403, 'FORBIDDEN', 'Only the document owner can switch to invite only')
        }
        if (outcome.status === 'grant-limit-exceeded') {
          return fail(
            c,
            400,
            'BAD_REQUEST',
            `A document can have at most ${MAX_DOCUMENT_GRANTS} people with access`
          )
        }
        return ok(c, outcome.data)
      } catch (error) {
        return handleSharingError(c, deps, error, { documentId })
      }
    },

    patchGrant: async (c: Context): Promise<Response> => {
      const documentId = c.req.param('documentId') as string
      const targetUserId = c.req.param('userId') as string
      const requesterId = c.get('userId') as string
      const { role } = getValidJson<PatchGrantInput>(c)

      try {
        const outcome = await upsertDocumentGrant(deps, {
          documentId,
          requesterId,
          targetUserId,
          role
        })
        if (outcome.status === 'not-found') return fail(c, 404, 'NOT_FOUND', 'Document not found')
        if (outcome.status === 'unavailable') return authUnavailableResponse(c)
        if (outcome.status === 'open-document') {
          return fail(c, 400, 'BAD_REQUEST', 'Cannot manage access on an open document')
        }
        if (outcome.status === 'forbidden') {
          return fail(
            c,
            403,
            'FORBIDDEN',
            'Only the owner or full-access members can manage access'
          )
        }
        if (outcome.status === 'owner-immutable') {
          return fail(c, 400, 'BAD_REQUEST', 'Cannot change the document owner role')
        }
        if (outcome.status === 'grant-limit-exceeded') {
          return fail(
            c,
            400,
            'BAD_REQUEST',
            `A document can have at most ${MAX_DOCUMENT_GRANTS} people with access`
          )
        }
        return ok(c, outcome.data)
      } catch (error) {
        return handleSharingError(c, deps, error, { documentId, targetUserId })
      }
    },

    deleteOwnGrant: async (c: Context): Promise<Response> => {
      const documentId = c.req.param('documentId') as string
      const requesterId = c.get('userId') as string

      try {
        const outcome = await revokeDocumentGrant(deps, {
          documentId,
          requesterId,
          targetUserId: requesterId,
          selfLeave: true
        })
        if (outcome.status === 'not-found') return fail(c, 404, 'NOT_FOUND', 'Document not found')
        if (outcome.status === 'owner-immutable') {
          return fail(c, 400, 'BAD_REQUEST', 'The document owner cannot leave their own document')
        }
        if (outcome.status === 'grant-not-found') {
          return fail(c, 404, 'NOT_FOUND', 'Access grant not found')
        }
        if (outcome.status === 'unavailable') return authUnavailableResponse(c)
        if (outcome.status === 'open-document' || outcome.status === 'forbidden') {
          return fail(c, 403, 'FORBIDDEN', 'Forbidden')
        }
        return ok(c, outcome.data)
      } catch (error) {
        return handleSharingError(c, deps, error, { documentId, requesterId })
      }
    },

    deleteGrant: async (c: Context): Promise<Response> => {
      const documentId = c.req.param('documentId') as string
      const targetUserId = c.req.param('userId') as string
      const requesterId = c.get('userId') as string

      try {
        const outcome = await revokeDocumentGrant(deps, {
          documentId,
          requesterId,
          targetUserId,
          selfLeave: false
        })
        if (outcome.status === 'not-found') return fail(c, 404, 'NOT_FOUND', 'Document not found')
        if (outcome.status === 'unavailable') return authUnavailableResponse(c)
        if (outcome.status === 'open-document') {
          return fail(c, 400, 'BAD_REQUEST', 'Cannot manage access on an open document')
        }
        if (outcome.status === 'forbidden') {
          return fail(
            c,
            403,
            'FORBIDDEN',
            'Only the owner or full-access members can manage access'
          )
        }
        if (outcome.status === 'owner-immutable') {
          return fail(c, 400, 'BAD_REQUEST', 'Cannot remove the document owner')
        }
        if (outcome.status === 'grant-not-found') {
          return fail(c, 404, 'NOT_FOUND', 'Access grant not found')
        }
        return ok(c, outcome.data)
      } catch (error) {
        return handleSharingError(c, deps, error, { documentId, targetUserId })
      }
    },

    postInviteLink: async (c: Context): Promise<Response> => {
      const documentId = c.req.param('documentId') as string
      const requesterId = c.get('userId') as string
      const { role, expiryDays } = getValidJson<PostInviteLinkInput>(c)

      try {
        const outcome = await createOrGetInviteLink(deps, {
          documentId,
          requesterId,
          role,
          expiryDays
        })
        if (outcome.status === 'unconfigured') return inviteUnconfiguredResponse(c)
        if (outcome.status === 'not-found') return fail(c, 404, 'NOT_FOUND', 'Document not found')
        if (outcome.status === 'unavailable') return authUnavailableResponse(c)
        if (outcome.status === 'open-document') {
          return fail(c, 400, 'BAD_REQUEST', 'Cannot create invite links on an open document')
        }
        if (outcome.status === 'forbidden') {
          return fail(
            c,
            403,
            'FORBIDDEN',
            'Only the owner or full-access members can manage invite links'
          )
        }
        if (outcome.status === 'role-not-above-floor') {
          return fail(
            c,
            400,
            'BAD_REQUEST',
            'Invite link role must be higher than the document general access'
          )
        }
        if (outcome.status === 'link-not-found') {
          return fail(c, 404, 'NOT_FOUND', 'Invite link not found')
        }
        c.header('Cache-Control', 'private, no-store')
        return ok(c, outcome.data)
      } catch (error) {
        return handleSharingError(c, deps, error, { documentId, role })
      }
    },

    patchInviteLink: async (c: Context): Promise<Response> => {
      const documentId = c.req.param('documentId') as string
      const role = c.req.param('role') as InviteLinkRole
      const requesterId = c.get('userId') as string
      const { expiryDays } = getValidJson<PatchInviteLinkInput>(c)

      try {
        const outcome = await updateInviteLinkExpiry(deps, {
          documentId,
          requesterId,
          role,
          expiryDays
        })
        if (outcome.status === 'unconfigured') return inviteUnconfiguredResponse(c)
        if (outcome.status === 'not-found') return fail(c, 404, 'NOT_FOUND', 'Document not found')
        if (outcome.status === 'link-not-found') {
          return fail(c, 404, 'NOT_FOUND', 'Invite link not found')
        }
        if (outcome.status === 'unavailable') return authUnavailableResponse(c)
        if (outcome.status === 'open-document') {
          return fail(c, 400, 'BAD_REQUEST', 'Cannot change invite links on an open document')
        }
        if (outcome.status === 'forbidden') {
          return fail(
            c,
            403,
            'FORBIDDEN',
            'Only the owner or full-access members can manage invite links'
          )
        }
        if (outcome.status === 'role-not-above-floor') {
          return fail(
            c,
            400,
            'BAD_REQUEST',
            'Invite link role must be higher than the document general access'
          )
        }
        c.header('Cache-Control', 'private, no-store')
        return ok(c, outcome.data)
      } catch (error) {
        return handleSharingError(c, deps, error, { documentId, role })
      }
    },

    postResetInviteLink: async (c: Context): Promise<Response> => {
      const documentId = c.req.param('documentId') as string
      const role = c.req.param('role') as InviteLinkRole
      const requesterId = c.get('userId') as string

      const body = await parseOptionalResetExpiryDays(c)
      if (!body.ok) {
        return fail(c, 400, 'VALIDATION_ERROR', 'expiryDays must be 1, 7, or 30')
      }

      try {
        const outcome = await resetInviteLink(deps, {
          documentId,
          requesterId,
          role,
          expiryDays: body.expiryDays,
          consumeResetBudget: (docId) => consumeRateLimit('linkReset', docId)
        })
        if (outcome.status === 'unconfigured') return inviteUnconfiguredResponse(c)
        if (outcome.status === 'not-found') return fail(c, 404, 'NOT_FOUND', 'Document not found')
        if (outcome.status === 'link-not-found') {
          return fail(c, 404, 'NOT_FOUND', 'Invite link not found')
        }
        if (outcome.status === 'unavailable') return authUnavailableResponse(c)
        if (outcome.status === 'open-document') {
          return fail(c, 400, 'BAD_REQUEST', 'Cannot reset invite links on an open document')
        }
        if (outcome.status === 'forbidden') {
          return fail(
            c,
            403,
            'FORBIDDEN',
            'Only the owner or full-access members can manage invite links'
          )
        }
        if (outcome.status === 'role-not-above-floor') {
          return fail(
            c,
            400,
            'BAD_REQUEST',
            'Invite link role must be higher than the document general access'
          )
        }
        if (outcome.status === 'rate-limit-unavailable') return rateLimitUnavailableResponse(c)
        if (outcome.status === 'rate-limited') return rateLimitedResponse(c, outcome.retryAfter)

        c.header('Cache-Control', 'private, no-store')
        return ok(c, outcome.data)
      } catch (error) {
        return handleSharingError(c, deps, error, { documentId, role })
      }
    },

    postInvitePreview: async (c: Context): Promise<Response> => {
      c.header('Cache-Control', 'no-store')
      const ipKey = clientAddress(c) ?? 'loopback'
      const budget = await consumeRateLimit('preview', ipKey)
      if (budget.kind === 'unavailable') return rateLimitUnavailableResponse(c)
      if (budget.kind === 'limited') return rateLimitedResponse(c, budget.retryAfter)

      const { token } = getValidJson<PostInvitePreviewInput>(c)
      const user = c.get('user')

      try {
        const outcome = await previewInvite(deps, {
          token,
          callerEmail: user?.email ?? null,
          isAnonymous: user?.is_anonymous === true
        })
        if (outcome.status === 'unconfigured') return inviteUnconfiguredResponse(c)
        if (outcome.status === 'invalid') return invalidInviteResponse(c)
        return ok(c, outcome.data)
      } catch (error) {
        return handleSharingError(c, deps, error, { route: 'invites/preview' })
      }
    },

    postInviteRedeem: async (c: Context): Promise<Response> => {
      c.header('Cache-Control', 'no-store')
      const callerId = c.get('userId') as string
      const callerEmail = c.get('user')?.email ?? null

      const budget = await consumeRateLimit('redeem', callerId)
      if (budget.kind === 'unavailable') return rateLimitUnavailableResponse(c)
      if (budget.kind === 'limited') return rateLimitedResponse(c, budget.retryAfter)

      const { token, confirmMismatch } = getValidJson<PostInviteRedeemInput>(c)

      try {
        const outcome = await redeemInvite(deps, {
          token,
          callerId,
          callerEmail,
          confirmMismatch
        })
        if (outcome.status === 'unconfigured') return inviteUnconfiguredResponse(c)
        if (outcome.status === 'invalid') return invalidInviteResponse(c)
        if (outcome.status === 'document-unavailable') {
          return fail(c, 410, 'DOCUMENT_UNAVAILABLE', 'This document is no longer available')
        }
        if (outcome.status === 'email-mismatch-forbidden') {
          return fail(
            c,
            403,
            'EMAIL_MISMATCH_FORBIDDEN',
            'Full access invitations require signing in with the invited email address'
          )
        }
        if (outcome.status === 'grant-limit-exceeded') {
          return fail(
            c,
            400,
            'BAD_REQUEST',
            `A document can have at most ${MAX_DOCUMENT_GRANTS} people with access`
          )
        }
        return ok(c, outcome.data)
      } catch (error) {
        return handleSharingError(c, deps, error, { route: 'invites/redeem', callerId })
      }
    },

    postEmailInvites: async (c: Context): Promise<Response> => {
      const documentId = c.req.param('documentId') as string
      const requesterId = c.get('userId') as string
      const requesterEmail = c.get('user')?.email ?? null
      const { emails, role, note, notify } = getValidJson<PostEmailInvitesInput>(c)

      try {
        const outcome = await createEmailInvites(deps, {
          documentId,
          requesterId,
          requesterEmail,
          emails,
          role,
          note,
          notify,
          consumeRateLimit: (key, points) => consumeRateLimit('emailInvite', key, points)
        })
        if (outcome.status === 'unconfigured') return inviteUnconfiguredResponse(c)
        if (outcome.status === 'not-found') return fail(c, 404, 'NOT_FOUND', 'Document not found')
        if (outcome.status === 'unavailable') return authUnavailableResponse(c)
        if (outcome.status === 'open-document') {
          return fail(c, 400, 'BAD_REQUEST', 'Cannot invite people to an open document')
        }
        if (outcome.status === 'forbidden') {
          return fail(
            c,
            403,
            'FORBIDDEN',
            'Only the owner or full-access members can invite people'
          )
        }
        if (outcome.status === 'rate-limit-unavailable') return rateLimitUnavailableResponse(c)
        if (outcome.status === 'rate-limited') return rateLimitedResponse(c, outcome.retryAfter)
        return ok(c, outcome.data)
      } catch (error) {
        return handleSharingError(c, deps, error, { documentId })
      }
    },

    postResendEmailInvite: async (c: Context): Promise<Response> => {
      const documentId = c.req.param('documentId') as string
      const inviteId = c.req.param('inviteId') as string
      const requesterId = c.get('userId') as string

      try {
        const outcome = await resendEmailInvite(deps, {
          documentId,
          inviteId,
          requesterId,
          consumeCooldown: (id) => consumeRateLimit('emailResend', id)
        })
        if (outcome.status === 'unconfigured') return inviteUnconfiguredResponse(c)
        if (outcome.status === 'not-found') return fail(c, 404, 'NOT_FOUND', 'Document not found')
        if (outcome.status === 'invite-not-found') {
          return fail(c, 404, 'NOT_FOUND', 'Pending invitation not found')
        }
        if (outcome.status === 'unavailable') return authUnavailableResponse(c)
        if (outcome.status === 'open-document') {
          return fail(c, 400, 'BAD_REQUEST', 'Cannot resend invitations on an open document')
        }
        if (outcome.status === 'forbidden') {
          return fail(
            c,
            403,
            'FORBIDDEN',
            'Only the owner or full-access members can manage invitations'
          )
        }
        if (outcome.status === 'suppressed') {
          return fail(c, 400, 'BAD_REQUEST', 'Cannot send email to a suppressed address')
        }
        if (outcome.status === 'rate-limit-unavailable') return rateLimitUnavailableResponse(c)
        if (outcome.status === 'rate-limited') return rateLimitedResponse(c, outcome.retryAfter)
        return ok(c, outcome.data)
      } catch (error) {
        return handleSharingError(c, deps, error, { documentId, inviteId })
      }
    },

    patchEmailInvite: async (c: Context): Promise<Response> => {
      const documentId = c.req.param('documentId') as string
      const inviteId = c.req.param('inviteId') as string
      const requesterId = c.get('userId') as string
      const { role } = getValidJson<PatchEmailInviteInput>(c)

      try {
        const outcome = await updateEmailInviteRole(deps, {
          documentId,
          inviteId,
          requesterId,
          role
        })
        if (outcome.status === 'not-found') return fail(c, 404, 'NOT_FOUND', 'Document not found')
        if (outcome.status === 'invite-not-found') {
          return fail(c, 404, 'NOT_FOUND', 'Pending invitation not found')
        }
        if (outcome.status === 'unavailable') return authUnavailableResponse(c)
        if (outcome.status === 'open-document') {
          return fail(c, 400, 'BAD_REQUEST', 'Cannot edit invitations on an open document')
        }
        if (outcome.status === 'forbidden') {
          return fail(
            c,
            403,
            'FORBIDDEN',
            'Only the owner or full-access members can manage invitations'
          )
        }
        return ok(c, outcome.data)
      } catch (error) {
        return handleSharingError(c, deps, error, { documentId, inviteId })
      }
    },

    deleteEmailInvite: async (c: Context): Promise<Response> => {
      const documentId = c.req.param('documentId') as string
      const inviteId = c.req.param('inviteId') as string
      const requesterId = c.get('userId') as string

      try {
        const outcome = await revokeEmailInvite(deps, { documentId, inviteId, requesterId })
        if (outcome.status === 'not-found') return fail(c, 404, 'NOT_FOUND', 'Document not found')
        if (outcome.status === 'invite-not-found') {
          return fail(c, 404, 'NOT_FOUND', 'Pending invitation not found')
        }
        if (outcome.status === 'unavailable') return authUnavailableResponse(c)
        if (outcome.status === 'open-document') {
          return fail(c, 400, 'BAD_REQUEST', 'Cannot cancel invitations on an open document')
        }
        if (outcome.status === 'forbidden') {
          return fail(
            c,
            403,
            'FORBIDDEN',
            'Only the owner or full-access members can manage invitations'
          )
        }
        return ok(c, outcome.data)
      } catch (error) {
        return handleSharingError(c, deps, error, { documentId, inviteId })
      }
    },

    putDocumentSettings: async (c: Context): Promise<Response> => {
      const documentId = c.req.param('documentId') as string
      const requesterId = c.get('userId') as string
      const { agentAccessPolicy } = getValidJson<PutDocumentSettingsInput>(c)

      try {
        const outcome = await updateDocumentSettings(deps, {
          documentId,
          requesterId,
          agentAccessPolicy
        })
        if (outcome.status === 'not-found') return fail(c, 404, 'NOT_FOUND', 'Document not found')
        if (outcome.status === 'open-document') {
          return fail(c, 400, 'BAD_REQUEST', 'Cannot change settings on an open document')
        }
        if (outcome.status === 'forbidden') {
          return fail(c, 403, 'FORBIDDEN', 'Only the document owner can change document settings')
        }
        return ok(c, outcome.data)
      } catch (error) {
        return handleSharingError(c, deps, error, { documentId })
      }
    }
  }
}
