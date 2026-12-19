import { randomUUID } from 'node:crypto'

import {
  generalAccessToLegacyFlags,
  hasRoleAtLeast,
  inviteLinkRolesAtOrBelowFloor,
  isAccessNarrowing,
  MAX_DOCUMENT_GRANTS,
  planInviteOnlyGrants,
  resolveDocumentAccess,
  resolveGeneralAccess
} from '../../../../lib/documentAccess'
import type { CancelledOwnershipTransfer } from '../../../../lib/documentAccessTransactions'
import { canManageGrants, decideEmailRedeem, decideLinkRedeem } from '../../domain/sharingPolicy'
import {
  EMAIL_INVITE_TTL_DAYS,
  MAX_PENDING_EMAIL_INVITES,
  type SharingStorePort
} from '../../types'
import {
  DAY_MS,
  type InMemoryEmailInvite,
  type InMemorySharingState,
  mirrorUnavailable
} from './inMemorySharingState'

export function createInMemoryAccessAndInviteStore(
  state: InMemorySharingState
): Pick<
  SharingStorePort,
  | 'readPeopleSnapshot'
  | 'updateGeneralAccess'
  | 'transitionToInviteOnly'
  | 'upsertGrant'
  | 'revokeGrant'
  | 'updateDocumentSettings'
  | 'checkManagerAccess'
  | 'createOrGetInviteLink'
  | 'updateInviteLinkExpiry'
  | 'resetInviteLink'
  | 'readInviteForPreview'
  | 'redeemInvite'
  | 'grantMatchedEmailRecipient'
  | 'createPendingEmailInvite'
  | 'findPendingEmailInviteForManager'
  | 'extendPendingEmailInvite'
  | 'updateEmailInviteRole'
  | 'revokeEmailInvite'
> {
  const {
    options,
    initialNow,
    doc,
    grants,
    links,
    emailInvites,
    accessRequests,
    transfers,
    events,
    publishedEvents,
    forgottenSlugs,
    stampedLeft,
    revokedLinkRoles,
    revokeCalls,
    extendCalls,
    activeGrants,
    isOpenPending,
    requireOwned,
    requireManager,
    requireLinkGate,
    mintLink,
    withPendingInvite,
    upsertGrantInternal,
    findActiveTransfer,
    acceptTransferInternal
  } = state

  return {
    readPeopleSnapshot: async ({ documentId, requesterId, isAnonymous, now }) => {
      if (documentId !== doc.documentId || doc.deletedAt) return { status: 'not-found' }
      const res = resolveDocumentAccess(
        doc,
        { userId: requesterId, isAnonymous },
        grants.get(requesterId) ?? null,
        { now }
      )
      if (res.status === 'not-found' || res.status === 'unavailable') return res
      if (res.status !== 'allow') return { status: 'private-denied', access: res.status }

      const isManager = canManageGrants(res.effectiveRole)
      const activeTransfer = !isAnonymous ? findActiveTransfer(now) : null
      return {
        status: 'ok',
        doc: { ...doc },
        generalAccess: res.generalAccess,
        effectiveRole: res.effectiveRole,
        editors: options.editorRows ?? [],
        grants: activeGrants(now).slice(0, MAX_DOCUMENT_GRANTS),
        ...(isManager
          ? {
              inviteLinks: [...links.values()].filter(
                (l) => l.documentId === doc.documentId && l.revokedAt == null && l.expiresAt > now
              ),
              pendingEmailInvites: [...emailInvites.values()].filter((e) => isOpenPending(e, now)),
              accessRequests: [...accessRequests.values()]
                .filter((r) => r.documentId === doc.documentId && r.status === 'pending')
                .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
                .map((r) => ({
                  id: r.id,
                  requesterUserId: r.requesterUserId,
                  requestedRole: r.requestedRole,
                  message: r.message,
                  createdAt: r.createdAt
                }))
            }
          : {}),
        pendingTransfer: activeTransfer
          ? {
              id: activeTransfer.id,
              documentId: activeTransfer.documentId,
              fromOwnerId: activeTransfer.fromOwnerId,
              toUserId: activeTransfer.toUserId,
              toEmail: activeTransfer.toEmail,
              expiresAt: activeTransfer.expiresAt,
              createdAt: activeTransfer.createdAt
            }
          : null
      }
    },

    updateGeneralAccess: async ({ documentId, requesterId, generalAccess: nextAccess, now }) => {
      const denied = requireOwned(documentId, requesterId)
      if (denied) return denied

      const prev = resolveGeneralAccess(doc)
      const narrowing = isAccessNarrowing(prev, nextAccess)
      const widening = !narrowing && prev !== nextAccess
      if (narrowing) {
        events.push(`mirror:doc:${nextAccess}`)
        if (options.failMirrorWrite) throw mirrorUnavailable()
      }
      if (widening) {
        const belowFloor = inviteLinkRolesAtOrBelowFloor(nextAccess)
        if (belowFloor.length > 0) {
          revokedLinkRoles.push(belowFloor)
          events.push(`store:links.revoke:${belowFloor.join(',')}`)
          for (const l of links.values()) {
            if (l.revokedAt == null && l.role !== 'full' && belowFloor.includes(l.role)) {
              l.revokedAt = now
            }
          }
        }
      }

      const flags = generalAccessToLegacyFlags(nextAccess)
      events.push('store:metadata.update')
      Object.assign(doc, { generalAccess: nextAccess, ...flags })
      if (!narrowing) {
        events.push(`mirror:doc:${nextAccess}`)
        if (options.failMirrorWrite) throw mirrorUnavailable()
      }
      if (narrowing && doc.slug) {
        events.push(`cards:forget:${doc.slug}`)
        forgottenSlugs.push(doc.slug)
      }
      if (prev !== nextAccess) {
        events.push('ws:access-changed')
        publishedEvents.push({
          documentId: doc.documentId,
          action: 'access-changed',
          generalAccess: nextAccess,
          isPrivate: false,
          readOnly: flags.readOnly,
          ownerId: doc.ownerId,
          timestamp: now.toISOString()
        })
      }
      return {
        status: 'ok',
        data: { documentId: doc.documentId, generalAccess: nextAccess, ...flags }
      }
    },

    transitionToInviteOnly: async ({ documentId, requesterId, keep, now }) => {
      const denied = requireOwned(documentId, requesterId)
      if (denied) return denied

      const prev = resolveGeneralAccess(doc)
      const plan = planInviteOnlyGrants({
        existingActiveGrants: activeGrants(now),
        keep,
        ownerId: doc.ownerId,
        prevGeneralAccess: prev,
        now
      })
      if (!plan.ok) return { status: 'grant-limit-exceeded' }

      events.push('mirror:grants.sync')
      if (options.failMirrorSync) throw mirrorUnavailable()
      events.push('mirror:doc:invite')
      if (options.failMirrorWrite) throw mirrorUnavailable()

      for (const entry of plan.upserts) {
        const prevGrant = grants.get(entry.userId)
        grants.set(entry.userId, {
          documentId: doc.documentId,
          userId: entry.userId,
          role: entry.role,
          grantedBy: requesterId,
          inviteLinkId: prevGrant?.inviteLinkId ?? null,
          emailInviteId: prevGrant?.emailInviteId ?? null,
          revokedAt: null,
          expiresAt: entry.expiresAt,
          createdAt: prevGrant?.createdAt ?? now,
          updatedAt: now
        })
      }
      events.push('store:metadata.update')
      Object.assign(doc, { generalAccess: 'invite', isPrivate: true, readOnly: false })

      if (prev !== 'invite' || keep.length > 0) {
        events.push('supabase:stampLeft')
        stampedLeft.push({
          keepUserIds: doc.ownerId ? [doc.ownerId, ...plan.keptUserIds] : plan.keptUserIds
        })
        if (doc.slug) {
          events.push(`cards:forget:${doc.slug}`)
          forgottenSlugs.push(doc.slug)
        }
        events.push('ws:invite-only')
        publishedEvents.push({
          documentId: doc.documentId,
          action: 'invite-only',
          generalAccess: 'invite',
          isPrivate: true,
          readOnly: false,
          ownerId: doc.ownerId,
          keptUserIds: plan.keptUserIds,
          changedUserIds: plan.changedUserIds,
          timestamp: now.toISOString()
        })
      }
      return {
        status: 'ok',
        data: {
          documentId: doc.documentId,
          generalAccess: 'invite',
          isPrivate: true,
          readOnly: false,
          keptUserIds: plan.keptUserIds
        }
      }
    },

    upsertGrant: async ({ documentId, requesterId, targetUserId, role, expiresAt, now }) => {
      const gate = requireManager(documentId, requesterId, now)
      if (gate) return gate
      if (doc.ownerId === targetUserId) return { status: 'owner-immutable' }
      const res = upsertGrantInternal({
        targetUserId,
        role,
        grantedBy: requesterId,
        expiresAt,
        now
      })
      if (res.status !== 'ok') return res
      return {
        status: 'ok',
        data: {
          documentId: doc.documentId,
          userId: res.saved.userId,
          role: res.saved.role,
          effectiveRole: res.effectiveRole,
          grantedBy: res.saved.grantedBy,
          createdAt: res.saved.createdAt.toISOString(),
          expiresAt: res.saved.expiresAt ? res.saved.expiresAt.toISOString() : null
        }
      }
    },

    revokeGrant: async ({
      documentId,
      requesterId,
      targetUserId,
      targetUserEmail,
      selfLeave,
      now
    }) => {
      revokeCalls.push({ documentId, requesterId, targetUserId, selfLeave })
      if (selfLeave) {
        if (documentId !== doc.documentId || doc.deletedAt) return { status: 'not-found' }
      } else {
        const gate = requireManager(documentId, requesterId, now)
        if (gate) return gate
      }
      if (doc.ownerId === targetUserId) return { status: 'owner-immutable' }
      const existing = grants.get(targetUserId)
      if (!existing || existing.revokedAt != null) return { status: 'grant-not-found' }

      events.push(`mirror:grant.delete:${targetUserId}`)
      if (options.failMirrorDelete) throw mirrorUnavailable()
      events.push(`store:grant.revoke:${targetUserId}`)
      existing.revokedAt = now
      existing.updatedAt = now

      const cancelledTransfers: CancelledOwnershipTransfer[] = []
      if (!selfLeave) {
        const normalizedEmail = targetUserEmail?.trim().toLowerCase() || null
        for (const transfer of transfers.values()) {
          if (
            transfer.documentId !== doc.documentId ||
            transfer.acceptedAt !== null ||
            transfer.declinedAt !== null ||
            transfer.cancelledAt !== null
          ) {
            continue
          }
          const matchesRecipient =
            transfer.toUserId === targetUserId ||
            (normalizedEmail !== null && transfer.toEmail.trim().toLowerCase() === normalizedEmail)
          if (!matchesRecipient) continue
          if (transfer.expiresAt.getTime() > now.getTime()) {
            cancelledTransfers.push({
              id: transfer.id,
              documentId: doc.documentId,
              slug: doc.slug,
              title: doc.title,
              fromOwnerId: transfer.fromOwnerId,
              toUserId: transfer.toUserId,
              toEmail: transfer.toEmail
            })
          }
          transfer.cancelledAt = now
        }
      }

      events.push('supabase:stampLeft')
      stampedLeft.push({ userIds: [targetUserId] })

      const access = resolveGeneralAccess(doc)
      const isEvict = access === 'invite' && !selfLeave
      events.push(isEvict ? 'ws:access-removed' : 'ws:access-changed')
      publishedEvents.push(
        isEvict
          ? {
              documentId: doc.documentId,
              action: 'access-removed',
              ownerId: doc.ownerId,
              userIds: [targetUserId],
              timestamp: now.toISOString()
            }
          : {
              documentId: doc.documentId,
              action: 'access-changed',
              ownerId: doc.ownerId,
              userIds: [targetUserId],
              readOnly: access === 'invite' ? true : !hasRoleAtLeast(access, 'edit'),
              timestamp: now.toISOString()
            }
      )
      return {
        status: 'ok',
        data: { documentId: doc.documentId, userId: targetUserId, revoked: true },
        cancelledTransfers
      }
    },

    updateDocumentSettings: async ({
      documentId,
      requesterId,
      agentAccessPolicy,
      disableViewerExport,
      allowVisitorCopy
    }) => {
      const denied = requireOwned(documentId, requesterId)
      if (denied) return denied
      if (agentAccessPolicy !== undefined) doc.agentAccessPolicy = agentAccessPolicy
      if (disableViewerExport !== undefined) doc.disableViewerExport = disableViewerExport
      if (allowVisitorCopy !== undefined) doc.allowVisitorCopy = allowVisitorCopy
      const data = {
        agentAccessPolicy: doc.agentAccessPolicy,
        disableViewerExport: doc.disableViewerExport,
        allowVisitorCopy: doc.allowVisitorCopy
      }
      events.push('ws:settings-changed')
      publishedEvents.push({
        documentId: doc.documentId,
        action: 'settings-changed',
        ownerId: doc.ownerId,
        ...data,
        timestamp: (options.now ?? (() => initialNow))().toISOString()
      })
      return { status: 'ok', data }
    },

    checkManagerAccess: async ({ documentId, requesterId, now }) =>
      requireManager(documentId, requesterId, now) ?? { status: 'ok', doc: { ...doc } },

    createOrGetInviteLink: async ({ documentId, requesterId, role, expiryDays, now }) => {
      const gate = requireLinkGate(documentId, requesterId, role, now)
      if (gate) return gate
      const existing = [...links.values()].find((l) => l.role === role && l.revokedAt == null)
      if (existing && existing.expiresAt > now) {
        if (expiryDays !== undefined)
          existing.expiresAt = new Date(now.getTime() + expiryDays * DAY_MS)
        return { status: 'ok', link: { ...existing, role } }
      }
      if (existing) existing.revokedAt = now
      return { status: 'ok', link: mintLink(role, requesterId, expiryDays, now) }
    },

    updateInviteLinkExpiry: async ({ documentId, requesterId, role, expiryDays, now }) => {
      const gate = requireLinkGate(documentId, requesterId, role, now)
      if (gate) return gate
      const existing = [...links.values()].find(
        (l) => l.role === role && l.revokedAt == null && l.expiresAt > now
      )
      if (!existing) return { status: 'link-not-found' }
      existing.expiresAt = new Date(now.getTime() + expiryDays * DAY_MS)
      return { status: 'ok', link: { ...existing, role } }
    },

    resetInviteLink: async ({ documentId, requesterId, role, expiryDays, now }) => {
      const gate = requireLinkGate(documentId, requesterId, role, now)
      if (gate) return gate
      for (const l of links.values()) if (l.role === role && l.revokedAt == null) l.revokedAt = now
      return { status: 'ok', link: mintLink(role, requesterId, expiryDays, now) }
    },

    readInviteForPreview: async (verified) => {
      const purged = state.getPurged()
      if (verified.kind === 'link') {
        const link = links.get(verified.id)
        return link ? { kind: 'link', ...link, metadata: { ...doc }, purged } : null
      }
      if (verified.kind === 'transfer') {
        const transfer = transfers.get(verified.id)
        return transfer ? { kind: 'transfer', ...transfer, metadata: { ...doc }, purged } : null
      }
      const invite = emailInvites.get(verified.id)
      return invite ? { kind: 'email', ...invite, metadata: { ...doc }, purged } : null
    },

    redeemInvite: async ({ verified, callerId, callerEmail, confirmMismatch, now }) => {
      const existingGrant = grants.get(callerId) ?? null
      const purged = state.getPurged()
      if (verified.kind === 'transfer') {
        const outcome = acceptTransferInternal({
          transferId: verified.id,
          callerId,
          callerEmail,
          now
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
      if (verified.kind === 'link') {
        const link = links.get(verified.id) ?? null
        const decision = decideLinkRedeem({
          link,
          metadata: link ? { ...doc } : null,
          purged,
          callerId,
          existingGrant,
          now
        })
        if (decision.action === 'abort') return decision.outcome
        const upserted = upsertGrantInternal({
          targetUserId: callerId,
          role: decision.role,
          grantedBy: decision.grantedBy,
          inviteLinkId: decision.inviteLinkId,
          now
        })
        if (upserted.status !== 'ok') return upserted
        const stored = links.get(decision.inviteLinkId)
        if (stored) stored.useCount += 1
        return {
          status: 'ok',
          data: {
            status: 'granted',
            documentId: decision.doc.documentId,
            slug: decision.doc.slug,
            role: decision.role
          }
        }
      }

      const invite = emailInvites.get(verified.id) ?? null
      const decision = decideEmailRedeem({
        invite,
        metadata: invite ? { ...doc } : null,
        purged,
        callerId,
        callerEmail,
        confirmMismatch,
        existingGrant,
        now
      })
      if (decision.action === 'abort') return decision.outcome
      if (decision.action === 'accept-already-granted') {
        const stored = emailInvites.get(decision.inviteId)
        if (stored) Object.assign(stored, { acceptedAt: now, acceptedByUserId: callerId })
        return decision.outcome
      }
      const upserted = upsertGrantInternal({
        targetUserId: callerId,
        role: decision.role,
        grantedBy: decision.grantedBy,
        emailInviteId: decision.emailInviteId,
        now
      })
      if (upserted.status !== 'ok') return upserted
      const stored = emailInvites.get(decision.emailInviteId)
      if (stored) Object.assign(stored, { acceptedAt: now, acceptedByUserId: callerId })
      return {
        status: 'ok',
        data: {
          status: 'granted',
          documentId: decision.doc.documentId,
          slug: decision.doc.slug,
          role: decision.role
        }
      }
    },

    grantMatchedEmailRecipient: async ({
      documentId,
      requesterId,
      targetUserId,
      email,
      role,
      now
    }) => {
      const gate = requireManager(documentId, requesterId, now)
      if (gate) return gate
      if (doc.ownerId && targetUserId === doc.ownerId) return { status: 'skipped-self' }
      if (
        upsertGrantInternal({ targetUserId, role, grantedBy: requesterId, now }).status !== 'ok'
      ) {
        return { status: 'cap-reached' }
      }
      for (const e of emailInvites.values()) {
        if (e.email === email && isOpenPending(e, now, false)) e.revokedAt = now
      }
      return {
        status: 'granted',
        doc: { documentId: doc.documentId, title: doc.title, slug: doc.slug }
      }
    },

    createPendingEmailInvite: async ({ documentId, requesterId, email, role, note, now }) => {
      const gate = requireManager(documentId, requesterId, now)
      if (gate) return gate
      const existing = [...emailInvites.values()].find(
        (e) => e.email === email && isOpenPending(e, now, false)
      )
      if (existing && existing.expiresAt > now) {
        return { status: 'already-pending', inviteId: existing.id, role: existing.role }
      }
      if (existing) existing.revokedAt = now
      const openCount = [...emailInvites.values()].filter((e) => isOpenPending(e, now)).length
      if (openCount >= MAX_PENDING_EMAIL_INVITES) return { status: 'cap-reached' }

      const created: InMemoryEmailInvite = {
        id: randomUUID(),
        documentId: doc.documentId,
        email,
        role,
        invitedBy: requesterId,
        note,
        expiresAt: new Date(now.getTime() + EMAIL_INVITE_TTL_DAYS * DAY_MS),
        acceptedAt: null,
        acceptedByUserId: null,
        revokedAt: null,
        createdAt: now
      }
      emailInvites.set(created.id, created)
      return {
        status: 'invited',
        inviteId: created.id,
        role: created.role,
        doc: { documentId: doc.documentId, title: doc.title, slug: doc.slug }
      }
    },

    findPendingEmailInviteForManager: async (args) =>
      withPendingInvite({ ...args, requireUnexpired: true }, (invite) => ({
        status: 'ok' as const,
        invite: { id: invite.id, email: invite.email }
      })),

    extendPendingEmailInvite: async (args) => {
      extendCalls.push({
        documentId: args.documentId,
        inviteId: args.inviteId,
        requesterId: args.requesterId
      })
      return withPendingInvite({ ...args, requireUnexpired: true }, (invite) => {
        invite.expiresAt = new Date(args.now.getTime() + EMAIL_INVITE_TTL_DAYS * DAY_MS)
        return {
          status: 'ok' as const,
          doc: { documentId: doc.documentId, title: doc.title, slug: doc.slug },
          invite: {
            id: invite.id,
            email: invite.email,
            role: invite.role,
            expiresAt: invite.expiresAt,
            note: invite.note
          },
          extendedAt: args.now
        }
      })
    },

    updateEmailInviteRole: async (args) =>
      withPendingInvite({ ...args, requireUnexpired: true }, (invite) => {
        invite.role = args.role
        return {
          status: 'ok' as const,
          data: {
            id: invite.id,
            email: invite.email,
            role: invite.role,
            expiresAt: invite.expiresAt.toISOString()
          }
        }
      }),

    revokeEmailInvite: async (args) =>
      withPendingInvite({ ...args, requireUnexpired: false }, (invite) => {
        invite.revokedAt = args.now
        return { status: 'ok' as const, data: { revoked: true as const } }
      })
  }
}
