import type { Prisma, PrismaClient } from '../../../generated/prisma/client'
import {
  type GeneralAccess,
  isDocumentOwner,
  isOpenDocument,
  MAX_DOCUMENT_GRANTS,
  requireDocumentManager,
  resolveCallerDocumentAccess,
  resolveGeneralAccess
} from '../../../lib/documentAccess'
import {
  type AccessTransitionEffects,
  grantDocumentAccess,
  revokeDocumentAccessGrant,
  transitionDocumentAccess,
  withDocumentAccessLock
} from '../../../lib/documentAccessTransactions'
import { canManageGrants } from '../domain/sharingPolicy'
import type {
  InitDeps,
  InviteRedeemResult,
  OwnerGateError,
  RedeemAbortOutcome,
  RedeemInviteStoreOutcome,
  RevokeGrantOutcome,
  SharingStorePort,
  UpsertGrantOutcome
} from '../types'

export const DAY_MS = 86_400_000

export const INVITE_DOC_SELECT = {
  documentId: true,
  slug: true,
  title: true,
  ownerId: true,
  generalAccess: true,
  isPrivate: true,
  readOnly: true,
  deletedAt: true
} as const

export const LINK_VIEW_SELECT = { id: true, role: true, expiresAt: true, useCount: true } as const

export const sharingTransitionEffects = (deps: InitDeps): AccessTransitionEffects => ({
  mirror: deps.mirror,
  stampMembersLeft: deps.stampMembersLeft,
  publishAccessEvent: deps.publishAccessEvent,
  forgetPadCards: deps.forgetPadCards,
  logger: deps.logger
})

export const isDocumentPurged = async (
  db: Pick<PrismaClient, 'documentPurgeTombstone'>,
  documentId: string
): Promise<boolean> =>
  (await db.documentPurgeTombstone.findUnique({
    where: { documentId },
    select: { documentId: true }
  })) !== null

const loadOwnedTransitionTarget = async (
  tx: Prisma.TransactionClient,
  documentId: string,
  requesterId: string
): Promise<
  | { proceed: false; value: OwnerGateError }
  | {
      proceed: true
      doc: {
        slug: string
        ownerId: string | null
        generalAccess: GeneralAccess
        isPrivate: boolean
        readOnly: boolean
      }
    }
> => {
  const doc = await tx.documentMetadata.findUnique({
    where: { documentId },
    select: {
      slug: true,
      ownerId: true,
      generalAccess: true,
      isPrivate: true,
      readOnly: true,
      deletedAt: true
    }
  })
  if (!doc || doc.deletedAt) return { proceed: false, value: { status: 'not-found' } }
  if (isOpenDocument(doc)) return { proceed: false, value: { status: 'open-document' } }
  if (!isDocumentOwner(doc, requesterId)) return { proceed: false, value: { status: 'forbidden' } }
  return { proceed: true, doc }
}

/** Shared ADR-0004 grant-transaction wrapper for both link and email invite redemptions. */
export const runRedeemTx = async (args: {
  prisma: PrismaClient
  documentId: string
  callerId: string
  now: Date
  effects: AccessTransitionEffects
  prepare: Parameters<
    typeof grantDocumentAccess<InviteRedeemResult, RedeemAbortOutcome>
  >[0]['prepare']
}): Promise<RedeemInviteStoreOutcome> => {
  const outcome = await grantDocumentAccess<InviteRedeemResult, RedeemAbortOutcome>({
    prisma: args.prisma,
    documentId: args.documentId,
    targetUserId: args.callerId,
    now: args.now,
    effects: args.effects,
    prepare: args.prepare
  })
  if (outcome.status === 'aborted') return outcome.value
  return outcome.status === 'grant-limit-exceeded'
    ? outcome
    : { status: 'ok', data: outcome.result }
}

export const createPrismaAccessStore = ({
  prisma,
  effects
}: {
  prisma: PrismaClient
  effects: AccessTransitionEffects
}): Pick<
  SharingStorePort,
  | 'readPeopleSnapshot'
  | 'updateGeneralAccess'
  | 'transitionToInviteOnly'
  | 'upsertGrant'
  | 'revokeGrant'
  | 'updateDocumentSettings'
  | 'checkManagerAccess'
> => ({
  readPeopleSnapshot: async ({ documentId, requesterId, isAnonymous, now }) => {
    const doc = await prisma.documentMetadata.findUnique({
      where: { documentId },
      select: {
        documentId: true,
        ownerId: true,
        generalAccess: true,
        agentAccessPolicy: true,
        isPrivate: true,
        readOnly: true,
        deletedAt: true
      }
    })
    if (!doc || doc.deletedAt) return { status: 'not-found' }

    const resolution = await resolveCallerDocumentAccess(
      prisma,
      doc.documentId,
      doc,
      { userId: requesterId, isAnonymous },
      { want: 'full-resolution', now }
    )
    if (resolution.status === 'not-found') return { status: 'not-found' }
    if (resolution.status === 'unavailable') return { status: 'unavailable' }
    if (resolution.status === 'sign-in-required' || resolution.status === 'denied') {
      return { status: 'private-denied', access: resolution.status }
    }

    const includeManagerInvites = canManageGrants(resolution.effectiveRole)
    const [editors, grants, inviteLinks, pendingEmailInvites] = await Promise.all([
      prisma.documentEditor.findMany({
        where: { documentId: doc.documentId },
        select: { userId: true, lastEditAt: true },
        orderBy: [{ lastEditAt: 'desc' }, { userId: 'asc' }]
      }),
      prisma.documentGrant.findMany({
        where: {
          documentId: doc.documentId,
          revokedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
        },
        select: { userId: true, role: true, grantedBy: true, createdAt: true, expiresAt: true },
        orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
        take: MAX_DOCUMENT_GRANTS
      }),
      includeManagerInvites
        ? prisma.documentInviteLink.findMany({
            where: { documentId: doc.documentId, revokedAt: null, expiresAt: { gt: now } },
            select: LINK_VIEW_SELECT,
            orderBy: { createdAt: 'asc' }
          })
        : Promise.resolve(undefined),
      includeManagerInvites
        ? prisma.documentEmailInvite.findMany({
            where: {
              documentId: doc.documentId,
              acceptedAt: null,
              revokedAt: null,
              expiresAt: { gt: now }
            },
            select: {
              id: true,
              email: true,
              role: true,
              note: true,
              expiresAt: true,
              createdAt: true
            },
            orderBy: { createdAt: 'asc' }
          })
        : Promise.resolve(undefined)
    ])

    return {
      status: 'ok',
      doc: { ...doc, agentAccessPolicy: doc.agentAccessPolicy ?? 'owner_only' },
      generalAccess: resolution.generalAccess,
      effectiveRole: resolution.effectiveRole,
      editors,
      grants,
      ...(includeManagerInvites ? { inviteLinks, pendingEmailInvites } : {})
    }
  },

  updateGeneralAccess: async ({ documentId, requesterId, generalAccess, now }) => {
    const outcome = await transitionDocumentAccess({
      prisma,
      documentId,
      now,
      effects,
      prepare: async (tx) => {
        const target = await loadOwnedTransitionTarget(tx, documentId, requesterId)
        if (!target.proceed) return target
        return {
          proceed: true as const,
          existed: true,
          slug: target.doc.slug,
          ownerId: target.doc.ownerId,
          prevGeneralAccess: resolveGeneralAccess(target.doc),
          nextGeneralAccess: generalAccess,
          repairMirror: true
        }
      }
    })
    if (outcome.status === 'aborted') return outcome.value
    return {
      status: 'ok',
      data: {
        documentId,
        generalAccess: outcome.generalAccess,
        isPrivate: outcome.isPrivate,
        readOnly: outcome.readOnly
      }
    }
  },

  transitionToInviteOnly: async ({ documentId, requesterId, keep, now }) => {
    const outcome = await transitionDocumentAccess({
      prisma,
      documentId,
      now,
      effects,
      prepare: async (tx) => {
        const target = await loadOwnedTransitionTarget(tx, documentId, requesterId)
        if (!target.proceed) return target
        return {
          proceed: true as const,
          existed: true,
          slug: target.doc.slug,
          ownerId: target.doc.ownerId,
          prevGeneralAccess: resolveGeneralAccess(target.doc),
          nextGeneralAccess: 'invite' as const,
          keep,
          grantedBy: requesterId,
          repairMirror: true
        }
      }
    })
    if (outcome.status === 'aborted') return outcome.value
    if (outcome.status === 'grant-limit-exceeded') return { status: 'grant-limit-exceeded' }
    return {
      status: 'ok',
      data: {
        documentId,
        generalAccess: 'invite',
        isPrivate: true,
        readOnly: false,
        keptUserIds: outcome.keptUserIds
      }
    }
  },

  upsertGrant: async ({ documentId, requesterId, targetUserId, role, now }) => {
    const outcome = await grantDocumentAccess<
      void,
      Exclude<UpsertGrantOutcome, { status: 'ok' | 'grant-limit-exceeded' }>
    >({
      prisma,
      documentId,
      targetUserId,
      now,
      effects,
      prepare: async (tx, txNow) => {
        const gate = await requireDocumentManager(tx, documentId, requesterId, txNow)
        if (gate.status !== 'ok') return { proceed: false as const, value: gate }
        if (gate.doc.ownerId === targetUserId) {
          return { proceed: false as const, value: { status: 'owner-immutable' as const } }
        }
        return { proceed: true as const, doc: gate.doc, role, grantedBy: requesterId }
      }
    })
    if (outcome.status === 'aborted') return outcome.value
    if (outcome.status === 'grant-limit-exceeded') return outcome
    return {
      status: 'ok',
      data: {
        documentId,
        userId: outcome.saved.userId,
        role: outcome.saved.role,
        effectiveRole: outcome.effectiveRole,
        grantedBy: outcome.saved.grantedBy,
        createdAt: outcome.saved.createdAt.toISOString()
      }
    }
  },

  revokeGrant: async ({ documentId, requesterId, targetUserId, selfLeave, now }) => {
    const outcome = await revokeDocumentAccessGrant<
      Exclude<RevokeGrantOutcome, { status: 'ok' | 'grant-not-found' }>
    >({
      prisma,
      documentId,
      targetUserId,
      now,
      effects,
      prepare: async (tx, txNow) => {
        let doc: {
          ownerId: string | null
          generalAccess: GeneralAccess
          isPrivate: boolean
          readOnly: boolean
          deletedAt: Date | null
        }
        if (selfLeave) {
          const found = await tx.documentMetadata.findUnique({
            where: { documentId },
            select: {
              ownerId: true,
              generalAccess: true,
              isPrivate: true,
              readOnly: true,
              deletedAt: true
            }
          })
          if (!found || found.deletedAt) {
            return { proceed: false as const, value: { status: 'not-found' as const } }
          }
          doc = found
        } else {
          const gate = await requireDocumentManager(tx, documentId, requesterId, txNow)
          if (gate.status !== 'ok') return { proceed: false as const, value: gate }
          doc = gate.doc
        }
        if (doc.ownerId === targetUserId) {
          return { proceed: false as const, value: { status: 'owner-immutable' as const } }
        }
        return { proceed: true as const, doc, selfLeave }
      }
    })
    if (outcome.status === 'aborted') return outcome.value
    if (outcome.status === 'grant-not-found') return outcome
    return { status: 'ok', data: { documentId, userId: targetUserId, revoked: true } }
  },

  updateDocumentSettings: ({ documentId, requesterId, agentAccessPolicy }) =>
    withDocumentAccessLock(prisma, documentId, async (tx) => {
      const target = await loadOwnedTransitionTarget(tx, documentId, requesterId)
      if (!target.proceed) return target.value
      const updated = await tx.documentMetadata.update({
        where: { documentId },
        data: { agentAccessPolicy },
        select: { agentAccessPolicy: true }
      })
      return { status: 'ok' as const, data: { agentAccessPolicy: updated.agentAccessPolicy } }
    }),

  checkManagerAccess: async ({ documentId, requesterId, now }) => {
    const gate = await requireDocumentManager(prisma, documentId, requesterId, now)
    return gate.status === 'ok' ? { status: 'ok', doc: gate.doc } : gate
  }
})
