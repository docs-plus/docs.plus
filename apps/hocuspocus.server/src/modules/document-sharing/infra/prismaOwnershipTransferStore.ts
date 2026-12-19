import { Prisma, type PrismaClient } from '../../../generated/prisma/client'
import { publishDocumentAccessEvent } from '../../../lib/accessRealtime'
import {
  evaluateOwnershipTransferAction,
  isDocumentOwner,
  isOpenDocument,
  resolveGeneralAccess,
  toTransferMutationFailure
} from '../../../lib/documentAccess'
import { resolveMirrorDeps } from '../../../lib/documentAccessMirror'
import {
  type AccessTransitionEffects,
  lockDocumentGrant,
  withDocumentAccessLock
} from '../../../lib/documentAccessTransactions'
import {
  type AcceptOwnershipTransferStoreOutcome,
  type InvitePreviewRecord,
  OWNERSHIP_TRANSFER_TTL_DAYS,
  type RedeemInviteStoreOutcome,
  type SharingStorePort
} from '../types'
import { DAY_MS, INVITE_DOC_SELECT, isDocumentPurged } from './prismaAccessStore'

const OPEN_TRANSFER_WHERE = {
  acceptedAt: null,
  declinedAt: null,
  cancelledAt: null
} as const

const TRANSFER_LIFECYCLE_SELECT = {
  id: true,
  documentId: true,
  fromOwnerId: true,
  toUserId: true,
  toEmail: true,
  expiresAt: true,
  acceptedAt: true,
  declinedAt: true,
  cancelledAt: true
} as const

const TRANSFER_SUMMARY_SELECT = {
  id: true,
  documentId: true,
  fromOwnerId: true,
  toUserId: true,
  toEmail: true,
  expiresAt: true,
  createdAt: true
} as const

/**
 * Atomically completes an accept-required ownership transfer.
 * Lock order: `doc-access` first, then `doc-grant` for `[oldOwnerId, newOwnerId]` in sorted order.
 * Fail-closed mirror order: additive `upsertGrant(oldOwner, 'full')` FIRST so an abort never locks
 * the real owner out of Supabase RLS, then `writeDocumentAccess(newOwner)`, then `deleteGrant(newOwner)`.
 */
export async function acceptDocumentOwnershipTransfer(args: {
  prisma: PrismaClient
  documentId: string
  transferId: string
  callerId: string
  callerEmail?: string | null
  now?: Date
  effects?: AccessTransitionEffects
}): Promise<AcceptOwnershipTransferStoreOutcome> {
  const mirror = resolveMirrorDeps(args.effects?.mirror)
  const publish = args.effects?.publishAccessEvent ?? publishDocumentAccessEvent
  const now = args.now ?? new Date()
  const normalizedCallerEmail = args.callerEmail?.trim().toLowerCase() ?? ''

  const txResult = await withDocumentAccessLock(args.prisma, args.documentId, async (tx) => {
    const [transfer, doc, tombstone] = await Promise.all([
      tx.documentOwnershipTransfer.findUnique({
        where: { id: args.transferId },
        select: TRANSFER_LIFECYCLE_SELECT
      }),
      tx.documentMetadata.findUnique({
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
      }),
      tx.documentPurgeTombstone.findUnique({
        where: { documentId: args.documentId },
        select: { documentId: true }
      })
    ])

    const verdict = evaluateOwnershipTransferAction({
      transfer,
      documentId: args.documentId,
      doc,
      docPurged: tombstone !== null,
      callerId: args.callerId,
      callerEmail: args.callerEmail,
      mode: 'accept',
      now
    })
    if (!verdict.ok) return toTransferMutationFailure(verdict.reason)
    const { transfer: validTransfer, doc: validDoc } = verdict

    const oldOwnerId = validTransfer.fromOwnerId
    const newOwnerId = args.callerId
    const grantLockOrder = [oldOwnerId, newOwnerId].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    for (const userId of grantLockOrder) {
      await lockDocumentGrant(tx, args.documentId, userId)
    }

    const generalAccess = resolveGeneralAccess(validDoc)
    // Fail-closed mirror ordering: additive grant for former owner BEFORE ownership swap so
    // a 503 rollback can never leave the current owner locked out of Supabase RLS.
    await mirror.upsertGrant({
      documentId: args.documentId,
      userId: oldOwnerId,
      role: 'full',
      expiresAt: null
    })
    await mirror.writeDocumentAccess({
      documentId: args.documentId,
      generalAccess,
      isPrivate: generalAccess === 'invite',
      ownerId: newOwnerId,
      isDeleted: false
    })
    await mirror.deleteGrant({
      documentId: args.documentId,
      userId: newOwnerId
    })

    await tx.documentMetadata.update({
      where: { documentId: args.documentId },
      data: {
        ownerId: newOwnerId,
        email: normalizedCallerEmail,
        lastOpenedAt: null
      }
    })
    await Promise.all([
      tx.documentFavorite.deleteMany({
        where: { documentId: args.documentId, userId: oldOwnerId }
      }),
      tx.documentGrant.deleteMany({
        where: { documentId: args.documentId, userId: newOwnerId }
      }),
      tx.documentGrant.upsert({
        where: { documentId_userId: { documentId: args.documentId, userId: oldOwnerId } },
        create: {
          documentId: args.documentId,
          userId: oldOwnerId,
          role: 'full',
          grantedBy: newOwnerId,
          revokedAt: null,
          expiresAt: null
        },
        update: {
          role: 'full',
          grantedBy: newOwnerId,
          revokedAt: null,
          expiresAt: null
        }
      }),
      tx.documentOwnershipTransfer.update({
        where: { id: validTransfer.id },
        data: { acceptedAt: now, toUserId: newOwnerId }
      })
    ])

    return {
      status: 'ok' as const,
      data: {
        transferId: validTransfer.id,
        documentId: args.documentId,
        slug: validDoc.slug,
        title: validDoc.title,
        fromOwnerId: oldOwnerId,
        newOwnerId
      }
    }
  })

  if (txResult.status !== 'ok') return txResult

  void publish({
    documentId: args.documentId,
    action: 'ownership-transferred',
    ownerId: txResult.data.newOwnerId,
    userIds: [txResult.data.fromOwnerId, txResult.data.newOwnerId],
    timestamp: now.toISOString()
  })

  return txResult
}

export const createPrismaOwnershipTransferStore = ({
  prisma,
  effects
}: {
  prisma: PrismaClient
  effects: AccessTransitionEffects
}): Pick<
  SharingStorePort,
  | 'createOwnershipTransfer'
  | 'cancelOwnershipTransfer'
  | 'acceptOwnershipTransferByDoc'
  | 'declineOwnershipTransferByDoc'
  | 'declineOwnershipTransferById'
> & {
  readTransferForPreview: (id: string) => Promise<InvitePreviewRecord | null>
  redeemTransferById: (args: {
    id: string
    callerId: string
    callerEmail?: string | null
    now: Date
  }) => Promise<RedeemInviteStoreOutcome>
} => {
  const declineTransferLocked = (args: {
    documentId: string
    transferId: string
    callerId: string
    callerEmail?: string | null
    now: Date
  }) =>
    withDocumentAccessLock(prisma, args.documentId, async (tx) => {
      const [transfer, doc, tombstone] = await Promise.all([
        tx.documentOwnershipTransfer.findUnique({
          where: { id: args.transferId },
          select: TRANSFER_LIFECYCLE_SELECT
        }),
        tx.documentMetadata.findUnique({
          where: { documentId: args.documentId },
          select: { documentId: true, slug: true, title: true, ownerId: true, deletedAt: true }
        }),
        tx.documentPurgeTombstone.findUnique({
          where: { documentId: args.documentId },
          select: { documentId: true }
        })
      ])

      const verdict = evaluateOwnershipTransferAction({
        transfer,
        documentId: args.documentId,
        doc,
        docPurged: tombstone !== null,
        callerId: args.callerId,
        callerEmail: args.callerEmail,
        mode: 'decline',
        now: args.now
      })
      if (!verdict.ok) return toTransferMutationFailure(verdict.reason)
      const { transfer: validTransfer, doc: validDoc } = verdict

      await tx.documentOwnershipTransfer.update({
        where: { id: validTransfer.id },
        data: { declinedAt: args.now }
      })
      return {
        status: 'ok' as const,
        transferId: validTransfer.id,
        documentId: validDoc.documentId,
        slug: validDoc.slug,
        title: validDoc.title,
        fromOwnerId: validTransfer.fromOwnerId
      }
    })

  const findActiveTransferId = (documentId: string, now: Date) =>
    prisma.documentOwnershipTransfer.findFirst({
      where: {
        documentId,
        ...OPEN_TRANSFER_WHERE,
        expiresAt: { gt: now }
      },
      select: { id: true }
    })

  return {
    createOwnershipTransfer: async ({ documentId, requesterId, toUserId, toEmail, now }) => {
      try {
        return await withDocumentAccessLock(prisma, documentId, async (tx) => {
          const doc = await tx.documentMetadata.findUnique({
            where: { documentId },
            select: INVITE_DOC_SELECT
          })
          if (!doc || doc.deletedAt) return { status: 'not-found' as const }
          if (isOpenDocument(doc)) return { status: 'open-document' as const }
          if (!isDocumentOwner(doc, requesterId)) return { status: 'forbidden' as const }
          if (toUserId && toUserId === requesterId) {
            return { status: 'self-transfer-forbidden' as const }
          }

          // Close expired-but-unclosed transfers first so the partial unique index frees up cleanly.
          await tx.documentOwnershipTransfer.updateMany({
            where: {
              documentId,
              ...OPEN_TRANSFER_WHERE,
              expiresAt: { lte: now }
            },
            data: { cancelledAt: now }
          })

          const existing = await tx.documentOwnershipTransfer.findFirst({
            where: {
              documentId,
              ...OPEN_TRANSFER_WHERE,
              expiresAt: { gt: now }
            },
            select: { id: true }
          })
          if (existing) return { status: 'transfer-already-pending' as const }

          const expiresAt = new Date(now.getTime() + OWNERSHIP_TRANSFER_TTL_DAYS * DAY_MS)
          const created = await tx.documentOwnershipTransfer.create({
            data: {
              documentId,
              fromOwnerId: requesterId,
              toUserId,
              toEmail: toEmail.trim().toLowerCase(),
              expiresAt
            },
            select: TRANSFER_SUMMARY_SELECT
          })
          return {
            status: 'ok' as const,
            transfer: created,
            doc: { documentId: doc.documentId, slug: doc.slug, title: doc.title }
          }
        })
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          return { status: 'transfer-already-pending' }
        }
        throw err
      }
    },

    cancelOwnershipTransfer: async ({ documentId, requesterId, now }) =>
      withDocumentAccessLock(prisma, documentId, async (tx) => {
        const doc = await tx.documentMetadata.findUnique({
          where: { documentId },
          select: INVITE_DOC_SELECT
        })
        if (!doc || doc.deletedAt) return { status: 'not-found' as const }
        if (isOpenDocument(doc)) return { status: 'open-document' as const }
        if (!isDocumentOwner(doc, requesterId)) return { status: 'forbidden' as const }

        const active = await tx.documentOwnershipTransfer.findFirst({
          where: {
            documentId,
            ...OPEN_TRANSFER_WHERE,
            expiresAt: { gt: now }
          },
          select: TRANSFER_SUMMARY_SELECT
        })
        if (!active) return { status: 'transfer-not-found' as const }

        await tx.documentOwnershipTransfer.update({
          where: { id: active.id },
          data: { cancelledAt: now }
        })
        return {
          status: 'ok' as const,
          transfer: active,
          doc: { documentId: doc.documentId, slug: doc.slug, title: doc.title }
        }
      }),

    acceptOwnershipTransferByDoc: async ({ documentId, callerId, callerEmail, now }) => {
      const active = await findActiveTransferId(documentId, now)
      if (!active) return { status: 'invalid' }
      return acceptDocumentOwnershipTransfer({
        prisma,
        documentId,
        transferId: active.id,
        callerId,
        callerEmail,
        now,
        effects
      })
    },

    declineOwnershipTransferByDoc: async ({ documentId, callerId, callerEmail, now }) => {
      const active = await findActiveTransferId(documentId, now)
      if (!active) return { status: 'invalid' }
      return declineTransferLocked({
        documentId,
        transferId: active.id,
        callerId,
        callerEmail,
        now
      })
    },

    declineOwnershipTransferById: async ({ transferId, callerId, callerEmail, now }) => {
      const row = await prisma.documentOwnershipTransfer.findUnique({
        where: { id: transferId },
        select: { documentId: true }
      })
      if (!row) return { status: 'invalid' }
      return declineTransferLocked({
        documentId: row.documentId,
        transferId,
        callerId,
        callerEmail,
        now
      })
    },

    readTransferForPreview: async (id) => {
      const transfer = await prisma.documentOwnershipTransfer.findUnique({
        where: { id },
        select: {
          ...TRANSFER_LIFECYCLE_SELECT,
          metadata: { select: INVITE_DOC_SELECT }
        }
      })
      if (!transfer) return null
      const purged = await isDocumentPurged(prisma, transfer.documentId)
      return {
        kind: 'transfer',
        id: transfer.id,
        documentId: transfer.documentId,
        fromOwnerId: transfer.fromOwnerId,
        toUserId: transfer.toUserId,
        toEmail: transfer.toEmail,
        expiresAt: transfer.expiresAt,
        acceptedAt: transfer.acceptedAt,
        declinedAt: transfer.declinedAt,
        cancelledAt: transfer.cancelledAt,
        metadata: transfer.metadata,
        purged
      }
    },

    redeemTransferById: async ({ id, callerId, callerEmail, now }) => {
      const row = await prisma.documentOwnershipTransfer.findUnique({
        where: { id },
        select: { documentId: true }
      })
      if (!row) return { status: 'invalid' }
      const outcome = await acceptDocumentOwnershipTransfer({
        prisma,
        documentId: row.documentId,
        transferId: id,
        callerId,
        callerEmail,
        now,
        effects
      })
      if (outcome.status !== 'ok') return outcome
      return {
        status: 'ok',
        data: {
          status: 'granted',
          documentId: outcome.data.documentId,
          slug: outcome.data.slug,
          role: 'owner'
        },
        acceptedTransfer: {
          transferId: outcome.data.transferId,
          documentId: outcome.data.documentId,
          slug: outcome.data.slug,
          title: outcome.data.title,
          fromOwnerId: outcome.data.fromOwnerId
        }
      }
    }
  }
}
