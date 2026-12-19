import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { Logger } from 'pino'

import { authUnavailableResponse } from '../../../api/middleware/auth'
import { fail, ok } from '../../../http/envelope'
import { clientAddress } from '../../../lib/clientAddress'
import { AppError, getErrorResponse, isServiceUnavailableError } from '../../../lib/errors'
import { captureHttpError } from '../../../lib/instrument'
import { isRecord } from '../../../lib/isRecord'
import {
  type DocumentSharingOperations,
  type InviteLinkExpiryDays,
  type InviteLinkRole,
  MAX_DOCUMENT_GRANTS
} from '../types'
import {
  inviteLinkExpiryDaysSchema,
  type PostAccessRequestInput,
  type PostApproveAccessRequestInput,
  type PostEmailInvitesInput,
  type PostInviteDeclineInput,
  type PostInvitePreviewInput,
  type PostInviteRedeemInput,
  type PostOwnershipTransferInput
} from './schema'

const SIMPLE_ERRORS = {
  unconfigured: [503, 'SERVICE_UNAVAILABLE', 'Invites are not configured'],
  'not-found': [404, 'NOT_FOUND', 'Document not found'],
  'link-not-found': [404, 'NOT_FOUND', 'Invite link not found'],
  'invite-not-found': [404, 'NOT_FOUND', 'Pending invitation not found'],
  'grant-not-found': [404, 'NOT_FOUND', 'Access grant not found'],
  'mail-unavailable': [
    503,
    'SERVICE_UNAVAILABLE',
    'Invitation email could not be queued; retry shortly'
  ],
  'open-document': [400, 'BAD_REQUEST', 'Cannot change access on an open document'],
  forbidden: [403, 'FORBIDDEN', 'Only the owner or full-access members can manage access'],
  'owner-immutable': [400, 'BAD_REQUEST', 'Cannot change the document owner role'],
  'role-not-above-floor': [
    400,
    'BAD_REQUEST',
    'Invite link role must be higher than the document general access'
  ],
  'grant-limit-exceeded': [
    400,
    'BAD_REQUEST',
    `A document can have at most ${MAX_DOCUMENT_GRANTS} people with access`
  ],
  invalid: [404, 'NOT_FOUND', 'Invite link is invalid or has expired'],
  'document-unavailable': [410, 'DOCUMENT_UNAVAILABLE', 'This document is no longer available'],
  'email-mismatch-forbidden': [
    403,
    'EMAIL_MISMATCH_FORBIDDEN',
    'This invitation requires signing in with the invited email address'
  ],
  suppressed: [400, 'BAD_REQUEST', 'Cannot send email to a suppressed address'],
  'rate-limit-unavailable': [503, 'SERVICE_UNAVAILABLE', 'Rate limiter unavailable; retry shortly'],
  'invite-only-document': [
    400,
    'BAD_REQUEST',
    'Use access removal to remove someone from an Invite only document'
  ],
  'self-ban-forbidden': [400, 'BAD_REQUEST', 'You cannot remove yourself from chat'],
  'invalid-expiry': [
    400,
    'VALIDATION_ERROR',
    'Access expiration must be a future date within 365 days'
  ],
  'already-has-access': [409, 'ALREADY_HAS_ACCESS', 'You already have this level of access'],
  'request-not-found': [404, 'NOT_FOUND', 'Access request not found'],
  'already-handled': [409, 'ALREADY_HANDLED', 'This request has already been handled'],
  'transfer-not-found': [404, 'NOT_FOUND', 'No pending ownership transfer found'],
  'transfer-already-pending': [
    409,
    'TRANSFER_ALREADY_PENDING',
    'An ownership transfer is already pending for this document'
  ],
  'self-transfer-forbidden': [400, 'BAD_REQUEST', 'You cannot transfer ownership to yourself'],
  'invalid-target': [400, 'VALIDATION_ERROR', 'Enter a valid email address or collaborator']
} as const satisfies Record<string, readonly [ContentfulStatusCode, string, string]>

type ErrorOutcome =
  | { status: keyof typeof SIMPLE_ERRORS }
  | { status: 'unavailable' }
  | { status: 'private-denied'; access: 'sign-in-required' | 'denied' }
  | { status: 'rate-limited'; retryAfter: number }
  | { status: 'cooldown-active'; cooldownUntil: string; retryAfter: number }

type Messages = Partial<
  Record<'open-document' | 'forbidden' | 'owner-immutable' | 'email-mismatch-forbidden', string>
>
interface RespondOptions {
  cacheControl?: string
  messages?: Messages
}

const opt = (o?: string, f?: string, w?: string, cacheControl?: string): RespondOptions => ({
  ...(cacheControl ? { cacheControl } : {}),
  messages: {
    ...(o ? { 'open-document': o } : {}),
    ...(f ? { forbidden: f } : {}),
    ...(w ? { 'owner-immutable': w } : {})
  }
})

const PRIVATE_NO_STORE = 'private, no-store'
const OPTS = {
  people: { cacheControl: PRIVATE_NO_STORE },
  generalAccess: opt(undefined, 'Only the document owner can change general access'),
  inviteOnly: opt(
    'Cannot make an open document invite only',
    'Only the document owner can switch to invite only'
  ),
  grantUpsert: opt('Cannot manage access on an open document'),
  selfLeave: opt(undefined, 'Forbidden', 'The document owner cannot leave their own document'),
  grantDelete: opt(
    'Cannot manage access on an open document',
    undefined,
    'Cannot remove the document owner'
  ),
  inviteLink: opt(
    'Cannot manage invite links on an open document',
    'Only the owner or full-access members can manage invite links',
    undefined,
    PRIVATE_NO_STORE
  ),
  emailCreate: opt(
    'Cannot invite people to an open document',
    'Only the owner or full-access members can invite people'
  ),
  emailManage: opt(
    'Cannot manage invitations on an open document',
    'Only the owner or full-access members can manage invitations'
  ),
  settings: opt(
    'Cannot change settings on an open document',
    'Only the document owner can change document settings'
  ),
  chatBan: opt(
    'Cannot moderate chat on an open document',
    'Only the owner or full-access members can moderate chat',
    'Cannot remove the document owner from chat',
    PRIVATE_NO_STORE
  ),
  accessRequestManage: opt(
    'Cannot manage access requests on an open document',
    'Only the owner or full-access members can review access requests',
    'The document owner already has full access',
    PRIVATE_NO_STORE
  ),
  ownershipTransfer: opt(
    'Cannot transfer ownership of an open document',
    'Only the document owner can transfer ownership'
  ),
  ownershipTransferAction: {
    messages: {
      'email-mismatch-forbidden':
        'Ownership transfer requires signing in with the recipient email address'
    }
  }
} as const

const respond = <T>(
  c: Context,
  outcome: { status: 'ok'; data: T } | ErrorOutcome,
  options?: RespondOptions
): Response => {
  if (outcome.status === 'ok') {
    if (options?.cacheControl) c.header('Cache-Control', options.cacheControl)
    return ok(c, outcome.data)
  }
  if (outcome.status === 'unavailable') return authUnavailableResponse(c)
  if (outcome.status === 'private-denied') {
    return c.json(
      {
        success: false,
        error: { code: 'FORBIDDEN', message: 'This document is private' },
        access: outcome.access
      },
      403
    )
  }
  if (outcome.status === 'rate-limited') {
    c.header('Retry-After', outcome.retryAfter.toString())
    return fail(c, 429, 'RATE_LIMIT_EXCEEDED', 'Too many requests; try again later')
  }
  if (outcome.status === 'cooldown-active') {
    c.header('Retry-After', outcome.retryAfter.toString())
    return c.json(
      {
        success: false,
        error: {
          code: 'COOLDOWN_ACTIVE',
          message: 'Your previous access request was declined. Try again later.',
          details: { cooldownUntil: outcome.cooldownUntil }
        },
        cooldownUntil: outcome.cooldownUntil
      },
      429
    )
  }
  const [status, code, fallback] = SIMPLE_ERRORS[outcome.status]
  return fail(c, status, code, options?.messages?.[outcome.status as keyof Messages] ?? fallback)
}

const parseResetExpiryDays = async (
  c: Context
): Promise<{ ok: true; expiryDays?: InviteLinkExpiryDays } | { ok: false }> => {
  const text = await c.req.text()
  if (!text.trim()) return { ok: true, expiryDays: undefined }
  try {
    const parsed: unknown = JSON.parse(text)
    if (!isRecord(parsed)) return { ok: false }
    const raw = parsed.expiryDays
    if (raw === undefined) return { ok: true, expiryDays: undefined }
    const checked = inviteLinkExpiryDaysSchema.safeParse(raw)
    return checked.success ? { ok: true, expiryDays: checked.data } : { ok: false }
  } catch {
    return { ok: false }
  }
}

const uid = (c: Context): string => c.get('userId') as string
const logCtx = (args: Record<string, unknown>): Record<string, unknown> => ({
  ...(args.documentId ? { documentId: args.documentId } : {}),
  ...(args.targetUserId ? { targetUserId: args.targetUserId } : {}),
  ...(args.inviteId ? { inviteId: args.inviteId } : {}),
  ...(args.role ? { role: args.role } : {})
})

export const createSharingHandlers = ({
  operations: ops,
  logger
}: {
  operations: DocumentSharingOperations
  logger: Logger
}) => {
  const run = async <T>(
    c: Context,
    context: Record<string, unknown>,
    work: () => Promise<{ status: 'ok'; data: T } | ErrorOutcome>,
    options?: RespondOptions
  ): Promise<Response> => {
    try {
      return respond(c, await work(), options)
    } catch (error) {
      if (isServiceUnavailableError(error)) {
        logger.warn({ err: error, ...context }, 'Document sharing dependency unavailable')
        return fail(c, 503, 'SERVICE_UNAVAILABLE', error.message)
      }
      logger.error({ err: error, ...context }, 'Document sharing operation failed')
      captureHttpError(error, { extra: context })
      const status = (error instanceof AppError ? error.statusCode : 500) as ContentfulStatusCode
      const err = error instanceof Error ? error : new Error(String(error))
      return c.json(getErrorResponse(err), status)
    }
  }

  const bind =
    <A extends { requesterId: string }, T>(
      fn: (args: A) => Promise<{ status: 'ok'; data: T } | ErrorOutcome>,
      options?: RespondOptions
    ) =>
    (c: Context, args: Omit<A, 'requesterId'>) =>
      run(
        c,
        logCtx(args as Record<string, unknown>),
        () => fn({ ...args, requesterId: uid(c) } as A),
        options
      )

  return {
    getPeople: (c: Context, p: { documentId: string }) =>
      run(
        c,
        p,
        () =>
          ops.readPeople({
            ...p,
            requesterId: uid(c),
            isAnonymous: c.get('user')?.is_anonymous === true,
            callerEmail: c.get('user')?.email ?? null
          }),
        OPTS.people
      ),
    putGeneralAccess: bind(ops.updateGeneralAccess, OPTS.generalAccess),
    postInviteOnly: bind(ops.transitionToInviteOnly, OPTS.inviteOnly),
    patchGrant: bind(ops.upsertGrant, OPTS.grantUpsert),
    deleteOwnGrant: (c: Context, { documentId }: { documentId: string }) => {
      const requesterId = uid(c)
      return run(
        c,
        { documentId, requesterId },
        () =>
          ops.revokeGrant({ documentId, requesterId, targetUserId: requesterId, selfLeave: true }),
        OPTS.selfLeave
      )
    },
    deleteGrant: (
      c: Context,
      { documentId, userId: targetUserId }: { documentId: string; userId: string }
    ) =>
      run(
        c,
        { documentId, targetUserId },
        () => ops.revokeGrant({ documentId, requesterId: uid(c), targetUserId, selfLeave: false }),
        OPTS.grantDelete
      ),
    postInviteLink: bind(ops.createOrGetInviteLink, OPTS.inviteLink),
    patchInviteLink: bind(ops.updateInviteLinkExpiry, OPTS.inviteLink),
    postResetInviteLink: async (c: Context, p: { documentId: string; role: InviteLinkRole }) => {
      const body = await parseResetExpiryDays(c)
      if (!body.ok) return fail(c, 400, 'VALIDATION_ERROR', 'expiryDays must be 1, 7, or 30')
      return run(
        c,
        p,
        () => ops.resetInviteLink({ ...p, requesterId: uid(c), expiryDays: body.expiryDays }),
        OPTS.inviteLink
      )
    },
    postInvitePreview: (c: Context, { token }: PostInvitePreviewInput) => {
      c.header('Cache-Control', 'no-store')
      const user = c.get('user')
      return run(c, { route: 'invites/preview' }, () =>
        ops.previewInvite({
          token,
          rateLimitKey: clientAddress(c) ?? 'loopback',
          callerEmail: user?.email ?? null,
          isAnonymous: user?.is_anonymous === true
        })
      )
    },
    postInviteRedeem: (c: Context, body: PostInviteRedeemInput) => {
      c.header('Cache-Control', 'no-store')
      const callerId = uid(c)
      return run(c, { route: 'invites/redeem', callerId }, () =>
        ops.redeemInvite({ ...body, callerId, callerEmail: c.get('user')?.email ?? null })
      )
    },
    postEmailInvites: (c: Context, p: { documentId: string }, body: PostEmailInvitesInput) =>
      run(
        c,
        p,
        () =>
          ops.createEmailInvites({
            ...p,
            requesterId: uid(c),
            requesterEmail: c.get('user')?.email ?? null,
            ...body
          }),
        OPTS.emailCreate
      ),
    postResendEmailInvite: bind(ops.resendEmailInvite, OPTS.emailManage),
    patchEmailInvite: bind(ops.updateEmailInviteRole, OPTS.emailManage),
    deleteEmailInvite: bind(ops.revokeEmailInvite, OPTS.emailManage),
    putDocumentSettings: bind(ops.updateDocumentSettings, OPTS.settings),
    getChatBans: bind(ops.listChatBans, OPTS.chatBan),
    postChatBan: (
      c: Context,
      { documentId, userId: targetUserId }: { documentId: string; userId: string }
    ) =>
      run(
        c,
        { documentId, targetUserId },
        () => ops.banChatUser({ documentId, requesterId: uid(c), targetUserId }),
        OPTS.chatBan
      ),
    deleteChatBan: (
      c: Context,
      { documentId, userId: targetUserId }: { documentId: string; userId: string }
    ) =>
      run(
        c,
        { documentId, targetUserId },
        () => ops.unbanChatUser({ documentId, requesterId: uid(c), targetUserId }),
        OPTS.chatBan
      ),
    postInviteDecline: (c: Context, body: PostInviteDeclineInput) => {
      c.header('Cache-Control', 'no-store')
      const callerId = uid(c)
      return run(
        c,
        { route: 'invites/decline', callerId },
        () => ops.declineInvite({ ...body, callerId, callerEmail: c.get('user')?.email ?? null }),
        OPTS.ownershipTransferAction
      )
    },
    postAccessRequest: (c: Context, body: PostAccessRequestInput) =>
      run(c, { route: 'access-requests' }, () =>
        ops.createAccessRequest({
          ...body,
          requesterId: uid(c),
          requesterEmail: c.get('user')?.email ?? null
        })
      ),
    getAccessRequests: bind(ops.listAccessRequests, OPTS.accessRequestManage),
    postApproveAccessRequest: (
      c: Context,
      p: { documentId: string; requestId: string },
      body: PostApproveAccessRequestInput
    ) =>
      run(
        c,
        p,
        () =>
          ops.approveAccessRequest({
            ...p,
            requesterId: uid(c),
            role: body.role
          }),
        OPTS.accessRequestManage
      ),
    postDeclineAccessRequest: bind(ops.declineAccessRequest, OPTS.accessRequestManage),
    postOwnershipTransfer: (
      c: Context,
      p: { documentId: string },
      body: PostOwnershipTransferInput
    ) =>
      run(
        c,
        p,
        () =>
          ops.createOwnershipTransfer({
            ...p,
            requesterId: uid(c),
            requesterEmail: c.get('user')?.email ?? null,
            ...body
          }),
        OPTS.ownershipTransfer
      ),
    deleteOwnershipTransfer: bind(ops.cancelOwnershipTransfer, OPTS.ownershipTransfer),
    postAcceptOwnershipTransfer: (c: Context, p: { documentId: string }) =>
      run(
        c,
        p,
        () =>
          ops.acceptOwnershipTransfer({
            ...p,
            callerId: uid(c),
            callerEmail: c.get('user')?.email ?? null
          }),
        OPTS.ownershipTransferAction
      ),
    postDeclineOwnershipTransfer: (c: Context, p: { documentId: string }) =>
      run(
        c,
        p,
        () =>
          ops.declineOwnershipTransfer({
            ...p,
            callerId: uid(c),
            callerEmail: c.get('user')?.email ?? null
          }),
        OPTS.ownershipTransferAction
      )
  }
}
