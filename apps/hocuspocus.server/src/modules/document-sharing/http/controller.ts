import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'

import { authUnavailableResponse } from '../../../api/middleware/auth'
import { fail, ok } from '../../../http/envelope'
import { clientAddress } from '../../../lib/clientAddress'
import { isMirrorUnavailableError } from '../../../lib/documentAccessMirror'
import { AppError, getErrorResponse } from '../../../lib/errors'
import { captureHttpError } from '../../../lib/instrument'
import {
  createEmailInvites,
  resendEmailInvite,
  revokeEmailInvite,
  updateEmailInviteRole
} from '../infra/emailInviteStore'
import {
  createOrGetInviteLink,
  resetInviteLink,
  updateInviteLinkExpiry
} from '../infra/inviteLinkStore'
import { createFailClosedInviteRateLimiter } from '../infra/inviteRateLimit'
import { previewInvite, redeemInvite } from '../infra/inviteRedeemStore'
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

interface RespondOutcomeOptions {
  cacheControl?: string
  messages?: OutcomeMessages
}

const respondOutcome = <T>(
  c: Context,
  outcome: { status: 'ok'; data: T } | SharingErrorOutcome,
  options: RespondOutcomeOptions = {}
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
  const status = (error instanceof AppError ? error.statusCode : 500) as ContentfulStatusCode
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

  const runOutcome = async <T>(
    c: Context,
    context: Record<string, unknown>,
    work: () => Promise<{ status: 'ok'; data: T } | SharingErrorOutcome>,
    options?: RespondOutcomeOptions
  ): Promise<Response> => {
    try {
      return respondOutcome(c, await work(), options)
    } catch (error) {
      return handleSharingError(c, deps, error, context)
    }
  }

  return {
    getPeople: (c: Context, { documentId }: { documentId: string }) =>
      runOutcome(
        c,
        { documentId },
        () =>
          readDocumentPeople(deps, {
            documentId,
            requesterId: c.get('userId') as string,
            isAnonymous: c.get('user')?.is_anonymous === true
          }),
        { cacheControl: PRIVATE_NO_STORE }
      ),

    putGeneralAccess: (
      c: Context,
      { documentId }: { documentId: string },
      { generalAccess }: PutGeneralAccessInput
    ) =>
      runOutcome(
        c,
        { documentId },
        () =>
          updateGeneralAccess(deps, {
            documentId,
            requesterId: c.get('userId') as string,
            generalAccess
          }),
        { messages: { forbidden: 'Only the document owner can change general access' } }
      ),

    postInviteOnly: (
      c: Context,
      { documentId }: { documentId: string },
      { keep }: PostInviteOnlyInput
    ) =>
      runOutcome(
        c,
        { documentId },
        () =>
          transitionToInviteOnly(deps, {
            documentId,
            requesterId: c.get('userId') as string,
            keep
          }),
        {
          messages: {
            'open-document': 'Cannot make an open document invite only',
            forbidden: 'Only the document owner can switch to invite only'
          }
        }
      ),

    patchGrant: (
      c: Context,
      { documentId, userId: targetUserId }: { documentId: string; userId: string },
      { role }: PatchGrantInput
    ) =>
      runOutcome(
        c,
        { documentId, targetUserId },
        () =>
          upsertDocumentGrant(deps, {
            documentId,
            requesterId: c.get('userId') as string,
            targetUserId,
            role
          }),
        { messages: { 'open-document': 'Cannot manage access on an open document' } }
      ),

    deleteOwnGrant: (c: Context, { documentId }: { documentId: string }) => {
      const requesterId = c.get('userId') as string
      return runOutcome(
        c,
        { documentId, requesterId },
        () =>
          revokeDocumentGrant(deps, {
            documentId,
            requesterId,
            targetUserId: requesterId,
            selfLeave: true
          }),
        {
          messages: {
            'owner-immutable': 'The document owner cannot leave their own document',
            forbidden: 'Forbidden'
          }
        }
      )
    },

    deleteGrant: (
      c: Context,
      { documentId, userId: targetUserId }: { documentId: string; userId: string }
    ) =>
      runOutcome(
        c,
        { documentId, targetUserId },
        () =>
          revokeDocumentGrant(deps, {
            documentId,
            requesterId: c.get('userId') as string,
            targetUserId,
            selfLeave: false
          }),
        {
          messages: {
            'open-document': 'Cannot manage access on an open document',
            'owner-immutable': 'Cannot remove the document owner'
          }
        }
      ),

    postInviteLink: (
      c: Context,
      { documentId }: { documentId: string },
      { role, expiryDays }: PostInviteLinkInput
    ) =>
      runOutcome(
        c,
        { documentId, role },
        () =>
          createOrGetInviteLink(deps, {
            documentId,
            requesterId: c.get('userId') as string,
            role,
            expiryDays
          }),
        { cacheControl: PRIVATE_NO_STORE, messages: INVITE_LINK_MESSAGES }
      ),

    patchInviteLink: (
      c: Context,
      { documentId, role }: { documentId: string; role: InviteLinkRole },
      { expiryDays }: PatchInviteLinkInput
    ) =>
      runOutcome(
        c,
        { documentId, role },
        () =>
          updateInviteLinkExpiry(deps, {
            documentId,
            requesterId: c.get('userId') as string,
            role,
            expiryDays
          }),
        { cacheControl: PRIVATE_NO_STORE, messages: INVITE_LINK_MESSAGES }
      ),

    postResetInviteLink: async (
      c: Context,
      { documentId, role }: { documentId: string; role: InviteLinkRole }
    ): Promise<Response> => {
      const body = await parseOptionalResetExpiryDays(c)
      if (!body.ok) {
        return fail(c, 400, 'VALIDATION_ERROR', 'expiryDays must be 1, 7, or 30')
      }
      return runOutcome(
        c,
        { documentId, role },
        () =>
          resetInviteLink(deps, {
            documentId,
            requesterId: c.get('userId') as string,
            role,
            expiryDays: body.expiryDays,
            consumeResetBudget: (docId) => consumeRateLimit('linkReset', docId)
          }),
        { cacheControl: PRIVATE_NO_STORE, messages: INVITE_LINK_MESSAGES }
      )
    },

    postInvitePreview: async (c: Context, { token }: PostInvitePreviewInput): Promise<Response> => {
      c.header('Cache-Control', 'no-store')
      const budget = await consumeRateLimit('preview', clientAddress(c) ?? 'loopback')
      if (budget.kind === 'unavailable') {
        return respondOutcome(c, { status: 'rate-limit-unavailable' })
      }
      if (budget.kind === 'limited') {
        return respondOutcome(c, { status: 'rate-limited', retryAfter: budget.retryAfter })
      }

      const user = c.get('user')
      return runOutcome(c, { route: 'invites/preview' }, () =>
        previewInvite(deps, {
          token,
          callerEmail: user?.email ?? null,
          isAnonymous: user?.is_anonymous === true
        })
      )
    },

    postInviteRedeem: async (
      c: Context,
      { token, confirmMismatch }: PostInviteRedeemInput
    ): Promise<Response> => {
      c.header('Cache-Control', 'no-store')
      const callerId = c.get('userId') as string
      const budget = await consumeRateLimit('redeem', callerId)
      if (budget.kind === 'unavailable') {
        return respondOutcome(c, { status: 'rate-limit-unavailable' })
      }
      if (budget.kind === 'limited') {
        return respondOutcome(c, { status: 'rate-limited', retryAfter: budget.retryAfter })
      }

      const callerEmail = c.get('user')?.email ?? null
      return runOutcome(c, { route: 'invites/redeem', callerId }, () =>
        redeemInvite(deps, { token, callerId, callerEmail, confirmMismatch })
      )
    },

    postEmailInvites: (
      c: Context,
      { documentId }: { documentId: string },
      { emails, role, note, notify }: PostEmailInvitesInput
    ) =>
      runOutcome(
        c,
        { documentId },
        () =>
          createEmailInvites(deps, {
            documentId,
            requesterId: c.get('userId') as string,
            requesterEmail: c.get('user')?.email ?? null,
            emails,
            role,
            note,
            notify,
            consumeRateLimit: (key, points) => consumeRateLimit('emailInvite', key, points)
          }),
        {
          messages: {
            'open-document': 'Cannot invite people to an open document',
            forbidden: 'Only the owner or full-access members can invite people'
          }
        }
      ),

    postResendEmailInvite: (
      c: Context,
      { documentId, inviteId }: { documentId: string; inviteId: string }
    ) =>
      runOutcome(
        c,
        { documentId, inviteId },
        () =>
          resendEmailInvite(deps, {
            documentId,
            inviteId,
            requesterId: c.get('userId') as string,
            consumeCooldown: (id) => consumeRateLimit('emailResend', id)
          }),
        { messages: EMAIL_INVITE_MESSAGES }
      ),

    patchEmailInvite: (
      c: Context,
      { documentId, inviteId }: { documentId: string; inviteId: string },
      { role }: PatchEmailInviteInput
    ) =>
      runOutcome(
        c,
        { documentId, inviteId },
        () =>
          updateEmailInviteRole(deps, {
            documentId,
            inviteId,
            requesterId: c.get('userId') as string,
            role
          }),
        { messages: EMAIL_INVITE_MESSAGES }
      ),

    deleteEmailInvite: (
      c: Context,
      { documentId, inviteId }: { documentId: string; inviteId: string }
    ) =>
      runOutcome(
        c,
        { documentId, inviteId },
        () =>
          revokeEmailInvite(deps, {
            documentId,
            inviteId,
            requesterId: c.get('userId') as string
          }),
        { messages: EMAIL_INVITE_MESSAGES }
      ),

    putDocumentSettings: (
      c: Context,
      { documentId }: { documentId: string },
      { agentAccessPolicy }: PutDocumentSettingsInput
    ) =>
      runOutcome(
        c,
        { documentId },
        () =>
          updateDocumentSettings(deps, {
            documentId,
            requesterId: c.get('userId') as string,
            agentAccessPolicy
          }),
        {
          messages: {
            'open-document': 'Cannot change settings on an open document',
            forbidden: 'Only the document owner can change document settings'
          }
        }
      )
  }
}
