import type { Prisma, PrismaClient } from '../../../generated/prisma/client'
import { publishDocumentAccessEvent } from '../../../lib/accessRealtime'
import {
  type DocumentRole,
  hasRoleAtLeast,
  requireDocumentManager
} from '../../../lib/documentAccess'
import {
  ACCESS_TX_OPTIONS,
  type AccessMirrorDeps,
  lockDocumentAccess,
  lockDocumentGrant,
  resolveMirrorDeps,
  upsertDocumentGrantInTx
} from '../../../lib/documentAccessMirror'
import { queueDocumentInviteEmail } from '../../../lib/email/queue'
import { isHouseEmailFormat, validateEmailBatch } from '../../../lib/email/validateEmail'
import { maskEmail } from '../../../lib/maskEmail'
import { isUsableInviteSecret } from '../domain/inviteTokens'
import {
  type CreateEmailInvitesOutcome,
  EMAIL_INVITE_TTL_DAYS,
  type EmailInviteItemResult,
  type EnqueueInviteEmail,
  type InitDeps,
  type InviteRateLimitOutcome,
  type MatchedEmailUser,
  MAX_PENDING_EMAIL_INVITES,
  type ResendEmailInviteOutcome,
  type RevokeEmailInviteOutcome,
  type UpdateEmailInviteOutcome
} from '../types'
import { loadInviterProfile, resolveSharingDirectory } from './sharingStore'

const DAY_MS = 86_400_000

type GateAbort =
  | { status: 'not-found' }
  | { status: 'open-document' }
  | { status: 'unavailable' }
  | { status: 'forbidden' }

type RecipientDispatchOutcome = { abort: GateAbort } | { item: EmailInviteItemResult }

interface EmailInviteBatchContext {
  documentId: string
  ownerId: string | null
  documentTitle: string
  requesterId: string
  role: DocumentRole
  cleanNote?: string
  notify: boolean
  inviterName: string
  inviterAvatarUrl?: string
  readNow: () => Date
  mirror: AccessMirrorDeps
  publish: typeof publishDocumentAccessEvent
  enqueueMail: EnqueueInviteEmail
}

const findActivePendingEmailInvite = <T extends Prisma.DocumentEmailInviteSelect>(
  db: Pick<PrismaClient, 'documentEmailInvite'>,
  args: { documentId: string; inviteId: string; now: Date; requireUnexpired?: boolean },
  select: T
) =>
  db.documentEmailInvite.findFirst({
    where: {
      id: args.inviteId,
      documentId: args.documentId,
      acceptedAt: null,
      revokedAt: null,
      ...(args.requireUnexpired !== false ? { expiresAt: { gt: args.now } } : {})
    },
    select
  })

const grantMatchedRecipient = async (
  deps: InitDeps,
  ctx: EmailInviteBatchContext,
  email: string,
  matchedUser: MatchedEmailUser,
  isSuppressed: boolean
): Promise<RecipientDispatchOutcome> => {
  if (matchedUser.id === ctx.requesterId || (ctx.ownerId && matchedUser.id === ctx.ownerId)) {
    return { item: { email, status: 'skipped-self' } }
  }

  const grantOutcome = await deps.prisma.$transaction(async (tx) => {
    const txNow = ctx.readNow()
    await lockDocumentAccess(tx, ctx.documentId)
    await lockDocumentGrant(tx, ctx.documentId, matchedUser.id)

    const gate = await requireDocumentManager(tx, ctx.documentId, ctx.requesterId, txNow)
    if (gate.status !== 'ok') return gate
    const currentDoc = gate.doc
    if (currentDoc.ownerId && matchedUser.id === currentDoc.ownerId) {
      return { status: 'skipped-self' as const }
    }

    const upserted = await upsertDocumentGrantInTx(
      tx,
      {
        doc: currentDoc,
        targetUserId: matchedUser.id,
        role: ctx.role,
        grantedBy: ctx.requesterId,
        now: txNow
      },
      ctx.mirror
    )
    if (upserted.status !== 'ok') return { status: 'cap-reached' as const }

    await tx.documentEmailInvite.updateMany({
      where: { documentId: currentDoc.documentId, email, acceptedAt: null, revokedAt: null },
      data: { revokedAt: txNow }
    })

    return {
      status: 'granted' as const,
      effectiveRole: upserted.effectiveRole,
      doc: currentDoc,
      timestamp: txNow.toISOString()
    }
  }, ACCESS_TX_OPTIONS)

  if (
    grantOutcome.status === 'not-found' ||
    grantOutcome.status === 'open-document' ||
    grantOutcome.status === 'unavailable' ||
    grantOutcome.status === 'forbidden'
  ) {
    return { abort: grantOutcome }
  }
  if (grantOutcome.status === 'skipped-self') return { item: { email, status: 'skipped-self' } }
  if (grantOutcome.status === 'cap-reached') return { item: { email, status: 'cap-reached' } }

  void ctx.publish({
    documentId: grantOutcome.doc.documentId,
    action: 'access-changed',
    ownerId: grantOutcome.doc.ownerId,
    userIds: [matchedUser.id],
    readOnly: !hasRoleAtLeast(grantOutcome.effectiveRole, 'edit'),
    timestamp: grantOutcome.timestamp
  })

  if (ctx.notify && !isSuppressed) {
    try {
      await ctx.enqueueMail({
        recipientUserId: matchedUser.id,
        recipientEmail: email,
        documentId: grantOutcome.doc.documentId,
        documentTitle: grantOutcome.doc.title || grantOutcome.doc.slug || ctx.documentTitle,
        documentSlug: grantOutcome.doc.slug,
        inviterName: ctx.inviterName,
        inviterAvatarUrl: ctx.inviterAvatarUrl,
        role: ctx.role,
        note: ctx.cleanNote,
        isDirectGrant: true
      })
    } catch (err) {
      deps.logger.warn(
        { err, documentId: grantOutcome.doc.documentId, to: maskEmail(email) },
        'Failed to enqueue direct grant notification email'
      )
    }
  }

  return { item: { email, status: 'granted', role: ctx.role } }
}

const createPendingRecipientInvite = async (
  deps: InitDeps,
  ctx: EmailInviteBatchContext,
  email: string
): Promise<RecipientDispatchOutcome> => {
  const pendingOutcome = await deps.prisma.$transaction(async (tx) => {
    const txNow = ctx.readNow()
    await lockDocumentAccess(tx, ctx.documentId)

    const gate = await requireDocumentManager(tx, ctx.documentId, ctx.requesterId, txNow)
    if (gate.status !== 'ok') return gate
    const currentDoc = gate.doc

    const existingPending = await tx.documentEmailInvite.findFirst({
      where: { documentId: currentDoc.documentId, email, acceptedAt: null, revokedAt: null },
      select: { id: true, role: true, expiresAt: true }
    })
    if (existingPending && existingPending.expiresAt.getTime() > txNow.getTime()) {
      return {
        status: 'already-pending' as const,
        inviteId: existingPending.id,
        role: existingPending.role
      }
    }
    if (existingPending) {
      await tx.documentEmailInvite.update({
        where: { id: existingPending.id },
        data: { revokedAt: txNow }
      })
    }

    const openCount = await tx.documentEmailInvite.count({
      where: {
        documentId: currentDoc.documentId,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: txNow }
      }
    })
    if (openCount >= MAX_PENDING_EMAIL_INVITES) {
      return { status: 'cap-reached' as const }
    }

    const created = await tx.documentEmailInvite.create({
      data: {
        documentId: currentDoc.documentId,
        email,
        role: ctx.role,
        invitedBy: ctx.requesterId,
        note: ctx.cleanNote ?? null,
        expiresAt: new Date(txNow.getTime() + EMAIL_INVITE_TTL_DAYS * DAY_MS)
      },
      select: { id: true, role: true }
    })
    return {
      status: 'invited' as const,
      inviteId: created.id,
      role: created.role,
      doc: currentDoc
    }
  }, ACCESS_TX_OPTIONS)

  if (
    pendingOutcome.status === 'not-found' ||
    pendingOutcome.status === 'open-document' ||
    pendingOutcome.status === 'unavailable' ||
    pendingOutcome.status === 'forbidden'
  ) {
    return { abort: pendingOutcome }
  }
  if (pendingOutcome.status === 'already-pending') {
    return {
      item: {
        email,
        status: 'already-pending',
        role: pendingOutcome.role,
        inviteId: pendingOutcome.inviteId
      }
    }
  }
  if (pendingOutcome.status === 'cap-reached') return { item: { email, status: 'cap-reached' } }

  // Queue job with inviteId ONLY — worker derives the HMAC `dpe_` token at render time.
  // Guarded post-commit so a queue hiccup never aborts remaining batch recipients with a 500.
  try {
    await ctx.enqueueMail(
      {
        inviteId: pendingOutcome.inviteId,
        recipientEmail: email,
        documentId: pendingOutcome.doc.documentId,
        documentTitle: pendingOutcome.doc.title || pendingOutcome.doc.slug || ctx.documentTitle,
        documentSlug: pendingOutcome.doc.slug,
        inviterName: ctx.inviterName,
        inviterAvatarUrl: ctx.inviterAvatarUrl,
        role: pendingOutcome.role,
        note: ctx.cleanNote,
        isDirectGrant: false
      },
      `doc-invite-${pendingOutcome.inviteId}`
    )
  } catch (err) {
    deps.logger.warn(
      {
        err,
        documentId: pendingOutcome.doc.documentId,
        inviteId: pendingOutcome.inviteId,
        to: maskEmail(email)
      },
      'Failed to enqueue pending invitation email'
    )
  }

  return {
    item: {
      email,
      status: 'invited',
      role: pendingOutcome.role,
      inviteId: pendingOutcome.inviteId
    }
  }
}

export async function createEmailInvites(
  deps: InitDeps,
  args: {
    documentId: string
    requesterId: string
    requesterEmail?: string | null
    emails: readonly string[]
    role: DocumentRole
    note?: string
    notify: boolean
    consumeRateLimit: (key: string, points: number) => Promise<InviteRateLimitOutcome>
  }
): Promise<CreateEmailInvitesOutcome> {
  const secret = deps.inviteLinkSecret
  if (!isUsableInviteSecret(secret)) return { status: 'unconfigured' }
  const readNow = deps.now ?? (() => new Date())
  const now = readNow()

  const preGate = await requireDocumentManager(deps.prisma, args.documentId, args.requesterId, now)
  if (preGate.status !== 'ok') return preGate
  const doc = preGate.doc

  const uniqueEmails: string[] = []
  const seen = new Set<string>()
  for (const raw of args.emails) {
    const normalized = raw.trim().toLowerCase()
    if (!normalized || seen.has(normalized)) continue
    seen.add(normalized)
    uniqueEmails.push(normalized)
  }

  // Charge per-recipient rate limit BEFORE MX or account lookups to block enumeration.
  const budget = await args.consumeRateLimit(args.requesterId, uniqueEmails.length)
  if (budget.kind === 'unavailable') return { status: 'rate-limit-unavailable' }
  if (budget.kind === 'limited') {
    return { status: 'rate-limited', retryAfter: budget.retryAfter }
  }

  const callerEmail = args.requesterEmail?.trim().toLowerCase() ?? ''
  const syntaxCandidates: string[] = []
  const preStatus = new Map<string, EmailInviteItemResult>()

  for (const email of uniqueEmails) {
    if (callerEmail && email === callerEmail) {
      preStatus.set(email, { email, status: 'skipped-self' })
    } else if (!isHouseEmailFormat(email)) {
      preStatus.set(email, { email, status: 'invalid' })
    } else {
      syntaxCandidates.push(email)
    }
  }

  const validateEmails = deps.validateEmails ?? validateEmailBatch
  const mxValidity =
    syntaxCandidates.length > 0
      ? await validateEmails(syntaxCandidates)
      : new Map<string, boolean>()

  const validEmails: string[] = []
  for (const email of syntaxCandidates) {
    if (mxValidity.get(email) === true) validEmails.push(email)
    else preStatus.set(email, { email, status: 'invalid' })
  }

  const directory = resolveSharingDirectory(deps.directory)
  const [matchedUsers, inviter] =
    validEmails.length > 0
      ? await Promise.all([
          directory.lookupUsersByEmail(validEmails),
          loadInviterProfile(directory, args.requesterId)
        ])
      : [new Map<string, MatchedEmailUser>(), { name: 'Someone', avatarUrl: undefined }]

  const suppressedEmails =
    validEmails.length > 0
      ? await directory.getSuppressedEmails(validEmails, matchedUsers, now)
      : new Set<string>()

  const ctx: EmailInviteBatchContext = {
    documentId: doc.documentId,
    ownerId: doc.ownerId,
    documentTitle: doc.title || doc.slug,
    requesterId: args.requesterId,
    role: args.role,
    cleanNote: args.note?.trim() || undefined,
    notify: args.notify,
    inviterName: inviter.name,
    inviterAvatarUrl: inviter.avatarUrl,
    readNow,
    mirror: resolveMirrorDeps(deps.mirror),
    publish: deps.publishAccessEvent ?? publishDocumentAccessEvent,
    enqueueMail: deps.enqueueInviteEmail ?? queueDocumentInviteEmail
  }

  const results: EmailInviteItemResult[] = []

  for (const email of uniqueEmails) {
    const decided = preStatus.get(email)
    if (decided) {
      results.push(decided)
      continue
    }

    const matchedUser = matchedUsers.get(email)
    const isSuppressed = suppressedEmails.has(email)

    if (matchedUser) {
      const outcome = await grantMatchedRecipient(deps, ctx, email, matchedUser, isSuppressed)
      if ('abort' in outcome) return outcome.abort
      results.push(outcome.item)
      continue
    }

    // Bounce-suppressed unregistered recipients skip both pending invite creation and mail queueing.
    if (isSuppressed) {
      results.push({ email, status: 'suppressed' })
      continue
    }

    const outcome = await createPendingRecipientInvite(deps, ctx, email)
    if ('abort' in outcome) return outcome.abort
    results.push(outcome.item)
  }

  return { status: 'ok', data: { results } }
}

export async function resendEmailInvite(
  deps: InitDeps,
  args: {
    documentId: string
    inviteId: string
    requesterId: string
    consumeCooldown: (inviteId: string) => Promise<InviteRateLimitOutcome>
  }
): Promise<ResendEmailInviteOutcome> {
  const secret = deps.inviteLinkSecret
  if (!isUsableInviteSecret(secret)) return { status: 'unconfigured' }
  const readNow = deps.now ?? (() => new Date())
  const now = readNow()

  // Read-only pre-check runs directly on prisma without holding a transaction connection.
  const preGate = await requireDocumentManager(deps.prisma, args.documentId, args.requesterId, now)
  if (preGate.status !== 'ok') return preGate

  const preInvite = await findActivePendingEmailInvite(
    deps.prisma,
    { documentId: preGate.doc.documentId, inviteId: args.inviteId, now },
    { id: true, email: true }
  )
  if (!preInvite) return { status: 'invite-not-found' }

  const directory = resolveSharingDirectory(deps.directory)
  const matchedUsers = await directory.lookupUsersByEmail([preInvite.email])
  const suppressed = await directory.getSuppressedEmails([preInvite.email], matchedUsers, now)
  if (suppressed.has(preInvite.email.trim().toLowerCase())) return { status: 'suppressed' }

  const cooldown = await args.consumeCooldown(preInvite.id)
  if (cooldown.kind === 'unavailable') return { status: 'rate-limit-unavailable' }
  if (cooldown.kind === 'limited') {
    return { status: 'rate-limited', retryAfter: cooldown.retryAfter }
  }

  const txResult = await deps.prisma.$transaction(async (tx) => {
    const txNow = readNow()
    await lockDocumentAccess(tx, args.documentId)
    const gate = await requireDocumentManager(tx, args.documentId, args.requesterId, txNow)
    if (gate.status !== 'ok') return gate

    const existing = await findActivePendingEmailInvite(
      tx,
      { documentId: gate.doc.documentId, inviteId: args.inviteId, now: txNow },
      { id: true }
    )
    if (!existing) return { status: 'invite-not-found' as const }

    const nextExpiresAt = new Date(txNow.getTime() + EMAIL_INVITE_TTL_DAYS * DAY_MS)
    const updated = await tx.documentEmailInvite.update({
      where: { id: existing.id },
      data: { expiresAt: nextExpiresAt },
      select: { id: true, email: true, role: true, expiresAt: true, note: true }
    })
    return { status: 'ok' as const, doc: gate.doc, updated, txNow }
  }, ACCESS_TX_OPTIONS)
  if (txResult.status !== 'ok') return txResult

  const inviter = await loadInviterProfile(directory, args.requesterId)
  const enqueueMail = deps.enqueueInviteEmail ?? queueDocumentInviteEmail

  try {
    await enqueueMail(
      {
        inviteId: txResult.updated.id,
        recipientEmail: txResult.updated.email,
        documentId: txResult.doc.documentId,
        documentTitle: txResult.doc.title || txResult.doc.slug,
        documentSlug: txResult.doc.slug,
        inviterName: inviter.name,
        inviterAvatarUrl: inviter.avatarUrl,
        role: txResult.updated.role,
        note: txResult.updated.note ?? undefined,
        isDirectGrant: false
      },
      `doc-invite-resend-${txResult.updated.id}-${txResult.txNow.getTime()}`
    )
  } catch (err) {
    deps.logger.warn(
      {
        err,
        documentId: txResult.doc.documentId,
        inviteId: txResult.updated.id,
        to: maskEmail(txResult.updated.email)
      },
      'Failed to enqueue resent invitation email'
    )
    return { status: 'mail-unavailable' }
  }

  return {
    status: 'ok',
    data: {
      id: txResult.updated.id,
      email: txResult.updated.email,
      role: txResult.updated.role,
      expiresAt: txResult.updated.expiresAt.toISOString()
    }
  }
}

export async function updateEmailInviteRole(
  deps: InitDeps,
  args: { documentId: string; inviteId: string; requesterId: string; role: DocumentRole }
): Promise<UpdateEmailInviteOutcome> {
  const now = (deps.now ?? (() => new Date()))()

  return deps.prisma.$transaction(async (tx) => {
    await lockDocumentAccess(tx, args.documentId)
    const gate = await requireDocumentManager(tx, args.documentId, args.requesterId, now)
    if (gate.status !== 'ok') return gate

    const existing = await findActivePendingEmailInvite(
      tx,
      { documentId: gate.doc.documentId, inviteId: args.inviteId, now },
      { id: true }
    )
    if (!existing) return { status: 'invite-not-found' as const }

    const updated = await tx.documentEmailInvite.update({
      where: { id: existing.id },
      data: { role: args.role },
      select: { id: true, email: true, role: true, expiresAt: true }
    })

    return {
      status: 'ok' as const,
      data: {
        id: updated.id,
        email: updated.email,
        role: updated.role,
        expiresAt: updated.expiresAt.toISOString()
      }
    }
  }, ACCESS_TX_OPTIONS)
}

export async function revokeEmailInvite(
  deps: InitDeps,
  args: { documentId: string; inviteId: string; requesterId: string }
): Promise<RevokeEmailInviteOutcome> {
  const now = (deps.now ?? (() => new Date()))()

  return deps.prisma.$transaction(async (tx) => {
    await lockDocumentAccess(tx, args.documentId)
    const gate = await requireDocumentManager(tx, args.documentId, args.requesterId, now)
    if (gate.status !== 'ok') return gate

    const existing = await findActivePendingEmailInvite(
      tx,
      {
        documentId: gate.doc.documentId,
        inviteId: args.inviteId,
        now,
        requireUnexpired: false
      },
      { id: true }
    )
    if (!existing) return { status: 'invite-not-found' as const }

    await tx.documentEmailInvite.update({
      where: { id: existing.id },
      data: { revokedAt: now }
    })

    return { status: 'ok' as const, data: { revoked: true as const } }
  }, ACCESS_TX_OPTIONS)
}
