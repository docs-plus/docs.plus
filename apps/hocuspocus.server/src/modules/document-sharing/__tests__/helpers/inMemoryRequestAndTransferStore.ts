import { randomUUID } from 'node:crypto'

import { hasRoleAtLeast, resolveDocumentAccess } from '../../../../lib/documentAccess'
import { normalizeSlug } from '../../../../lib/slug'
import {
  ACCESS_REQUEST_COOLDOWN_DAYS,
  OWNERSHIP_TRANSFER_TTL_DAYS,
  type SharingStorePort
} from '../../types'
import {
  DAY_MS,
  type InMemoryAccessRequest,
  type InMemoryOwnershipTransfer,
  type InMemorySharingState
} from './inMemorySharingState'

export function createInMemoryRequestAndTransferStore(
  state: InMemorySharingState
): Pick<
  SharingStorePort,
  | 'createAccessRequestBySlug'
  | 'listPendingAccessRequests'
  | 'approveAccessRequest'
  | 'declineAccessRequest'
  | 'createOwnershipTransfer'
  | 'cancelOwnershipTransfer'
  | 'acceptOwnershipTransferByDoc'
  | 'declineOwnershipTransferByDoc'
  | 'declineOwnershipTransferById'
> {
  const {
    doc,
    grants,
    accessRequests,
    transfers,
    slugAliases,
    activeGrants,
    requireOwned,
    requireManager,
    upsertGrantInternal,
    findActiveTransfer,
    acceptTransferInternal,
    declineTransferInternal
  } = state

  return {
    createAccessRequestBySlug: async ({ slug, requesterId, requestedRole, message, now }) => {
      const normalized = normalizeSlug(slug)
      const matchesSlug = normalized === normalizeSlug(doc.slug) || slugAliases.has(normalized)
      if (!normalized || !matchesSlug || doc.deletedAt || !doc.ownerId) {
        return { status: 'not-found' }
      }

      const currentAccess = resolveDocumentAccess(
        doc,
        { userId: requesterId },
        grants.get(requesterId) ?? null,
        { now }
      )
      if (
        currentAccess.status === 'allow' &&
        hasRoleAtLeast(currentAccess.effectiveRole, requestedRole)
      ) {
        return { status: 'already-has-access' }
      }

      const existingPending = [...accessRequests.values()].find(
        (r) =>
          r.documentId === doc.documentId &&
          r.requesterUserId === requesterId &&
          r.status === 'pending'
      )
      if (existingPending) {
        return {
          status: 'ok',
          created: false,
          request: {
            id: existingPending.id,
            requesterUserId: existingPending.requesterUserId,
            requestedRole: existingPending.requestedRole,
            message: existingPending.message,
            createdAt: existingPending.createdAt
          },
          doc: {
            documentId: doc.documentId,
            slug: doc.slug,
            title: doc.title,
            ownerId: doc.ownerId
          },
          managerIds: []
        }
      }

      const cooldown = [...accessRequests.values()]
        .filter(
          (r) =>
            r.documentId === doc.documentId &&
            r.requesterUserId === requesterId &&
            r.status === 'declined' &&
            r.cooldownUntil !== null &&
            r.cooldownUntil.getTime() > now.getTime()
        )
        .sort((a, b) => (b.cooldownUntil?.getTime() ?? 0) - (a.cooldownUntil?.getTime() ?? 0))[0]
      if (cooldown?.cooldownUntil) {
        return { status: 'cooldown-active', cooldownUntil: cooldown.cooldownUntil }
      }

      const created: InMemoryAccessRequest = {
        id: randomUUID(),
        documentId: doc.documentId,
        requesterUserId: requesterId,
        requestedRole,
        message,
        status: 'pending',
        resolvedBy: null,
        resolvedAt: null,
        cooldownUntil: null,
        createdAt: now
      }
      accessRequests.set(created.id, created)

      const fullManagers = activeGrants(now)
        .filter((g) => g.role === 'full')
        .map((g) => g.userId)
      const managerIds = [...new Set([doc.ownerId, ...fullManagers])]
      return {
        status: 'ok',
        created: true,
        request: {
          id: created.id,
          requesterUserId: created.requesterUserId,
          requestedRole: created.requestedRole,
          message: created.message,
          createdAt: created.createdAt
        },
        doc: {
          documentId: doc.documentId,
          slug: doc.slug,
          title: doc.title,
          ownerId: doc.ownerId
        },
        managerIds
      }
    },

    listPendingAccessRequests: async ({ documentId, requesterId, now }) => {
      const gate = requireManager(documentId, requesterId, now)
      if (gate) return gate
      const requests = [...accessRequests.values()]
        .filter((r) => r.documentId === doc.documentId && r.status === 'pending')
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((r) => ({
          id: r.id,
          requesterUserId: r.requesterUserId,
          requestedRole: r.requestedRole,
          message: r.message,
          createdAt: r.createdAt
        }))
      return { status: 'ok', requests }
    },

    approveAccessRequest: async ({ documentId, requestId, requesterId, role, now }) => {
      const gate = requireManager(documentId, requesterId, now)
      if (gate) return gate
      const reqRow = accessRequests.get(requestId)
      if (!reqRow || reqRow.documentId !== doc.documentId) return { status: 'request-not-found' }
      if (reqRow.status !== 'pending') return { status: 'already-handled' }
      if (doc.ownerId === reqRow.requesterUserId) return { status: 'owner-immutable' }

      const grantedRole = role ?? reqRow.requestedRole
      const upserted = upsertGrantInternal({
        targetUserId: reqRow.requesterUserId,
        role: grantedRole,
        grantedBy: requesterId,
        expiresAt: null,
        now
      })
      if (upserted.status !== 'ok') return upserted

      reqRow.status = 'approved'
      reqRow.resolvedBy = requesterId
      reqRow.resolvedAt = now
      return {
        status: 'ok',
        doc: { documentId: doc.documentId, slug: doc.slug, title: doc.title },
        requestId: reqRow.id,
        requesterUserId: reqRow.requesterUserId,
        role: grantedRole
      }
    },

    declineAccessRequest: async ({ documentId, requestId, requesterId, now }) => {
      const gate = requireManager(documentId, requesterId, now)
      if (gate) return gate
      const reqRow = accessRequests.get(requestId)
      if (!reqRow || reqRow.documentId !== doc.documentId) return { status: 'request-not-found' }
      if (reqRow.status !== 'pending') return { status: 'already-handled' }

      const cooldownUntil = new Date(now.getTime() + ACCESS_REQUEST_COOLDOWN_DAYS * DAY_MS)
      reqRow.status = 'declined'
      reqRow.resolvedBy = requesterId
      reqRow.resolvedAt = now
      reqRow.cooldownUntil = cooldownUntil
      return {
        status: 'ok',
        doc: { documentId: doc.documentId, slug: doc.slug, title: doc.title },
        requestId: reqRow.id,
        requesterUserId: reqRow.requesterUserId,
        cooldownUntil
      }
    },

    createOwnershipTransfer: async ({ documentId, requesterId, toUserId, toEmail, now }) => {
      const denied = requireOwned(documentId, requesterId)
      if (denied) return denied
      if (toUserId && toUserId === requesterId) return { status: 'self-transfer-forbidden' }

      for (const t of transfers.values()) {
        if (
          t.documentId === doc.documentId &&
          t.acceptedAt === null &&
          t.declinedAt === null &&
          t.cancelledAt === null &&
          t.expiresAt.getTime() <= now.getTime()
        ) {
          t.cancelledAt = now
        }
      }
      if (findActiveTransfer(now)) return { status: 'transfer-already-pending' }

      const created: InMemoryOwnershipTransfer = {
        id: randomUUID(),
        documentId: doc.documentId,
        fromOwnerId: requesterId,
        toUserId,
        toEmail: toEmail.trim().toLowerCase(),
        expiresAt: new Date(now.getTime() + OWNERSHIP_TRANSFER_TTL_DAYS * DAY_MS),
        acceptedAt: null,
        declinedAt: null,
        cancelledAt: null,
        createdAt: now
      }
      transfers.set(created.id, created)
      return {
        status: 'ok',
        transfer: {
          id: created.id,
          documentId: created.documentId,
          fromOwnerId: created.fromOwnerId,
          toUserId: created.toUserId,
          toEmail: created.toEmail,
          expiresAt: created.expiresAt,
          createdAt: created.createdAt
        },
        doc: { documentId: doc.documentId, slug: doc.slug, title: doc.title }
      }
    },

    cancelOwnershipTransfer: async ({ documentId, requesterId, now }) => {
      const denied = requireOwned(documentId, requesterId)
      if (denied) return denied
      const active = findActiveTransfer(now)
      if (!active) return { status: 'transfer-not-found' }
      active.cancelledAt = now
      return {
        status: 'ok',
        transfer: {
          id: active.id,
          documentId: active.documentId,
          fromOwnerId: active.fromOwnerId,
          toUserId: active.toUserId,
          toEmail: active.toEmail,
          expiresAt: active.expiresAt,
          createdAt: active.createdAt
        },
        doc: { documentId: doc.documentId, slug: doc.slug, title: doc.title }
      }
    },

    acceptOwnershipTransferByDoc: async ({ documentId, callerId, callerEmail, now }) => {
      if (documentId !== doc.documentId) return { status: 'invalid' }
      const active = findActiveTransfer(now)
      if (!active) return { status: 'invalid' }
      return acceptTransferInternal({ transferId: active.id, callerId, callerEmail, now })
    },

    declineOwnershipTransferByDoc: async ({ documentId, callerId, callerEmail, now }) => {
      if (documentId !== doc.documentId) return { status: 'invalid' }
      const active = findActiveTransfer(now)
      if (!active) return { status: 'invalid' }
      return declineTransferInternal({ transferId: active.id, callerId, callerEmail, now })
    },

    declineOwnershipTransferById: async ({ transferId, callerId, callerEmail, now }) =>
      declineTransferInternal({ transferId, callerId, callerEmail, now })
  }
}
