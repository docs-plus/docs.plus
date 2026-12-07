import {
  type DocumentRole,
  isInviteLinkRoleAboveFloor,
  requireDocumentManager,
  resolveGeneralAccess
} from '../../../lib/documentAccess'
import { ACCESS_TX_OPTIONS, lockDocumentAccess } from '../../../lib/documentAccessMirror'
import { buildInviteUrl, isUsableInviteSecret, signInviteLinkToken } from '../domain/inviteTokens'
import {
  type CreateOrGetInviteLinkOutcome,
  type DocumentInviteLinkView,
  type InitDeps,
  INVITE_LINK_DEFAULT_EXPIRY_DAYS,
  type InviteLinkExpiryDays,
  type InviteLinkRole,
  type InviteRateLimitOutcome,
  type ResetInviteLinkOutcome,
  type UpdateInviteLinkOutcome
} from '../types'

const DAY_MS = 86_400_000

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

export async function createOrGetInviteLink(
  deps: InitDeps,
  args: {
    documentId: string
    requesterId: string
    role: InviteLinkRole
    expiryDays?: InviteLinkExpiryDays
  }
): Promise<CreateOrGetInviteLinkOutcome> {
  const secret = deps.inviteLinkSecret
  if (!isUsableInviteSecret(secret)) return { status: 'unconfigured' }
  const appUrl = deps.appUrl ?? 'https://docs.plus'
  const now = (deps.now ?? (() => new Date()))()

  return deps.prisma.$transaction(async (tx) => {
    await lockDocumentAccess(tx, args.documentId)
    const gate = await requireDocumentManager(tx, args.documentId, args.requesterId, now)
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
  }, ACCESS_TX_OPTIONS)
}

export async function updateInviteLinkExpiry(
  deps: InitDeps,
  args: {
    documentId: string
    requesterId: string
    role: InviteLinkRole
    expiryDays: InviteLinkExpiryDays
  }
): Promise<UpdateInviteLinkOutcome> {
  const secret = deps.inviteLinkSecret
  if (!isUsableInviteSecret(secret)) return { status: 'unconfigured' }
  const appUrl = deps.appUrl ?? 'https://docs.plus'
  const now = (deps.now ?? (() => new Date()))()

  return deps.prisma.$transaction(async (tx) => {
    await lockDocumentAccess(tx, args.documentId)
    const gate = await requireDocumentManager(tx, args.documentId, args.requesterId, now)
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
  }, ACCESS_TX_OPTIONS)
}

export async function resetInviteLink(
  deps: InitDeps,
  args: {
    documentId: string
    requesterId: string
    role: InviteLinkRole
    expiryDays?: InviteLinkExpiryDays
    consumeResetBudget: (documentId: string) => Promise<InviteRateLimitOutcome>
  }
): Promise<ResetInviteLinkOutcome> {
  const secret = deps.inviteLinkSecret
  if (!isUsableInviteSecret(secret)) return { status: 'unconfigured' }
  const appUrl = deps.appUrl ?? 'https://docs.plus'
  const now = (deps.now ?? (() => new Date()))()

  const preGate = await requireDocumentManager(deps.prisma, args.documentId, args.requesterId, now)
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
    const gate = await requireDocumentManager(tx, args.documentId, args.requesterId, now)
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
  }, ACCESS_TX_OPTIONS)
}
