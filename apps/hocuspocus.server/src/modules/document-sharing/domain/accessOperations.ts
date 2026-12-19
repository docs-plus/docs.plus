import { resolveGeneralAccess } from '../../../lib/documentAccess'
import type { DocumentSharingOperations } from '../types'
import type { SharingContext } from './sharingContext'
import {
  canManageGrants,
  canSeeGrantEmails,
  parseGrantExpiresAt,
  preparePeopleRoster,
  projectDocumentPeople
} from './sharingPolicy'

export const createAccessOperations = (
  ctx: SharingContext
): Pick<
  DocumentSharingOperations,
  | 'readPeople'
  | 'updateGeneralAccess'
  | 'transitionToInviteOnly'
  | 'upsertGrant'
  | 'revokeGrant'
  | 'updateDocumentSettings'
  | 'listChatBans'
  | 'banChatUser'
  | 'unbanChatUser'
> => {
  const { ports, store, directory, logger, appUrl, readNow, loadProfilesMap } = ctx

  return {
    readPeople: async ({ documentId, requesterId, isAnonymous, callerEmail }) => {
      const now = readNow()
      const snap = await store.readPeopleSnapshot({
        documentId,
        requesterId,
        isAnonymous,
        callerEmail,
        now
      })
      if (snap.status !== 'ok') return snap

      const includeManagerData = canManageGrants(snap.effectiveRole)
      const emailLookupIds = [
        ...snap.grants.map((row) => row.userId),
        ...(includeManagerData ? (snap.accessRequests ?? []).map((req) => req.requesterUserId) : [])
      ]
      const [members, emailById, chatBans] = await Promise.all([
        directory.getWorkspaceMembers(snap.doc.documentId),
        canSeeGrantEmails(snap.effectiveRole)
          ? directory.getUserEmails(emailLookupIds)
          : Promise.resolve(new Map<string, string | null>()),
        includeManagerData
          ? directory.listChatBans(snap.doc.documentId)
          : Promise.resolve(undefined)
      ])
      const roster = preparePeopleRoster({
        ownerId: snap.doc.ownerId,
        effectiveRole: snap.effectiveRole,
        editors: snap.editors,
        grants: snap.grants,
        members,
        chatBans,
        accessRequests: snap.accessRequests,
        pendingTransfer: snap.pendingTransfer
      })

      const profileById = await loadProfilesMap(roster.profileIds)

      return {
        status: 'ok',
        data: projectDocumentPeople({
          doc: snap.doc,
          requesterId,
          callerEmail,
          generalAccess: snap.generalAccess,
          effectiveRole: snap.effectiveRole,
          grants: snap.grants,
          inviteLinks: snap.inviteLinks,
          pendingEmailInvites: snap.pendingEmailInvites,
          chatBans,
          accessRequests: snap.accessRequests,
          pendingTransfer: snap.pendingTransfer,
          roster,
          profileById,
          emailById,
          inviteSecret: ports.inviteLinkSecret,
          appUrl,
          now
        })
      }
    },

    updateGeneralAccess: (args) => store.updateGeneralAccess({ ...args, now: readNow() }),

    transitionToInviteOnly: (args) => store.transitionToInviteOnly({ ...args, now: readNow() }),

    upsertGrant: async (args) => {
      const now = readNow()
      const parsedExpiry = parseGrantExpiresAt(args.expiresAt, now)
      if (!parsedExpiry.ok) return { status: 'invalid-expiry' }
      return store.upsertGrant({
        documentId: args.documentId,
        requesterId: args.requesterId,
        targetUserId: args.targetUserId,
        role: args.role,
        expiresAt: parsedExpiry.value,
        now
      })
    },

    revokeGrant: async (args) => {
      const now = readNow()
      let targetUserEmail: string | null | undefined
      if (!args.selfLeave && args.requesterId !== args.targetUserId) {
        try {
          const emails = await directory.getUserEmails([args.targetUserId])
          targetUserEmail = emails.get(args.targetUserId) ?? null
        } catch (err) {
          logger.warn(
            { err, documentId: args.documentId, targetUserId: args.targetUserId },
            'Failed to look up target user email before revoking grant'
          )
        }
      }

      const outcome = await store.revokeGrant({ ...args, targetUserEmail, now })
      if (outcome.status !== 'ok') return outcome

      const cancelledTransfers = outcome.cancelledTransfers ?? []
      if (cancelledTransfers.length > 0) {
        const actor = await ctx.loadActorProfile(args.requesterId).catch(() => undefined)
        await Promise.all(
          cancelledTransfers.map((transfer) =>
            ctx.notifyTransferStatus({
              transferId: transfer.id,
              documentId: transfer.documentId,
              slug: transfer.slug,
              title: transfer.title,
              status: 'cancelled',
              actorId: args.requesterId,
              actor,
              recipientUserId: transfer.toUserId,
              recipientEmail: transfer.toEmail
            })
          )
        )
      }

      return { status: 'ok', data: outcome.data }
    },

    updateDocumentSettings: (args) => store.updateDocumentSettings(args),

    listChatBans: async ({ documentId, requesterId }) => {
      const gate = await store.checkManagerAccess({ documentId, requesterId, now: readNow() })
      if (gate.status !== 'ok') return gate

      const rows = await directory.listChatBans(documentId)
      const profileById = await loadProfilesMap(rows.map((row) => row.userId))
      return {
        status: 'ok',
        data: {
          chatBans: rows.map((row) => ({
            ...row,
            profile: profileById.get(row.userId) ?? null
          }))
        }
      }
    },

    banChatUser: async ({ documentId, requesterId, targetUserId }) => {
      const now = readNow()
      const gate = await store.checkManagerAccess({ documentId, requesterId, now })
      if (gate.status !== 'ok') return gate

      if (resolveGeneralAccess(gate.doc) === 'invite') {
        return { status: 'invite-only-document' }
      }
      if (gate.doc.ownerId === targetUserId) {
        return { status: 'owner-immutable' }
      }
      if (requesterId === targetUserId) {
        return { status: 'self-ban-forbidden' }
      }

      const row = await directory.upsertChatBan({
        documentId,
        userId: targetUserId,
        bannedBy: requesterId
      })
      try {
        await directory.stampChatBanMembersLeft({
          documentId,
          userIds: [targetUserId],
          now
        })
      } catch (err) {
        logger.warn(
          { err, documentId, targetUserId },
          'Chat ban saved, but stamping workspace/channel membership left_at failed'
        )
      }

      return {
        status: 'ok',
        data: {
          documentId,
          userId: row.userId,
          bannedBy: row.bannedBy,
          createdAt: row.createdAt
        }
      }
    },

    unbanChatUser: async ({ documentId, requesterId, targetUserId }) => {
      const gate = await store.checkManagerAccess({ documentId, requesterId, now: readNow() })
      if (gate.status !== 'ok') return gate

      await directory.deleteChatBan({ documentId, userId: targetUserId })
      return {
        status: 'ok',
        data: { documentId, userId: targetUserId, unbanned: true }
      }
    }
  }
}
