import { publishDocumentAccessEvent } from '../../../lib/accessRealtime'
import {
  activeGrantRole,
  type AllowedEffectiveRole,
  type DocumentRole,
  hasRoleAtLeast,
  loadCallerDocumentGrant,
  resolveDocumentAccess,
  resolveGeneralAccess,
  ROLE_RANK
} from '../../../lib/documentAccess'
import { queueDocumentInviteEmail } from '../../../lib/email/queue'
import { isHouseEmailFormat, validateEmailBatch } from '../../../lib/email/validateEmail'
import { AppError } from '../../../lib/errors'
import { maskEmail } from '../../../lib/maskEmail'
import { isDocumentOwner, isOpenDocument } from '../../../lib/ownerAccess'
import { getOwnerProfiles } from '../../../lib/profiles'
import { getServiceRoleClient } from '../../../lib/supabase'
import {
  buildInviteUrl,
  isUsableInviteSecret,
  signInviteLinkToken,
  verifyInviteToken
} from '../domain/inviteTokens'
import {
  canChangeDocumentSettings,
  canManageGrants,
  isInviteLinkRoleAboveFloor,
  isInviteLinkUsableAfterRevoke
} from '../domain/sharingPolicy'
import {
  type AgentAccessPolicy,
  type DocumentInviteLinkView,
  EMAIL_INVITE_TTL_DAYS,
  type EmailInviteItemResult,
  type EmailInviteSummary,
  type GetSuppressedEmails,
  type InitDeps,
  INVITE_LINK_DEFAULT_EXPIRY_DAYS,
  type InviteLinkExpiryDays,
  type InviteLinkRole,
  type InvitePreviewResult,
  type InviteRedeemResult,
  type LookupUsersByEmail,
  type MatchedEmailUser,
  MAX_DOCUMENT_GRANTS,
  MAX_PENDING_EMAIL_INVITES
} from '../types'
import {
  lockDocumentAccess,
  lockDocumentGrant,
  resolveMirrorDeps,
  TX_OPTIONS
} from './sharingStore'

const DAY_MS = 86_400_000
const BOUNCE_SUPPRESSION_WINDOW_DAYS = 90

const escapeIlike = (value: string): string => value.replace(/[\\%_]/g, (ch) => `\\${ch}`)

const serviceUnavailable = (message: string) => new AppError(message, 503, 'SERVICE_UNAVAILABLE')

const toInviteLinkView = (
  row: { id: string; role: DocumentRole; expiresAt: Date; useCount: number },
  appUrl: string,
  secret: string
): DocumentInviteLinkView => ({
  id: row.id,
  role: row.role as InviteLinkRole,
  expiresAt: row.expiresAt.toISOString(),
  url: buildInviteUrl(appUrl, signInviteLinkToken(row.id, secret)),
  useCount: row.useCount
})

const inviterNameOf = async (deps: InitDeps, userId: string): Promise<string> => {
  const fetchProfiles = deps.getOwnerProfiles ?? getOwnerProfiles
  const profiles = await fetchProfiles([userId])
  const profile = profiles[0]
  return profile?.display_name || profile?.full_name || 'Someone'
}

/** Looks up non-deleted `public.users` rows by lowercase email; fails closed with 503 on outage. */
export const defaultLookupUsersByEmail: LookupUsersByEmail = async (emails) => {
  const normalized = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))]
  const matched = new Map<string, MatchedEmailUser>()
  if (normalized.length === 0) return matched

  const supabase = getServiceRoleClient()
  if (!supabase) throw serviceUnavailable('User directory is unavailable')

  const lookups = await Promise.all(
    normalized.map(async (target) => {
      const { data, error } = await supabase
        .from('users')
        .select('id, email, deleted_at, email_reenabled_at')
        .ilike('email', escapeIlike(target))
        .is('deleted_at', null)
        .limit(5)
      if (error) throw serviceUnavailable('User lookup failed')
      const exact = (
        (data ?? []) as Array<{
          id: string
          email: string
          deleted_at: string | null
          email_reenabled_at: string | null
        }>
      ).find((row) => row.email.trim().toLowerCase() === target && row.deleted_at == null)
      return exact ? { target, user: exact } : null
    })
  )

  for (const hit of lookups) {
    if (!hit) continue
    matched.set(hit.target, {
      id: hit.user.id,
      email: hit.user.email,
      emailReenabledAt: hit.user.email_reenabled_at
    })
  }
  return matched
}

/**
 * Checks hard bounces and complaints in `public.email_bounces` (90-day window, honoring
 * `users.email_reenabled_at`, matching SQL `internal.is_email_suppressed`). Fails closed on error.
 */
export const defaultGetSuppressedEmails: GetSuppressedEmails = async (
  emails,
  matchedUsers,
  now
) => {
  const normalized = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))]
  const suppressed = new Set<string>()
  if (normalized.length === 0) return suppressed

  const supabase = getServiceRoleClient()
  if (!supabase) throw serviceUnavailable('Email suppression check is unavailable')

  const cutoffIso = new Date(now.getTime() - BOUNCE_SUPPRESSION_WINDOW_DAYS * DAY_MS).toISOString()
  const { data, error } = await supabase
    .from('email_bounces')
    .select('email, created_at')
    .in('email', normalized)
    .in('bounce_type', ['hard', 'complaint'])
    .gt('created_at', cutoffIso)

  if (error) throw serviceUnavailable('Email suppression lookup failed')

  for (const row of (data ?? []) as Array<{ email: string; created_at: string }>) {
    const key = row.email.trim().toLowerCase()
    const reenabledAt = matchedUsers.get(key)?.emailReenabledAt
    if (reenabledAt && Date.parse(row.created_at) <= Date.parse(reenabledAt)) continue
    suppressed.add(key)
  }
  return suppressed
}

const requireManagerTx = async (
  tx: Parameters<Parameters<InitDeps['prisma']['$transaction']>[0]>[0],
  documentId: string,
  requesterId: string,
  now: Date
) => {
  const doc = await tx.documentMetadata.findUnique({
    where: { documentId },
    select: {
      documentId: true,
      slug: true,
      title: true,
      ownerId: true,
      generalAccess: true,
      isPrivate: true,
      readOnly: true,
      deletedAt: true
    }
  })
  if (!doc || doc.deletedAt) return { status: 'not-found' as const }
  if (isOpenDocument(doc)) return { status: 'open-document' as const }

  const caller = { userId: requesterId }
  const grantLookup = await loadCallerDocumentGrant(tx, doc.documentId, caller, doc.ownerId)
  const resolution = resolveDocumentAccess(doc, caller, grantLookup.ok ? grantLookup.grant : null, {
    now,
    grantLookupFailed: !grantLookup.ok
  })
  if (resolution.status === 'unavailable') return { status: 'unavailable' as const }
  if (resolution.status !== 'allow' || !canManageGrants(resolution.effectiveRole)) {
    return { status: 'forbidden' as const }
  }
  return { status: 'ok' as const, doc, resolution }
}

export type InviteLinkMutationOutcome =
  | { status: 'ok'; data: DocumentInviteLinkView }
  | { status: 'unconfigured' }
  | { status: 'not-found' }
  | { status: 'link-not-found' }
  | { status: 'open-document' }
  | { status: 'unavailable' }
  | { status: 'forbidden' }
  | { status: 'role-not-above-floor' }

export async function createOrGetInviteLink(
  deps: InitDeps,
  args: {
    documentId: string
    requesterId: string
    role: InviteLinkRole
    expiryDays?: InviteLinkExpiryDays
  }
): Promise<InviteLinkMutationOutcome> {
  const secret = deps.inviteLinkSecret
  if (!isUsableInviteSecret(secret)) return { status: 'unconfigured' }
  const appUrl = deps.appUrl ?? 'https://docs.plus'
  const now = (deps.now ?? (() => new Date()))()

  return deps.prisma.$transaction(async (tx) => {
    await lockDocumentAccess(tx, args.documentId)
    const gate = await requireManagerTx(tx, args.documentId, args.requesterId, now)
    if (gate.status !== 'ok') return gate

    const generalAccess = resolveGeneralAccess(gate.doc)
    if (!isInviteLinkRoleAboveFloor(args.role, generalAccess)) {
      return { status: 'role-not-above-floor' as const }
    }

    const existing = await tx.documentInviteLink.findFirst({
      where: { documentId: gate.doc.documentId, role: args.role, revokedAt: null },
      select: { id: true, role: true, expiresAt: true, useCount: true }
    })

    if (existing && existing.expiresAt.getTime() > now.getTime()) {
      if (args.expiryDays !== undefined) {
        const updated = await tx.documentInviteLink.update({
          where: { id: existing.id },
          data: { expiresAt: new Date(now.getTime() + args.expiryDays * DAY_MS) },
          select: { id: true, role: true, expiresAt: true, useCount: true }
        })
        return { status: 'ok' as const, data: toInviteLinkView(updated, appUrl, secret) }
      }
      return { status: 'ok' as const, data: toInviteLinkView(existing, appUrl, secret) }
    }

    if (existing) {
      await tx.documentInviteLink.update({
        where: { id: existing.id },
        data: { revokedAt: now }
      })
    }

    const days = args.expiryDays ?? INVITE_LINK_DEFAULT_EXPIRY_DAYS
    const created = await tx.documentInviteLink.create({
      data: {
        documentId: gate.doc.documentId,
        role: args.role,
        createdBy: args.requesterId,
        createdAt: now,
        expiresAt: new Date(now.getTime() + days * DAY_MS)
      },
      select: { id: true, role: true, expiresAt: true, useCount: true }
    })
    return { status: 'ok' as const, data: toInviteLinkView(created, appUrl, secret) }
  }, TX_OPTIONS)
}

export async function updateInviteLinkExpiry(
  deps: InitDeps,
  args: {
    documentId: string
    requesterId: string
    role: InviteLinkRole
    expiryDays: InviteLinkExpiryDays
  }
): Promise<InviteLinkMutationOutcome> {
  const secret = deps.inviteLinkSecret
  if (!isUsableInviteSecret(secret)) return { status: 'unconfigured' }
  const appUrl = deps.appUrl ?? 'https://docs.plus'
  const now = (deps.now ?? (() => new Date()))()

  return deps.prisma.$transaction(async (tx) => {
    await lockDocumentAccess(tx, args.documentId)
    const gate = await requireManagerTx(tx, args.documentId, args.requesterId, now)
    if (gate.status !== 'ok') return gate

    const generalAccess = resolveGeneralAccess(gate.doc)
    if (!isInviteLinkRoleAboveFloor(args.role, generalAccess)) {
      return { status: 'role-not-above-floor' as const }
    }

    const existing = await tx.documentInviteLink.findFirst({
      where: {
        documentId: gate.doc.documentId,
        role: args.role,
        revokedAt: null,
        expiresAt: { gt: now }
      },
      select: { id: true }
    })
    if (!existing) return { status: 'link-not-found' as const }

    const updated = await tx.documentInviteLink.update({
      where: { id: existing.id },
      data: { expiresAt: new Date(now.getTime() + args.expiryDays * DAY_MS) },
      select: { id: true, role: true, expiresAt: true, useCount: true }
    })
    return { status: 'ok' as const, data: toInviteLinkView(updated, appUrl, secret) }
  }, TX_OPTIONS)
}

export type ResetInviteLinkOutcome =
  | InviteLinkMutationOutcome
  | { status: 'rate-limited'; retryAfter: number }
  | { status: 'rate-limit-unavailable' }

export async function resetInviteLink(
  deps: InitDeps,
  args: {
    documentId: string
    requesterId: string
    role: InviteLinkRole
    expiryDays?: InviteLinkExpiryDays
    consumeResetBudget: (
      documentId: string
    ) => Promise<
      { kind: 'allowed' } | { kind: 'limited'; retryAfter: number } | { kind: 'unavailable' }
    >
  }
): Promise<ResetInviteLinkOutcome> {
  const secret = deps.inviteLinkSecret
  if (!isUsableInviteSecret(secret)) return { status: 'unconfigured' }
  const appUrl = deps.appUrl ?? 'https://docs.plus'
  const now = (deps.now ?? (() => new Date()))()

  const preGate = await deps.prisma.$transaction(
    (tx) => requireManagerTx(tx, args.documentId, args.requesterId, now),
    TX_OPTIONS
  )
  if (preGate.status !== 'ok') return preGate

  const generalAccess = resolveGeneralAccess(preGate.doc)
  if (!isInviteLinkRoleAboveFloor(args.role, generalAccess)) {
    return { status: 'role-not-above-floor' }
  }

  const budget = await args.consumeResetBudget(args.documentId)
  if (budget.kind === 'unavailable') return { status: 'rate-limit-unavailable' }
  if (budget.kind === 'limited') {
    return { status: 'rate-limited', retryAfter: budget.retryAfter }
  }

  return deps.prisma.$transaction(async (tx) => {
    await lockDocumentAccess(tx, args.documentId)
    const gate = await requireManagerTx(tx, args.documentId, args.requesterId, now)
    if (gate.status !== 'ok') return gate

    const currentGeneralAccess = resolveGeneralAccess(gate.doc)
    if (!isInviteLinkRoleAboveFloor(args.role, currentGeneralAccess)) {
      return { status: 'role-not-above-floor' as const }
    }

    await tx.documentInviteLink.updateMany({
      where: { documentId: gate.doc.documentId, role: args.role, revokedAt: null },
      data: { revokedAt: now }
    })

    const days = args.expiryDays ?? INVITE_LINK_DEFAULT_EXPIRY_DAYS
    const created = await tx.documentInviteLink.create({
      data: {
        documentId: gate.doc.documentId,
        role: args.role,
        createdBy: args.requesterId,
        createdAt: now,
        expiresAt: new Date(now.getTime() + days * DAY_MS)
      },
      select: { id: true, role: true, expiresAt: true, useCount: true }
    })
    return { status: 'ok' as const, data: toInviteLinkView(created, appUrl, secret) }
  }, TX_OPTIONS)
}

export type PreviewInviteOutcome =
  { status: 'ok'; data: InvitePreviewResult } | { status: 'unconfigured' } | { status: 'invalid' }

export async function previewInvite(
  deps: InitDeps,
  args: { token: string; callerEmail?: string | null; isAnonymous?: boolean }
): Promise<PreviewInviteOutcome> {
  const secret = deps.inviteLinkSecret
  if (!isUsableInviteSecret(secret)) return { status: 'unconfigured' }
  const verified = verifyInviteToken(args.token, secret)
  if (!verified) return { status: 'invalid' }

  const now = (deps.now ?? (() => new Date()))()

  if (verified.kind === 'link') {
    const link = await deps.prisma.documentInviteLink.findUnique({
      where: { id: verified.id },
      select: {
        id: true,
        documentId: true,
        role: true,
        createdBy: true,
        expiresAt: true,
        revokedAt: true,
        metadata: {
          select: { documentId: true, slug: true, title: true, deletedAt: true }
        }
      }
    })
    if (
      !link ||
      !link.metadata ||
      link.metadata.deletedAt != null ||
      link.revokedAt != null ||
      link.expiresAt.getTime() <= now.getTime() ||
      link.role === 'full'
    ) {
      return { status: 'invalid' }
    }

    const tombstone = await deps.prisma.documentPurgeTombstone.findUnique({
      where: { documentId: link.documentId },
      select: { documentId: true }
    })
    if (tombstone) return { status: 'invalid' }

    const inviterName = await inviterNameOf(deps, link.createdBy)
    return {
      status: 'ok',
      data: {
        kind: 'link',
        documentId: link.metadata.documentId,
        slug: link.metadata.slug,
        title: link.metadata.title || link.metadata.slug,
        role: link.role,
        inviterName,
        expiresAt: link.expiresAt.toISOString()
      }
    }
  }

  const invite = await deps.prisma.documentEmailInvite.findUnique({
    where: { id: verified.id },
    select: {
      id: true,
      documentId: true,
      email: true,
      role: true,
      invitedBy: true,
      note: true,
      expiresAt: true,
      acceptedAt: true,
      revokedAt: true,
      metadata: {
        select: { documentId: true, slug: true, title: true, deletedAt: true }
      }
    }
  })
  if (
    !invite ||
    !invite.metadata ||
    invite.metadata.deletedAt != null ||
    invite.revokedAt != null ||
    invite.acceptedAt != null ||
    invite.expiresAt.getTime() <= now.getTime()
  ) {
    return { status: 'invalid' }
  }

  const tombstone = await deps.prisma.documentPurgeTombstone.findUnique({
    where: { documentId: invite.documentId },
    select: { documentId: true }
  })
  if (tombstone) return { status: 'invalid' }

  const inviterName = await inviterNameOf(deps, invite.invitedBy)
  const callerEmail =
    !args.isAnonymous && args.callerEmail ? args.callerEmail.trim().toLowerCase() : null
  const emailMismatch =
    callerEmail !== null ? callerEmail !== invite.email.trim().toLowerCase() : false

  return {
    status: 'ok',
    data: {
      kind: 'email',
      documentId: invite.metadata.documentId,
      slug: invite.metadata.slug,
      title: invite.metadata.title || invite.metadata.slug,
      role: invite.role,
      inviterName,
      expiresAt: invite.expiresAt.toISOString(),
      email: invite.email,
      note: invite.note,
      emailMismatch,
      allowMismatchClaim: invite.role !== 'full'
    }
  }
}

export type RedeemInviteOutcome =
  | { status: 'ok'; data: InviteRedeemResult }
  | { status: 'unconfigured' }
  | { status: 'invalid' }
  | { status: 'document-unavailable' }
  | { status: 'email-mismatch-forbidden' }
  | { status: 'grant-limit-exceeded' }

export async function redeemInvite(
  deps: InitDeps,
  args: {
    token: string
    callerId: string
    callerEmail?: string | null
    confirmMismatch?: boolean
  }
): Promise<RedeemInviteOutcome> {
  const secret = deps.inviteLinkSecret
  if (!isUsableInviteSecret(secret)) return { status: 'unconfigured' }
  const verified = verifyInviteToken(args.token, secret)
  if (!verified) return { status: 'invalid' }

  const mirror = resolveMirrorDeps(deps.mirror)
  const publish = deps.publishAccessEvent ?? publishDocumentAccessEvent
  const now = (deps.now ?? (() => new Date()))()

  if (verified.kind === 'link') {
    const initial = await deps.prisma.documentInviteLink.findUnique({
      where: { id: verified.id },
      select: { documentId: true }
    })
    if (!initial) return { status: 'invalid' }

    const txResult = await deps.prisma.$transaction(async (tx) => {
      await lockDocumentAccess(tx, initial.documentId)
      await lockDocumentGrant(tx, initial.documentId, args.callerId)

      const link = await tx.documentInviteLink.findUnique({
        where: { id: verified.id },
        select: {
          id: true,
          documentId: true,
          role: true,
          createdBy: true,
          createdAt: true,
          expiresAt: true,
          revokedAt: true,
          metadata: {
            select: {
              documentId: true,
              slug: true,
              ownerId: true,
              generalAccess: true,
              isPrivate: true,
              readOnly: true,
              deletedAt: true
            }
          }
        }
      })
      if (!link) return { status: 'invalid' as const }
      const tombstone = await tx.documentPurgeTombstone.findUnique({
        where: { documentId: link.documentId },
        select: { documentId: true }
      })
      if (!link.metadata || link.metadata.deletedAt != null || tombstone != null) {
        return { status: 'document-unavailable' as const }
      }
      if (
        link.revokedAt != null ||
        link.expiresAt.getTime() <= now.getTime() ||
        link.role === 'full'
      ) {
        return { status: 'invalid' as const }
      }

      const doc = link.metadata
      if (doc.ownerId === args.callerId) {
        return {
          status: 'ok' as const,
          granted: false,
          ownerId: doc.ownerId,
          effectiveRole: 'owner' as AllowedEffectiveRole,
          data: {
            status: 'already-granted' as const,
            documentId: doc.documentId,
            slug: doc.slug,
            role: 'owner' as AllowedEffectiveRole
          }
        }
      }

      const existingGrant = await tx.documentGrant.findUnique({
        where: { documentId_userId: { documentId: doc.documentId, userId: args.callerId } },
        select: { role: true, revokedAt: true, expiresAt: true }
      })
      if (!isInviteLinkUsableAfterRevoke(link.createdAt, existingGrant?.revokedAt)) {
        return { status: 'invalid' as const }
      }

      const existingActiveRole = activeGrantRole(existingGrant, now)
      if (existingActiveRole !== null && ROLE_RANK[existingActiveRole] >= ROLE_RANK[link.role]) {
        return {
          status: 'ok' as const,
          granted: false,
          ownerId: doc.ownerId,
          effectiveRole: existingActiveRole as AllowedEffectiveRole,
          data: {
            status: 'already-granted' as const,
            documentId: doc.documentId,
            slug: doc.slug,
            role: existingActiveRole as AllowedEffectiveRole
          }
        }
      }

      if (existingActiveRole === null) {
        const activeCount = await tx.documentGrant.count({
          where: {
            documentId: doc.documentId,
            revokedAt: null,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
          }
        })
        if (activeCount >= MAX_DOCUMENT_GRANTS) return { status: 'grant-limit-exceeded' as const }
      }

      await mirror.upsertGrant({
        documentId: doc.documentId,
        userId: args.callerId,
        role: link.role,
        expiresAt: null
      })

      await tx.documentGrant.upsert({
        where: { documentId_userId: { documentId: doc.documentId, userId: args.callerId } },
        create: {
          documentId: doc.documentId,
          userId: args.callerId,
          role: link.role,
          grantedBy: link.createdBy,
          inviteLinkId: link.id
        },
        update: {
          role: link.role,
          grantedBy: link.createdBy,
          inviteLinkId: link.id,
          revokedAt: null,
          expiresAt: null
        }
      })

      await tx.documentInviteLink.update({
        where: { id: link.id },
        data: { useCount: { increment: 1 } }
      })

      const nextResolution = resolveDocumentAccess(
        doc,
        { userId: args.callerId },
        { role: link.role, revokedAt: null, expiresAt: null },
        { now }
      )
      const effectiveRole: AllowedEffectiveRole =
        nextResolution.status === 'allow' ? nextResolution.effectiveRole : link.role

      return {
        status: 'ok' as const,
        granted: true,
        ownerId: doc.ownerId,
        effectiveRole,
        data: {
          status: 'granted' as const,
          documentId: doc.documentId,
          slug: doc.slug,
          role: link.role as AllowedEffectiveRole
        }
      }
    }, TX_OPTIONS)

    if (txResult.status !== 'ok') return txResult
    if (txResult.granted) {
      void publish({
        documentId: txResult.data.documentId,
        action: 'access-changed',
        ownerId: txResult.ownerId,
        userIds: [args.callerId],
        readOnly: !hasRoleAtLeast(txResult.effectiveRole, 'edit'),
        timestamp: now.toISOString()
      })
    }
    return { status: 'ok', data: txResult.data }
  }

  // Direct email invite (`dpe_`).
  const initial = await deps.prisma.documentEmailInvite.findUnique({
    where: { id: verified.id },
    select: { documentId: true }
  })
  if (!initial) return { status: 'invalid' }

  const txResult = await deps.prisma.$transaction(async (tx) => {
    await lockDocumentAccess(tx, initial.documentId)
    await lockDocumentGrant(tx, initial.documentId, args.callerId)

    const invite = await tx.documentEmailInvite.findUnique({
      where: { id: verified.id },
      select: {
        id: true,
        documentId: true,
        email: true,
        role: true,
        invitedBy: true,
        expiresAt: true,
        acceptedAt: true,
        revokedAt: true,
        metadata: {
          select: {
            documentId: true,
            slug: true,
            ownerId: true,
            generalAccess: true,
            isPrivate: true,
            readOnly: true,
            deletedAt: true
          }
        }
      }
    })
    if (!invite) return { status: 'invalid' as const }
    const tombstone = await tx.documentPurgeTombstone.findUnique({
      where: { documentId: invite.documentId },
      select: { documentId: true }
    })
    if (!invite.metadata || invite.metadata.deletedAt != null || tombstone != null) {
      return { status: 'document-unavailable' as const }
    }
    if (
      invite.revokedAt != null ||
      invite.acceptedAt != null ||
      invite.expiresAt.getTime() <= now.getTime()
    ) {
      return { status: 'invalid' as const }
    }

    const doc = invite.metadata
    const invitedEmail = invite.email.trim().toLowerCase()
    const currentEmail = args.callerEmail?.trim().toLowerCase() ?? ''
    const isMismatch = !currentEmail || currentEmail !== invitedEmail
    const allowMismatchClaim = invite.role !== 'full'

    if (isMismatch) {
      // Security ruling: Full access requires an exact verified email match; confirmMismatch forbidden.
      if (!allowMismatchClaim) return { status: 'email-mismatch-forbidden' as const }
      if (!args.confirmMismatch) {
        return {
          status: 'ok' as const,
          granted: false,
          ownerId: doc.ownerId,
          effectiveRole: invite.role as AllowedEffectiveRole,
          data: {
            status: 'email-mismatch' as const,
            documentId: doc.documentId,
            slug: doc.slug,
            role: invite.role as AllowedEffectiveRole,
            invitedEmail: invite.email,
            currentEmail: args.callerEmail ?? '',
            allowMismatchClaim: true
          }
        }
      }
    }

    if (doc.ownerId === args.callerId) {
      await tx.documentEmailInvite.update({
        where: { id: invite.id },
        data: { acceptedAt: now, acceptedByUserId: args.callerId }
      })
      return {
        status: 'ok' as const,
        granted: false,
        ownerId: doc.ownerId,
        effectiveRole: 'owner' as AllowedEffectiveRole,
        data: {
          status: 'already-granted' as const,
          documentId: doc.documentId,
          slug: doc.slug,
          role: 'owner' as AllowedEffectiveRole
        }
      }
    }

    const existingGrant = await tx.documentGrant.findUnique({
      where: { documentId_userId: { documentId: doc.documentId, userId: args.callerId } },
      select: { role: true, revokedAt: true, expiresAt: true }
    })
    const existingActiveRole = activeGrantRole(existingGrant, now)

    if (existingActiveRole !== null && ROLE_RANK[existingActiveRole] >= ROLE_RANK[invite.role]) {
      await tx.documentEmailInvite.update({
        where: { id: invite.id },
        data: { acceptedAt: now, acceptedByUserId: args.callerId }
      })
      return {
        status: 'ok' as const,
        granted: false,
        ownerId: doc.ownerId,
        effectiveRole: existingActiveRole as AllowedEffectiveRole,
        data: {
          status: 'already-granted' as const,
          documentId: doc.documentId,
          slug: doc.slug,
          role: existingActiveRole as AllowedEffectiveRole
        }
      }
    }

    if (existingActiveRole === null) {
      const activeCount = await tx.documentGrant.count({
        where: {
          documentId: doc.documentId,
          revokedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
        }
      })
      if (activeCount >= MAX_DOCUMENT_GRANTS) return { status: 'grant-limit-exceeded' as const }
    }

    await mirror.upsertGrant({
      documentId: doc.documentId,
      userId: args.callerId,
      role: invite.role,
      expiresAt: null
    })

    await tx.documentGrant.upsert({
      where: { documentId_userId: { documentId: doc.documentId, userId: args.callerId } },
      create: {
        documentId: doc.documentId,
        userId: args.callerId,
        role: invite.role,
        grantedBy: invite.invitedBy,
        emailInviteId: invite.id
      },
      update: {
        role: invite.role,
        grantedBy: invite.invitedBy,
        emailInviteId: invite.id,
        revokedAt: null,
        expiresAt: null
      }
    })

    await tx.documentEmailInvite.update({
      where: { id: invite.id },
      data: { acceptedAt: now, acceptedByUserId: args.callerId }
    })

    const nextResolution = resolveDocumentAccess(
      doc,
      { userId: args.callerId },
      { role: invite.role, revokedAt: null, expiresAt: null },
      { now }
    )
    const effectiveRole: AllowedEffectiveRole =
      nextResolution.status === 'allow' ? nextResolution.effectiveRole : invite.role

    return {
      status: 'ok' as const,
      granted: true,
      ownerId: doc.ownerId,
      effectiveRole,
      data: {
        status: 'granted' as const,
        documentId: doc.documentId,
        slug: doc.slug,
        role: invite.role as AllowedEffectiveRole
      }
    }
  }, TX_OPTIONS)

  if (txResult.status !== 'ok') return txResult
  if (txResult.granted) {
    void publish({
      documentId: txResult.data.documentId,
      action: 'access-changed',
      ownerId: txResult.ownerId,
      userIds: [args.callerId],
      readOnly: !hasRoleAtLeast(txResult.effectiveRole, 'edit'),
      timestamp: now.toISOString()
    })
  }
  return { status: 'ok', data: txResult.data }
}

export type CreateEmailInvitesOutcome =
  | { status: 'ok'; data: { results: EmailInviteItemResult[] } }
  | { status: 'unconfigured' }
  | { status: 'not-found' }
  | { status: 'open-document' }
  | { status: 'unavailable' }
  | { status: 'forbidden' }
  | { status: 'rate-limited'; retryAfter: number }
  | { status: 'rate-limit-unavailable' }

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
    consumeRateLimit: (
      key: string,
      points: number
    ) => Promise<
      { kind: 'allowed' } | { kind: 'limited'; retryAfter: number } | { kind: 'unavailable' }
    >
  }
): Promise<CreateEmailInvitesOutcome> {
  const secret = deps.inviteLinkSecret
  if (!isUsableInviteSecret(secret)) return { status: 'unconfigured' }
  const readNow = deps.now ?? (() => new Date())
  const now = readNow()

  const doc = await deps.prisma.documentMetadata.findUnique({
    where: { documentId: args.documentId },
    select: {
      documentId: true,
      slug: true,
      title: true,
      ownerId: true,
      generalAccess: true,
      isPrivate: true,
      readOnly: true,
      deletedAt: true
    }
  })
  if (!doc || doc.deletedAt) return { status: 'not-found' }
  if (isOpenDocument(doc)) return { status: 'open-document' }

  const caller = { userId: args.requesterId }
  const grantLookup = await loadCallerDocumentGrant(
    deps.prisma,
    doc.documentId,
    caller,
    doc.ownerId
  )
  const resolution = resolveDocumentAccess(doc, caller, grantLookup.ok ? grantLookup.grant : null, {
    now,
    grantLookupFailed: !grantLookup.ok
  })
  if (resolution.status === 'unavailable') return { status: 'unavailable' }
  if (resolution.status !== 'allow' || !canManageGrants(resolution.effectiveRole)) {
    return { status: 'forbidden' }
  }

  // Deduplicate normalized addresses while preserving submission order.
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

  const validateEmails = deps.validateEmails ?? ((list) => validateEmailBatch(list))
  const mxValidity =
    syntaxCandidates.length > 0
      ? await validateEmails(syntaxCandidates)
      : new Map<string, boolean>()

  const validEmails: string[] = []
  for (const email of syntaxCandidates) {
    if (mxValidity.get(email) === true) validEmails.push(email)
    else preStatus.set(email, { email, status: 'invalid' })
  }

  const lookupUsers = deps.lookupUsersByEmail ?? defaultLookupUsersByEmail
  const checkSuppressed = deps.getSuppressedEmails ?? defaultGetSuppressedEmails
  const matchedUsers =
    validEmails.length > 0 ? await lookupUsers(validEmails) : new Map<string, MatchedEmailUser>()
  const suppressedEmails =
    validEmails.length > 0
      ? await checkSuppressed(validEmails, matchedUsers, now)
      : new Set<string>()

  const fetchProfiles = deps.getOwnerProfiles ?? getOwnerProfiles
  const inviterProfiles = validEmails.length > 0 ? await fetchProfiles([args.requesterId]) : []
  const inviterProfile = inviterProfiles[0]
  const inviterName = inviterProfile?.display_name || inviterProfile?.full_name || 'Someone'
  const inviterAvatarUrl = inviterProfile?.avatar_url ?? undefined
  const cleanNote = args.note?.trim() || undefined

  const mirror = resolveMirrorDeps(deps.mirror)
  const publish = deps.publishAccessEvent ?? publishDocumentAccessEvent
  const enqueueMail = deps.enqueueInviteEmail ?? queueDocumentInviteEmail
  const documentTitle = doc.title || doc.slug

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
      if (doc.ownerId && matchedUser.id === doc.ownerId) {
        results.push({ email, status: 'skipped-self' })
        continue
      }

      const grantOutcome = await deps.prisma.$transaction(async (tx) => {
        const txNow = readNow()
        await lockDocumentAccess(tx, doc.documentId)
        await lockDocumentGrant(tx, doc.documentId, matchedUser.id)

        const gate = await requireManagerTx(tx, doc.documentId, args.requesterId, txNow)
        if (gate.status !== 'ok') return gate
        const currentDoc = gate.doc
        if (currentDoc.ownerId && matchedUser.id === currentDoc.ownerId) {
          return { status: 'skipped-self' as const }
        }

        const existingGrant = await tx.documentGrant.findUnique({
          where: {
            documentId_userId: { documentId: currentDoc.documentId, userId: matchedUser.id }
          },
          select: { revokedAt: true, expiresAt: true }
        })
        const alreadyActive =
          activeGrantRole(
            existingGrant
              ? {
                  role: args.role,
                  revokedAt: existingGrant.revokedAt,
                  expiresAt: existingGrant.expiresAt
                }
              : null,
            txNow
          ) !== null

        if (!alreadyActive) {
          const activeCount = await tx.documentGrant.count({
            where: {
              documentId: currentDoc.documentId,
              revokedAt: null,
              OR: [{ expiresAt: null }, { expiresAt: { gt: txNow } }]
            }
          })
          if (activeCount >= MAX_DOCUMENT_GRANTS) return { status: 'cap-reached' as const }
        }

        await mirror.upsertGrant({
          documentId: currentDoc.documentId,
          userId: matchedUser.id,
          role: args.role,
          expiresAt: null
        })

        await tx.documentGrant.upsert({
          where: {
            documentId_userId: { documentId: currentDoc.documentId, userId: matchedUser.id }
          },
          create: {
            documentId: currentDoc.documentId,
            userId: matchedUser.id,
            role: args.role,
            grantedBy: args.requesterId
          },
          update: {
            role: args.role,
            grantedBy: args.requesterId,
            revokedAt: null,
            expiresAt: null
          }
        })

        // Clear any lingering pending email invite for this newly granted member.
        await tx.documentEmailInvite.updateMany({
          where: { documentId: currentDoc.documentId, email, acceptedAt: null, revokedAt: null },
          data: { revokedAt: txNow }
        })

        const nextResolution = resolveDocumentAccess(
          currentDoc,
          { userId: matchedUser.id },
          { role: args.role, revokedAt: null, expiresAt: null },
          { now: txNow }
        )
        const effectiveRole: AllowedEffectiveRole =
          nextResolution.status === 'allow' ? nextResolution.effectiveRole : args.role
        return {
          status: 'granted' as const,
          effectiveRole,
          doc: currentDoc,
          timestamp: txNow.toISOString()
        }
      }, TX_OPTIONS)

      if (
        grantOutcome.status === 'not-found' ||
        grantOutcome.status === 'open-document' ||
        grantOutcome.status === 'unavailable' ||
        grantOutcome.status === 'forbidden'
      ) {
        return grantOutcome
      }
      if (grantOutcome.status === 'skipped-self') {
        results.push({ email, status: 'skipped-self' })
        continue
      }
      if (grantOutcome.status === 'cap-reached') {
        results.push({ email, status: 'cap-reached' })
        continue
      }

      void publish({
        documentId: grantOutcome.doc.documentId,
        action: 'access-changed',
        ownerId: grantOutcome.doc.ownerId,
        userIds: [matchedUser.id],
        readOnly: !hasRoleAtLeast(grantOutcome.effectiveRole, 'edit'),
        timestamp: grantOutcome.timestamp
      })

      if (args.notify && !isSuppressed) {
        try {
          await enqueueMail({
            recipientEmail: email,
            documentId: grantOutcome.doc.documentId,
            documentTitle: grantOutcome.doc.title || grantOutcome.doc.slug || documentTitle,
            documentSlug: grantOutcome.doc.slug,
            inviterName,
            inviterAvatarUrl,
            role: args.role,
            note: cleanNote,
            isDirectGrant: true
          })
        } catch (err) {
          deps.logger.warn(
            { err, documentId: grantOutcome.doc.documentId, to: maskEmail(email) },
            'Failed to enqueue direct grant notification email'
          )
        }
      }

      results.push({ email, status: 'granted', role: args.role })
      continue
    }

    // Unregistered recipient: bounce suppression skips creating pending invite and queueing mail.
    if (isSuppressed) {
      results.push({ email, status: 'suppressed' })
      continue
    }

    const pendingOutcome = await deps.prisma.$transaction(async (tx) => {
      const txNow = readNow()
      await lockDocumentAccess(tx, doc.documentId)

      const gate = await requireManagerTx(tx, doc.documentId, args.requesterId, txNow)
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
          role: args.role,
          invitedBy: args.requesterId,
          note: cleanNote ?? null,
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
    }, TX_OPTIONS)

    if (
      pendingOutcome.status === 'not-found' ||
      pendingOutcome.status === 'open-document' ||
      pendingOutcome.status === 'unavailable' ||
      pendingOutcome.status === 'forbidden'
    ) {
      return pendingOutcome
    }
    if (pendingOutcome.status === 'already-pending') {
      results.push({
        email,
        status: 'already-pending',
        role: pendingOutcome.role,
        inviteId: pendingOutcome.inviteId
      })
      continue
    }
    if (pendingOutcome.status === 'cap-reached') {
      results.push({ email, status: 'cap-reached' })
      continue
    }

    // Queue job with inviteId ONLY — worker derives the HMAC `dpe_` token at render time.
    await enqueueMail(
      {
        inviteId: pendingOutcome.inviteId,
        recipientEmail: email,
        documentId: pendingOutcome.doc.documentId,
        documentTitle: pendingOutcome.doc.title || pendingOutcome.doc.slug || documentTitle,
        documentSlug: pendingOutcome.doc.slug,
        inviterName,
        inviterAvatarUrl,
        role: pendingOutcome.role,
        note: cleanNote,
        isDirectGrant: false
      },
      `doc-invite-${pendingOutcome.inviteId}`
    )

    results.push({
      email,
      status: 'invited',
      role: pendingOutcome.role,
      inviteId: pendingOutcome.inviteId
    })
  }

  return { status: 'ok', data: { results } }
}

export type ResendEmailInviteOutcome =
  | { status: 'ok'; data: EmailInviteSummary }
  | { status: 'unconfigured' }
  | { status: 'not-found' }
  | { status: 'invite-not-found' }
  | { status: 'open-document' }
  | { status: 'unavailable' }
  | { status: 'forbidden' }
  | { status: 'suppressed' }
  | { status: 'rate-limited'; retryAfter: number }
  | { status: 'rate-limit-unavailable' }

export async function resendEmailInvite(
  deps: InitDeps,
  args: {
    documentId: string
    inviteId: string
    requesterId: string
    consumeCooldown: (
      inviteId: string
    ) => Promise<
      { kind: 'allowed' } | { kind: 'limited'; retryAfter: number } | { kind: 'unavailable' }
    >
  }
): Promise<ResendEmailInviteOutcome> {
  const secret = deps.inviteLinkSecret
  if (!isUsableInviteSecret(secret)) return { status: 'unconfigured' }
  const readNow = deps.now ?? (() => new Date())
  const now = readNow()

  const preCheck = await deps.prisma.$transaction(async (tx) => {
    const gate = await requireManagerTx(tx, args.documentId, args.requesterId, now)
    if (gate.status !== 'ok') return gate

    const invite = await tx.documentEmailInvite.findFirst({
      where: {
        id: args.inviteId,
        documentId: gate.doc.documentId,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: now }
      },
      select: { id: true, email: true }
    })
    if (!invite) return { status: 'invite-not-found' as const }
    return { status: 'ok' as const, invite }
  }, TX_OPTIONS)
  if (preCheck.status !== 'ok') return preCheck

  const checkSuppressed = deps.getSuppressedEmails ?? defaultGetSuppressedEmails
  const suppressed = await checkSuppressed([preCheck.invite.email], new Map(), now)
  if (suppressed.has(preCheck.invite.email.trim().toLowerCase())) return { status: 'suppressed' }

  const cooldown = await args.consumeCooldown(preCheck.invite.id)
  if (cooldown.kind === 'unavailable') return { status: 'rate-limit-unavailable' }
  if (cooldown.kind === 'limited') {
    return { status: 'rate-limited', retryAfter: cooldown.retryAfter }
  }

  const txResult = await deps.prisma.$transaction(async (tx) => {
    const txNow = readNow()
    await lockDocumentAccess(tx, args.documentId)
    const gate = await requireManagerTx(tx, args.documentId, args.requesterId, txNow)
    if (gate.status !== 'ok') return gate

    const existing = await tx.documentEmailInvite.findFirst({
      where: {
        id: args.inviteId,
        documentId: gate.doc.documentId,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: txNow }
      },
      select: { id: true }
    })
    if (!existing) return { status: 'invite-not-found' as const }

    const nextExpiresAt = new Date(txNow.getTime() + EMAIL_INVITE_TTL_DAYS * DAY_MS)
    const updated = await tx.documentEmailInvite.update({
      where: { id: existing.id },
      data: { expiresAt: nextExpiresAt },
      select: { id: true, email: true, role: true, expiresAt: true, note: true }
    })
    return { status: 'ok' as const, doc: gate.doc, updated, txNow }
  }, TX_OPTIONS)
  if (txResult.status !== 'ok') return txResult

  const fetchProfiles = deps.getOwnerProfiles ?? getOwnerProfiles
  const inviterProfile = (await fetchProfiles([args.requesterId]))[0]
  const inviterName = inviterProfile?.display_name || inviterProfile?.full_name || 'Someone'
  const enqueueMail = deps.enqueueInviteEmail ?? queueDocumentInviteEmail

  await enqueueMail(
    {
      inviteId: txResult.updated.id,
      recipientEmail: txResult.updated.email,
      documentId: txResult.doc.documentId,
      documentTitle: txResult.doc.title || txResult.doc.slug,
      documentSlug: txResult.doc.slug,
      inviterName,
      inviterAvatarUrl: inviterProfile?.avatar_url ?? undefined,
      role: txResult.updated.role,
      note: txResult.updated.note ?? undefined,
      isDirectGrant: false
    },
    `doc-invite-resend-${txResult.updated.id}-${txResult.txNow.getTime()}`
  )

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

export type UpdateEmailInviteOutcome =
  | { status: 'ok'; data: EmailInviteSummary }
  | { status: 'not-found' }
  | { status: 'invite-not-found' }
  | { status: 'open-document' }
  | { status: 'unavailable' }
  | { status: 'forbidden' }

export async function updateEmailInviteRole(
  deps: InitDeps,
  args: { documentId: string; inviteId: string; requesterId: string; role: DocumentRole }
): Promise<UpdateEmailInviteOutcome> {
  const now = (deps.now ?? (() => new Date()))()

  return deps.prisma.$transaction(async (tx) => {
    await lockDocumentAccess(tx, args.documentId)
    const gate = await requireManagerTx(tx, args.documentId, args.requesterId, now)
    if (gate.status !== 'ok') return gate

    const existing = await tx.documentEmailInvite.findFirst({
      where: {
        id: args.inviteId,
        documentId: gate.doc.documentId,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: now }
      },
      select: { id: true }
    })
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
  }, TX_OPTIONS)
}

export type RevokeEmailInviteOutcome =
  | { status: 'ok'; data: { revoked: true } }
  | { status: 'not-found' }
  | { status: 'invite-not-found' }
  | { status: 'open-document' }
  | { status: 'unavailable' }
  | { status: 'forbidden' }

export async function revokeEmailInvite(
  deps: InitDeps,
  args: { documentId: string; inviteId: string; requesterId: string }
): Promise<RevokeEmailInviteOutcome> {
  const now = (deps.now ?? (() => new Date()))()

  return deps.prisma.$transaction(async (tx) => {
    await lockDocumentAccess(tx, args.documentId)
    const gate = await requireManagerTx(tx, args.documentId, args.requesterId, now)
    if (gate.status !== 'ok') return gate

    const existing = await tx.documentEmailInvite.findFirst({
      where: {
        id: args.inviteId,
        documentId: gate.doc.documentId,
        acceptedAt: null,
        revokedAt: null
      },
      select: { id: true }
    })
    if (!existing) return { status: 'invite-not-found' as const }

    await tx.documentEmailInvite.update({
      where: { id: existing.id },
      data: { revokedAt: now }
    })

    return { status: 'ok' as const, data: { revoked: true as const } }
  }, TX_OPTIONS)
}

export type UpdateDocumentSettingsOutcome =
  | { status: 'ok'; data: { agentAccessPolicy: AgentAccessPolicy } }
  | { status: 'not-found' }
  | { status: 'open-document' }
  | { status: 'forbidden' }

export async function updateDocumentSettings(
  deps: InitDeps,
  args: { documentId: string; requesterId: string; agentAccessPolicy: AgentAccessPolicy }
): Promise<UpdateDocumentSettingsOutcome> {
  const doc = await deps.prisma.documentMetadata.findUnique({
    where: { documentId: args.documentId },
    select: { documentId: true, ownerId: true, deletedAt: true }
  })
  if (!doc || doc.deletedAt) return { status: 'not-found' }
  if (isOpenDocument(doc)) return { status: 'open-document' }

  const role = isDocumentOwner(doc, args.requesterId) ? 'owner' : 'none'
  if (!canChangeDocumentSettings(role)) return { status: 'forbidden' }

  const updated = await deps.prisma.documentMetadata.update({
    where: { documentId: doc.documentId },
    data: { agentAccessPolicy: args.agentAccessPolicy },
    select: { agentAccessPolicy: true }
  })
  return { status: 'ok', data: { agentAccessPolicy: updated.agentAccessPolicy } }
}
