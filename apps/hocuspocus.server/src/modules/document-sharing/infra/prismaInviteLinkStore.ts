import type { Prisma, PrismaClient } from '../../../generated/prisma/client'
import {
  isInviteLinkRoleAboveFloor,
  type ManagedDocumentMeta,
  requireDocumentManager,
  resolveGeneralAccess
} from '../../../lib/documentAccess'
import {
  type AccessTransitionEffects,
  withDocumentAccessLock
} from '../../../lib/documentAccessTransactions'
import { decideLinkRedeem } from '../domain/sharingPolicy'
import {
  type ActiveInviteLinkRecord,
  INVITE_LINK_DEFAULT_EXPIRY_DAYS,
  type InviteLinkExpiryDays,
  type InviteLinkRole,
  type InvitePreviewRecord,
  type ManagerGateError,
  type RedeemInviteStoreOutcome,
  type SharingStorePort
} from '../types'
import {
  DAY_MS,
  INVITE_DOC_SELECT,
  isDocumentPurged,
  LINK_VIEW_SELECT,
  runRedeemTx
} from './prismaAccessStore'

const createInviteLinkRow = async (
  tx: Prisma.TransactionClient,
  args: {
    documentId: string
    role: InviteLinkRole
    createdBy: string
    expiryDays?: InviteLinkExpiryDays
    now: Date
  }
): Promise<ActiveInviteLinkRecord> => {
  const days = args.expiryDays ?? INVITE_LINK_DEFAULT_EXPIRY_DAYS
  const created = await tx.documentInviteLink.create({
    data: {
      documentId: args.documentId,
      role: args.role,
      createdBy: args.createdBy,
      createdAt: args.now,
      expiresAt: new Date(args.now.getTime() + days * DAY_MS)
    },
    select: LINK_VIEW_SELECT
  })
  return { ...created, role: args.role }
}

export const createPrismaInviteLinkStore = ({
  prisma,
  effects
}: {
  prisma: PrismaClient
  effects: AccessTransitionEffects
}): Pick<
  SharingStorePort,
  'createOrGetInviteLink' | 'updateInviteLinkExpiry' | 'resetInviteLink'
> & {
  readLinkInviteForPreview: (
    id: string
  ) => Promise<Extract<InvitePreviewRecord, { kind: 'link' }> | null>
  redeemLinkInvite: (args: {
    id: string
    callerId: string
    now: Date
  }) => Promise<RedeemInviteStoreOutcome>
} => {
  const withManagedInviteLinkLock = <T>(
    args: { documentId: string; requesterId: string; role: InviteLinkRole; now: Date },
    fn: (tx: Prisma.TransactionClient, doc: ManagedDocumentMeta) => Promise<T>
  ): Promise<T | ManagerGateError | { status: 'role-not-above-floor' }> =>
    withDocumentAccessLock(prisma, args.documentId, async (tx) => {
      const gate = await requireDocumentManager(tx, args.documentId, args.requesterId, args.now)
      if (gate.status !== 'ok') return gate
      if (!isInviteLinkRoleAboveFloor(args.role, resolveGeneralAccess(gate.doc))) {
        return { status: 'role-not-above-floor' as const }
      }
      return fn(tx, gate.doc)
    })

  return {
    createOrGetInviteLink: ({ documentId, requesterId, role, expiryDays, now }) =>
      withManagedInviteLinkLock({ documentId, requesterId, role, now }, async (tx, doc) => {
        const existing = await tx.documentInviteLink.findFirst({
          where: { documentId: doc.documentId, role, revokedAt: null },
          select: LINK_VIEW_SELECT
        })
        if (existing && existing.expiresAt.getTime() > now.getTime()) {
          if (expiryDays === undefined) {
            return { status: 'ok' as const, link: { ...existing, role } }
          }
          const updated = await tx.documentInviteLink.update({
            where: { id: existing.id },
            data: { expiresAt: new Date(now.getTime() + expiryDays * DAY_MS) },
            select: LINK_VIEW_SELECT
          })
          return { status: 'ok' as const, link: { ...updated, role } }
        }
        if (existing) {
          await tx.documentInviteLink.update({
            where: { id: existing.id },
            data: { revokedAt: now }
          })
        }
        const created = await createInviteLinkRow(tx, {
          documentId: doc.documentId,
          role,
          createdBy: requesterId,
          expiryDays,
          now
        })
        return { status: 'ok' as const, link: created }
      }),

    updateInviteLinkExpiry: ({ documentId, requesterId, role, expiryDays, now }) =>
      withManagedInviteLinkLock({ documentId, requesterId, role, now }, async (tx, doc) => {
        const existing = await tx.documentInviteLink.findFirst({
          where: { documentId: doc.documentId, role, revokedAt: null, expiresAt: { gt: now } },
          select: { id: true }
        })
        if (!existing) return { status: 'link-not-found' as const }
        const updated = await tx.documentInviteLink.update({
          where: { id: existing.id },
          data: { expiresAt: new Date(now.getTime() + expiryDays * DAY_MS) },
          select: LINK_VIEW_SELECT
        })
        return { status: 'ok' as const, link: { ...updated, role } }
      }),

    resetInviteLink: ({ documentId, requesterId, role, expiryDays, now }) =>
      withManagedInviteLinkLock({ documentId, requesterId, role, now }, async (tx, doc) => {
        await tx.documentInviteLink.updateMany({
          where: { documentId: doc.documentId, role, revokedAt: null },
          data: { revokedAt: now }
        })
        const created = await createInviteLinkRow(tx, {
          documentId: doc.documentId,
          role,
          createdBy: requesterId,
          expiryDays,
          now
        })
        return { status: 'ok' as const, link: created }
      }),

    readLinkInviteForPreview: async (id) => {
      const link = await prisma.documentInviteLink.findUnique({
        where: { id },
        select: {
          id: true,
          documentId: true,
          role: true,
          createdBy: true,
          expiresAt: true,
          revokedAt: true,
          metadata: { select: INVITE_DOC_SELECT }
        }
      })
      if (!link) return null
      return { kind: 'link', ...link, purged: await isDocumentPurged(prisma, link.documentId) }
    },

    redeemLinkInvite: async ({ id, callerId, now }) => {
      const initial = await prisma.documentInviteLink.findUnique({
        where: { id },
        select: { documentId: true }
      })
      if (!initial) return { status: 'invalid' }

      return runRedeemTx({
        prisma,
        documentId: initial.documentId,
        callerId,
        now,
        effects,
        prepare: async (tx, txNow, existingGrant) => {
          const link = await tx.documentInviteLink.findUnique({
            where: { id },
            select: {
              id: true,
              documentId: true,
              role: true,
              createdBy: true,
              createdAt: true,
              expiresAt: true,
              revokedAt: true,
              metadata: { select: INVITE_DOC_SELECT }
            }
          })
          const purged = link ? await isDocumentPurged(tx, link.documentId) : false
          const decision = decideLinkRedeem({
            link,
            metadata: link?.metadata ?? null,
            purged,
            callerId,
            existingGrant,
            now: txNow
          })
          if (decision.action === 'abort') {
            return { proceed: false as const, value: decision.outcome }
          }
          return {
            proceed: true as const,
            doc: decision.doc,
            role: decision.role,
            grantedBy: decision.grantedBy,
            inviteLinkId: decision.inviteLinkId,
            afterUpsert: async (writeTx) => {
              await writeTx.documentInviteLink.update({
                where: { id: decision.inviteLinkId },
                data: { useCount: { increment: 1 } }
              })
              return {
                status: 'granted' as const,
                documentId: decision.doc.documentId,
                slug: decision.doc.slug,
                role: decision.role
              }
            }
          }
        }
      })
    }
  }
}
