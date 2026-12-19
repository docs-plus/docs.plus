import { Prisma, type PrismaClient } from '../../../generated/prisma/client'
import {
  type DocumentRole,
  hasRoleAtLeast,
  requireDocumentManager,
  resolveDocumentAccess
} from '../../../lib/documentAccess'
import {
  type AccessTransitionEffects,
  grantDocumentAccess,
  withDocumentAccessLock
} from '../../../lib/documentAccessTransactions'
import { resolveDocumentBySlug } from '../../../lib/slug'
import { toAccessRequestRole } from '../domain/sharingPolicy'
import {
  ACCESS_REQUEST_COOLDOWN_DAYS,
  type ApproveAccessRequestStoreOutcome,
  type DocumentAccessRequestRow,
  type SharingStorePort
} from '../types'
import { DAY_MS, INVITE_DOC_SELECT } from './prismaAccessStore'

const ACCESS_REQUEST_ROW_SELECT = {
  id: true,
  requesterUserId: true,
  requestedRole: true,
  message: true,
  createdAt: true
} as const

const ACCESS_REQUEST_APPROVE_SELECT = {
  id: true,
  documentId: true,
  requesterUserId: true,
  requestedRole: true,
  status: true
} as const

interface AccessRequestSelectRow {
  id: string
  requesterUserId: string
  requestedRole: DocumentRole
  message: string | null
  createdAt: Date
}

const toAccessRequestRow = (row: AccessRequestSelectRow): DocumentAccessRequestRow => ({
  id: row.id,
  requesterUserId: row.requesterUserId,
  requestedRole: toAccessRequestRole(row.requestedRole),
  message: row.message,
  createdAt: row.createdAt
})

const toExistingPendingOutcome = (
  row: AccessRequestSelectRow,
  doc: { documentId: string; slug: string; title: string | null; ownerId: string }
) => ({
  status: 'ok' as const,
  created: false,
  request: toAccessRequestRow(row),
  doc: {
    documentId: doc.documentId,
    slug: doc.slug,
    title: doc.title,
    ownerId: doc.ownerId
  },
  managerIds: [] as string[]
})

export const createPrismaAccessRequestStore = ({
  prisma,
  effects
}: {
  prisma: PrismaClient
  effects: AccessTransitionEffects
}): Pick<
  SharingStorePort,
  | 'createAccessRequestBySlug'
  | 'listPendingAccessRequests'
  | 'approveAccessRequest'
  | 'declineAccessRequest'
> => ({
  createAccessRequestBySlug: async ({ slug, requesterId, requestedRole, message, now }) => {
    const target =
      (
        await resolveDocumentBySlug(prisma, slug, {
          documentId: true,
          deletedAt: true,
          ownerId: true
        })
      )?.row ?? null
    if (!target || target.deletedAt || !target.ownerId) return { status: 'not-found' }

    return withDocumentAccessLock(prisma, target.documentId, async (tx) => {
      const [doc, existingGrant] = await Promise.all([
        tx.documentMetadata.findUnique({
          where: { documentId: target.documentId },
          select: INVITE_DOC_SELECT
        }),
        tx.documentGrant.findUnique({
          where: { documentId_userId: { documentId: target.documentId, userId: requesterId } },
          select: { role: true, revokedAt: true, expiresAt: true }
        })
      ])
      if (!doc || doc.deletedAt || !doc.ownerId) return { status: 'not-found' as const }

      const currentAccess = resolveDocumentAccess(doc, { userId: requesterId }, existingGrant, {
        now
      })
      if (
        currentAccess.status === 'allow' &&
        hasRoleAtLeast(currentAccess.effectiveRole, requestedRole)
      ) {
        return { status: 'already-has-access' as const }
      }

      const existingPending = await tx.documentAccessRequest.findFirst({
        where: { documentId: doc.documentId, requesterUserId: requesterId, status: 'pending' },
        select: ACCESS_REQUEST_ROW_SELECT
      })
      if (existingPending) {
        return toExistingPendingOutcome(existingPending, { ...doc, ownerId: doc.ownerId })
      }

      const activeCooldown = await tx.documentAccessRequest.findFirst({
        where: {
          documentId: doc.documentId,
          requesterUserId: requesterId,
          status: 'declined',
          cooldownUntil: { gt: now }
        },
        orderBy: { cooldownUntil: 'desc' },
        select: { cooldownUntil: true }
      })
      if (activeCooldown?.cooldownUntil) {
        return {
          status: 'cooldown-active' as const,
          cooldownUntil: activeCooldown.cooldownUntil
        }
      }

      let createdRow: AccessRequestSelectRow
      try {
        createdRow = await tx.documentAccessRequest.create({
          data: {
            documentId: doc.documentId,
            requesterUserId: requesterId,
            requestedRole,
            message,
            status: 'pending'
          },
          select: ACCESS_REQUEST_ROW_SELECT
        })
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          const raced = await tx.documentAccessRequest.findFirst({
            where: {
              documentId: doc.documentId,
              requesterUserId: requesterId,
              status: 'pending'
            },
            select: ACCESS_REQUEST_ROW_SELECT
          })
          if (raced) {
            return toExistingPendingOutcome(raced, { ...doc, ownerId: doc.ownerId })
          }
        }
        throw err
      }

      const fullManagers = await tx.documentGrant.findMany({
        where: {
          documentId: doc.documentId,
          role: 'full',
          revokedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
        },
        select: { userId: true }
      })
      const managerIds = [...new Set([doc.ownerId, ...fullManagers.map((m) => m.userId)])]

      return {
        status: 'ok' as const,
        created: true,
        request: toAccessRequestRow(createdRow),
        doc: {
          documentId: doc.documentId,
          slug: doc.slug,
          title: doc.title,
          ownerId: doc.ownerId
        },
        managerIds
      }
    })
  },

  listPendingAccessRequests: async ({ documentId, requesterId, now }) => {
    const gate = await requireDocumentManager(prisma, documentId, requesterId, now)
    if (gate.status !== 'ok') return gate
    const rows = await prisma.documentAccessRequest.findMany({
      where: { documentId, status: 'pending' },
      select: ACCESS_REQUEST_ROW_SELECT,
      orderBy: { createdAt: 'asc' }
    })
    return { status: 'ok', requests: rows.map(toAccessRequestRow) }
  },

  approveAccessRequest: async ({ documentId, requestId, requesterId, role, now }) => {
    const preGate = await requireDocumentManager(prisma, documentId, requesterId, now)
    if (preGate.status !== 'ok') return preGate

    const initial = await prisma.documentAccessRequest.findUnique({
      where: { id: requestId },
      select: ACCESS_REQUEST_APPROVE_SELECT
    })
    if (!initial || initial.documentId !== documentId) return { status: 'request-not-found' }
    if (initial.status !== 'pending') return { status: 'already-handled' }
    if (preGate.doc.ownerId === initial.requesterUserId) return { status: 'owner-immutable' }

    const outcome = await grantDocumentAccess<
      {
        doc: { documentId: string; slug: string; title: string | null }
        role: typeof initial.requestedRole
      },
      Exclude<ApproveAccessRequestStoreOutcome, { status: 'ok' | 'grant-limit-exceeded' }>
    >({
      prisma,
      documentId,
      targetUserId: initial.requesterUserId,
      now,
      effects,
      prepare: async (tx, txNow) => {
        const gate = await requireDocumentManager(tx, documentId, requesterId, txNow)
        if (gate.status !== 'ok') return { proceed: false as const, value: gate }

        const reqRow = await tx.documentAccessRequest.findUnique({
          where: { id: requestId },
          select: ACCESS_REQUEST_APPROVE_SELECT
        })
        if (!reqRow || reqRow.documentId !== documentId) {
          return { proceed: false as const, value: { status: 'request-not-found' as const } }
        }
        if (reqRow.status !== 'pending') {
          return { proceed: false as const, value: { status: 'already-handled' as const } }
        }
        if (gate.doc.ownerId === reqRow.requesterUserId) {
          return { proceed: false as const, value: { status: 'owner-immutable' as const } }
        }

        const grantedRole = role ?? reqRow.requestedRole
        return {
          proceed: true as const,
          doc: gate.doc,
          role: grantedRole,
          grantedBy: requesterId,
          expiresAt: null,
          afterUpsert: async (writeTx) => {
            await writeTx.documentAccessRequest.updateMany({
              where: { id: requestId, documentId, status: 'pending' },
              data: { status: 'approved', resolvedBy: requesterId, resolvedAt: txNow }
            })
            return {
              doc: {
                documentId: gate.doc.documentId,
                slug: gate.doc.slug,
                title: gate.doc.title
              },
              role: grantedRole
            }
          }
        }
      }
    })

    if (outcome.status === 'aborted') return outcome.value
    if (outcome.status === 'grant-limit-exceeded') return outcome
    return {
      status: 'ok',
      doc: outcome.result.doc,
      requestId,
      requesterUserId: initial.requesterUserId,
      role: outcome.result.role
    }
  },

  declineAccessRequest: async ({ documentId, requestId, requesterId, now }) =>
    withDocumentAccessLock(prisma, documentId, async (tx) => {
      const gate = await requireDocumentManager(tx, documentId, requesterId, now)
      if (gate.status !== 'ok') return gate

      const reqRow = await tx.documentAccessRequest.findUnique({
        where: { id: requestId },
        select: { id: true, documentId: true, requesterUserId: true, status: true }
      })
      if (!reqRow || reqRow.documentId !== documentId) {
        return { status: 'request-not-found' as const }
      }
      if (reqRow.status !== 'pending') return { status: 'already-handled' as const }

      const cooldownUntil = new Date(now.getTime() + ACCESS_REQUEST_COOLDOWN_DAYS * DAY_MS)
      await tx.documentAccessRequest.update({
        where: { id: requestId },
        data: {
          status: 'declined',
          resolvedBy: requesterId,
          resolvedAt: now,
          cooldownUntil
        }
      })

      return {
        status: 'ok' as const,
        doc: {
          documentId: gate.doc.documentId,
          slug: gate.doc.slug,
          title: gate.doc.title
        },
        requestId,
        requesterUserId: reqRow.requesterUserId,
        cooldownUntil
      }
    })
})
