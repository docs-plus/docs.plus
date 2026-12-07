import type { Context } from 'hono'

import { authUnavailableResponse } from '../../../api/middleware/auth'
import { fail, ok } from '../../../http/envelope'
import { clientAddress } from '../../../lib/clientAddress'
import { isMirrorUnavailableError } from '../../../lib/documentAccessMirror'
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
  updateEmailInviteRole,
  updateInviteLinkExpiry
} from '../infra/inviteStore'
import {
  readDocumentPeople,
  revokeDocumentGrant,
  transitionToInviteOnly,
  updateDocumentSettings,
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

type SharingErrorOutcome =
  | { status: 'unconfigured' }
  | { status: 'not-found' }
  | { status: 'link-not-found' }
  | { status: 'invite-not-found' }
  | { status: 'grant-not-found' }
  | { status: 'unavailable' }
  | { status: 'mail-unavailable' }
  | { status: 'private-denied'; access: 'sign-in-required' | 'denied' }
  | { status: 'open-document' }
  | { status: 'forbidden' }
  | { status: 'owner-immutable' }
  | { status: 'role-not-above-floor' }
  | { status: 'grant-limit-exceeded' }
  | { status: 'invalid' }
  | { status: 'document-unavailable' }
  | { status: 'email-mismatch-forbidden' }
  | { status: 'suppressed' }
  | { status: 'rate-limit-unavailable' }
  | { status: 'rate-limited'; retryAfter: number }

type OutcomeMessages = Partial<Record<'open-document' | 'forbidden' | 'owner-immutable', string>>

const respondOutcome = <T>(
  c: Context,
  outcome: { status: 'ok'; data: T } | SharingErrorOutcome,
  options: { cacheControl?: string; messages?: OutcomeMessages } = {}
): Response => {
  if (outcome.status === 'ok') {
    if (options.cacheControl) c.header('Cache-Control', options.cacheControl)
    return ok(c, outcome.data)
  }

  switch (outcome.status) {
    case 'unconfigured':
      return fail(c, 503, 'SERVICE_UNAVAILABLE', 'Invites are not configured')
    case 'not-found':
      return fail(c, 404, 'NOT_FOUND', 'Document not found')
    case 'link-not-found':
      return fail(c, 404, 'NOT_FOUND', 'Invite link not found')
    case 'invite-not-found':
      return fail(c, 404, 'NOT_FOUND', 'Pending invitation not found')
    case 'grant-not-found':
      return fail(c, 404, 'NOT_FOUND', 'Access grant not found')
    case 'unavailable':
      return authUnavailableResponse(c)
    case 'mail-unavailable':
      return fail(
        c,
        503,
        'SERVICE_UNAVAILABLE',
        'Invitation email could not be queued; retry shortly'
      )
    case 'private-denied':
      return c.json(
        {
          success: false,
          error: { code: 'FORBIDDEN', message: 'This document is private' },
          access: outcome.access
        },
        403
      )
    case 'open-document':
      return fail(
        c,
        400,
        'BAD_REQUEST',
        options.messages?.['open-document'] ?? 'Cannot change access on an open document'
      )
    case 'forbidden':
      return fail(
        c,
        403,
        'FORBIDDEN',
        options.messages?.forbidden ?? 'Only the owner or full-access members can manage access'
      )
    case 'owner-immutable':
      return fail(
        c,
        400,
        'BAD_REQUEST',
        options.messages?.['owner-immutable'] ?? 'Cannot change the document owner role'
      )
    case 'role-not-above-floor':
      return fail(
        c,
        400,
        'BAD_REQUEST',
        'Invite link role must be higher than the document general access'
      )
    case 'grant-limit-exceeded':
      return fail(
        c,
        400,
        'BAD_REQUEST',
        `A document can have at most ${MAX_DOCUMENT_GRANTS} people with access`
      )
    case 'invalid':
      return fail(c, 404, 'NOT_FOUND', 'Invite link is invalid or has expired')
    case 'document-unavailable':
      return fail(c, 410, 'DOCUMENT_UNAVAILABLE', 'This document is no longer available')
    case 'email-mismatch-forbidden':
      return fail(
        c,
        403,
        'EMAIL_MISMATCH_FORBIDDEN',
        'Full access invitations require signing in with the invited email address'
      )
    case 'suppressed':
      return fail(c, 400, 'BAD_REQUEST', 'Cannot send email to a suppressed address')
    case 'rate-limit-unavailable':
      return fail(c, 503, 'SERVICE_UNAVAILABLE', 'Rate limiter unavailable; retry shortly')
    case 'rate-limited':
      c.header('Retry-After', outcome.retryAfter.toString())
      return fail(c, 429, 'RATE_LIMIT_EXCEEDED', 'Too many requests; try again later')
  }
}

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

const PRIVATE_NO_STORE = 'private, no-store'

const INVITE_LINK_MESSAGES: OutcomeMessages = {
  'open-document': 'Cannot manage invite links on an open document',
  forbidden: 'Only the owner or full-access members can manage invite links'
}

const EMAIL_INVITE_MESSAGES: OutcomeMessages = {
  'open-document': 'Cannot manage invitations on an open document',
  forbidden: 'Only the owner or full-access members can manage invitations'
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
        return respondOutcome(c, outcome, { cacheControl: PRIVATE_NO_STORE })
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
        return respondOutcome(c, outcome, {
          messages: { forbidden: 'Only the document owner can change general access' }
        })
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
        return respondOutcome(c, outcome, {
          messages: {
            'open-document': 'Cannot make an open document invite only',
            forbidden: 'Only the document owner can switch to invite only'
          }
        })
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
        return respondOutcome(c, outcome, {
          messages: { 'open-document': 'Cannot manage access on an open document' }
        })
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
        return respondOutcome(c, outcome, {
          messages: {
            'owner-immutable': 'The document owner cannot leave their own document',
            forbidden: 'Forbidden'
          }
        })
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
        return respondOutcome(c, outcome, {
          messages: {
            'open-document': 'Cannot manage access on an open document',
            'owner-immutable': 'Cannot remove the document owner'
          }
        })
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
        return respondOutcome(c, outcome, {
          cacheControl: PRIVATE_NO_STORE,
          messages: INVITE_LINK_MESSAGES
        })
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
        return respondOutcome(c, outcome, {
          cacheControl: PRIVATE_NO_STORE,
          messages: INVITE_LINK_MESSAGES
        })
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
        return respondOutcome(c, outcome, {
          cacheControl: PRIVATE_NO_STORE,
          messages: INVITE_LINK_MESSAGES
        })
      } catch (error) {
        return handleSharingError(c, deps, error, { documentId, role })
      }
    },

    postInvitePreview: async (c: Context): Promise<Response> => {
      c.header('Cache-Control', 'no-store')
      const ipKey = clientAddress(c) ?? 'loopback'
      const budget = await consumeRateLimit('preview', ipKey)
      if (budget.kind === 'unavailable')
        return respondOutcome(c, { status: 'rate-limit-unavailable' })
      if (budget.kind === 'limited') {
        return respondOutcome(c, { status: 'rate-limited', retryAfter: budget.retryAfter })
      }

      const { token } = getValidJson<PostInvitePreviewInput>(c)
      const user = c.get('user')

      try {
        const outcome = await previewInvite(deps, {
          token,
          callerEmail: user?.email ?? null,
          isAnonymous: user?.is_anonymous === true
        })
        return respondOutcome(c, outcome)
      } catch (error) {
        return handleSharingError(c, deps, error, { route: 'invites/preview' })
      }
    },

    postInviteRedeem: async (c: Context): Promise<Response> => {
      c.header('Cache-Control', 'no-store')
      const callerId = c.get('userId') as string
      const callerEmail = c.get('user')?.email ?? null

      const budget = await consumeRateLimit('redeem', callerId)
      if (budget.kind === 'unavailable')
        return respondOutcome(c, { status: 'rate-limit-unavailable' })
      if (budget.kind === 'limited') {
        return respondOutcome(c, { status: 'rate-limited', retryAfter: budget.retryAfter })
      }

      const { token, confirmMismatch } = getValidJson<PostInviteRedeemInput>(c)

      try {
        const outcome = await redeemInvite(deps, {
          token,
          callerId,
          callerEmail,
          confirmMismatch
        })
        return respondOutcome(c, outcome)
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
        return respondOutcome(c, outcome, {
          messages: {
            'open-document': 'Cannot invite people to an open document',
            forbidden: 'Only the owner or full-access members can invite people'
          }
        })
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
        return respondOutcome(c, outcome, { messages: EMAIL_INVITE_MESSAGES })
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
        return respondOutcome(c, outcome, { messages: EMAIL_INVITE_MESSAGES })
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
        return respondOutcome(c, outcome, { messages: EMAIL_INVITE_MESSAGES })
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
        return respondOutcome(c, outcome, {
          messages: {
            'open-document': 'Cannot change settings on an open document',
            forbidden: 'Only the document owner can change document settings'
          }
        })
      } catch (error) {
        return handleSharingError(c, deps, error, { documentId })
      }
    }
  }
}
