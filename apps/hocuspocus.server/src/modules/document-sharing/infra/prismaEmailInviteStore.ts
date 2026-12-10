import type { Prisma, PrismaClient } from '../../../generated/prisma/client'
import { type ManagedDocumentMeta, requireDocumentManager } from '../../../lib/documentAccess'
import {
  type AccessTransitionEffects,
  grantDocumentAccess,
  withDocumentAccessLock
} from '../../../lib/documentAccessTransactions'
import { decideEmailRedeem } from '../domain/sharingPolicy'
import {
  EMAIL_INVITE_TTL_DAYS,
  type InvitePreviewRecord,
  type ManagerGateError,
  MAX_PENDING_EMAIL_INVITES,
  type RedeemInviteStoreOutcome,
  type SharingStorePort
} from '../types'
import { DAY_MS, INVITE_DOC_SELECT, isDocumentPurged, runRedeemTx } from './prismaAccessStore'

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

export const createPrismaEmailInviteStore = ({
  prisma,
  effects
}: {
  prisma: PrismaClient
  effects: AccessTransitionEffects
}): Pick<
  SharingStorePort,
  | 'grantMatchedEmailRecipient'
  | 'createPendingEmailInvite'
  | 'findPendingEmailInviteForManager'
  | 'extendPendingEmailInvite'
  | 'updateEmailInviteRole'
  | 'revokeEmailInvite'
> & {
  readEmailInviteForPreview: (
    id: string
  ) => Promise<Extract<InvitePreviewRecord, { kind: 'email' }> | null>
  redeemEmailInvite: (args: {
    id: string
    callerId: string
    callerEmail?: string | null
    confirmMismatch?: boolean
    now: Date
  }) => Promise<RedeemInviteStoreOutcome>
} => {
  const withPendingEmailInviteLock = <T>(
    args: {
      documentId: string
      inviteId: string
      requesterId: string
      now: Date
      requireUnexpired: boolean
    },
    fn: (tx: Prisma.TransactionClient, doc: ManagedDocumentMeta, inviteId: string) => Promise<T>
  ): Promise<T | ManagerGateError | { status: 'invite-not-found' }> =>
    withDocumentAccessLock(prisma, args.documentId, async (tx) => {
      const gate = await requireDocumentManager(tx, args.documentId, args.requesterId, args.now)
      if (gate.status !== 'ok') return gate
      const existing = await findActivePendingEmailInvite(
        tx,
        {
          documentId: gate.doc.documentId,
          inviteId: args.inviteId,
          now: args.now,
          requireUnexpired: args.requireUnexpired
        },
        { id: true }
      )
      if (!existing) return { status: 'invite-not-found' as const }
      return fn(tx, gate.doc, existing.id)
    })

  return {
    readEmailInviteForPreview: async (id) => {
      const invite = await prisma.documentEmailInvite.findUnique({
        where: { id },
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
          metadata: { select: INVITE_DOC_SELECT }
        }
      })
      if (!invite) return null
      return { kind: 'email', ...invite, purged: await isDocumentPurged(prisma, invite.documentId) }
    },

    redeemEmailInvite: async ({ id, callerId, callerEmail, confirmMismatch, now }) => {
      const initial = await prisma.documentEmailInvite.findUnique({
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
          const invite = await tx.documentEmailInvite.findUnique({
            where: { id },
            select: {
              id: true,
              documentId: true,
              email: true,
              role: true,
              invitedBy: true,
              expiresAt: true,
              acceptedAt: true,
              revokedAt: true,
              metadata: { select: INVITE_DOC_SELECT }
            }
          })
          const purged = invite ? await isDocumentPurged(tx, invite.documentId) : false
          const decision = decideEmailRedeem({
            invite,
            metadata: invite?.metadata ?? null,
            purged,
            callerId,
            callerEmail,
            confirmMismatch,
            existingGrant,
            now: txNow
          })
          if (decision.action === 'abort') {
            return { proceed: false as const, value: decision.outcome }
          }
          if (decision.action === 'accept-already-granted') {
            await tx.documentEmailInvite.update({
              where: { id: decision.inviteId },
              data: { acceptedAt: txNow, acceptedByUserId: callerId }
            })
            return { proceed: false as const, value: decision.outcome }
          }
          return {
            proceed: true as const,
            doc: decision.doc,
            role: decision.role,
            grantedBy: decision.grantedBy,
            emailInviteId: decision.emailInviteId,
            afterUpsert: async (writeTx) => {
              await writeTx.documentEmailInvite.update({
                where: { id: decision.emailInviteId },
                data: { acceptedAt: txNow, acceptedByUserId: callerId }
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
    },

    grantMatchedEmailRecipient: async ({
      documentId,
      requesterId,
      targetUserId,
      email,
      role,
      now
    }) => {
      const outcome = await grantDocumentAccess<
        { documentId: string; title: string | null; slug: string },
        ManagerGateError | { status: 'skipped-self' }
      >({
        prisma,
        documentId,
        targetUserId,
        now,
        effects,
        prepare: async (tx, txNow) => {
          const gate = await requireDocumentManager(tx, documentId, requesterId, txNow)
          if (gate.status !== 'ok') return { proceed: false as const, value: gate }
          if (gate.doc.ownerId && targetUserId === gate.doc.ownerId) {
            return { proceed: false as const, value: { status: 'skipped-self' as const } }
          }
          return {
            proceed: true as const,
            doc: gate.doc,
            role,
            grantedBy: requesterId,
            afterUpsert: async (writeTx) => {
              await writeTx.documentEmailInvite.updateMany({
                where: {
                  documentId: gate.doc.documentId,
                  email,
                  acceptedAt: null,
                  revokedAt: null
                },
                data: { revokedAt: txNow }
              })
              return {
                documentId: gate.doc.documentId,
                title: gate.doc.title,
                slug: gate.doc.slug
              }
            }
          }
        }
      })
      if (outcome.status === 'aborted') return outcome.value
      return outcome.status === 'grant-limit-exceeded'
        ? { status: 'cap-reached' }
        : { status: 'granted', doc: outcome.result }
    },

    createPendingEmailInvite: ({ documentId, requesterId, email, role, note, now }) =>
      withDocumentAccessLock(prisma, documentId, async (tx) => {
        const gate = await requireDocumentManager(tx, documentId, requesterId, now)
        if (gate.status !== 'ok') return gate
        const currentDoc = gate.doc

        const existing = await tx.documentEmailInvite.findFirst({
          where: { documentId: currentDoc.documentId, email, acceptedAt: null, revokedAt: null },
          select: { id: true, role: true, expiresAt: true }
        })
        if (existing && existing.expiresAt.getTime() > now.getTime()) {
          return { status: 'already-pending' as const, inviteId: existing.id, role: existing.role }
        }
        if (existing) {
          await tx.documentEmailInvite.update({
            where: { id: existing.id },
            data: { revokedAt: now }
          })
        }

        const openCount = await tx.documentEmailInvite.count({
          where: {
            documentId: currentDoc.documentId,
            acceptedAt: null,
            revokedAt: null,
            expiresAt: { gt: now }
          }
        })
        if (openCount >= MAX_PENDING_EMAIL_INVITES) return { status: 'cap-reached' as const }

        const created = await tx.documentEmailInvite.create({
          data: {
            documentId: currentDoc.documentId,
            email,
            role,
            invitedBy: requesterId,
            note,
            expiresAt: new Date(now.getTime() + EMAIL_INVITE_TTL_DAYS * DAY_MS)
          },
          select: { id: true, role: true }
        })
        return {
          status: 'invited' as const,
          inviteId: created.id,
          role: created.role,
          doc: { documentId: currentDoc.documentId, slug: currentDoc.slug, title: currentDoc.title }
        }
      }),

    findPendingEmailInviteForManager: async ({ documentId, inviteId, requesterId, now }) => {
      const preGate = await requireDocumentManager(prisma, documentId, requesterId, now)
      if (preGate.status !== 'ok') return preGate
      const invite = await findActivePendingEmailInvite(
        prisma,
        { documentId: preGate.doc.documentId, inviteId, now },
        { id: true, email: true }
      )
      return invite ? { status: 'ok', invite } : { status: 'invite-not-found' }
    },

    extendPendingEmailInvite: (args) =>
      withPendingEmailInviteLock({ ...args, requireUnexpired: true }, async (tx, doc, id) => {
        const updated = await tx.documentEmailInvite.update({
          where: { id },
          data: { expiresAt: new Date(args.now.getTime() + EMAIL_INVITE_TTL_DAYS * DAY_MS) },
          select: { id: true, email: true, role: true, expiresAt: true, note: true }
        })
        return {
          status: 'ok' as const,
          doc: { documentId: doc.documentId, slug: doc.slug, title: doc.title },
          invite: updated,
          extendedAt: args.now
        }
      }),

    updateEmailInviteRole: (args) =>
      withPendingEmailInviteLock({ ...args, requireUnexpired: true }, async (tx, _doc, id) => {
        const updated = await tx.documentEmailInvite.update({
          where: { id },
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
      }),

    revokeEmailInvite: (args) =>
      withPendingEmailInviteLock({ ...args, requireUnexpired: false }, async (tx, _doc, id) => {
        await tx.documentEmailInvite.update({ where: { id }, data: { revokedAt: args.now } })
        return { status: 'ok' as const, data: { revoked: true as const } }
      })
  }
}
