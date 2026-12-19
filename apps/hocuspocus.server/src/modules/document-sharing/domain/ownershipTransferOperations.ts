import { isDocumentOwner } from '../../../lib/documentAccess'
import { padLink } from '../../../lib/padLink'
import {
  type DocumentSharingOperations,
  type MatchedEmailUser,
  OWNERSHIP_TRANSFER_TTL_DAYS
} from '../types'
import type { SharingContext } from './sharingContext'

type ResolvedTransferTarget =
  | { status: 'ok'; toUserId: string | null; toEmail: string }
  | { status: 'self-transfer-forbidden' }
  | { status: 'invalid-target' }
  | { status: 'suppressed' }

export const createOwnershipTransferOperations = (
  ctx: SharingContext
): Pick<
  DocumentSharingOperations,
  | 'createOwnershipTransfer'
  | 'cancelOwnershipTransfer'
  | 'acceptOwnershipTransfer'
  | 'declineOwnershipTransfer'
> => {
  const {
    store,
    directory,
    appUrl,
    readNow,
    withInviteSecret,
    checkRateLimit,
    loadActorProfile,
    insertNotificationSafe,
    enqueueEmailSafe,
    notifyTransferStatus
  } = ctx

  /** Resolves either `targetUserId` or `email` into a verified recipient, applying bounce suppression uniformly. */
  const resolveTransferTarget = async (args: {
    requesterId: string
    requesterEmail?: string | null
    targetUserId?: string
    email?: string
    now: Date
  }): Promise<ResolvedTransferTarget> => {
    let toUserId: string | null = null
    let toEmail: string | null = null
    let matchedUsers = new Map<string, MatchedEmailUser>()

    if (args.targetUserId) {
      if (args.targetUserId === args.requesterId) return { status: 'self-transfer-forbidden' }
      const emailsById = await directory.getUserEmails([args.targetUserId])
      const foundEmail = emailsById.get(args.targetUserId)?.trim().toLowerCase() ?? null
      if (!foundEmail) return { status: 'invalid-target' }
      toUserId = args.targetUserId
      toEmail = foundEmail
    } else if (args.email) {
      const normalized = args.email.trim().toLowerCase()
      const normalizedRequesterEmail = args.requesterEmail?.trim().toLowerCase() ?? ''
      if (normalizedRequesterEmail && normalized === normalizedRequesterEmail) {
        return { status: 'self-transfer-forbidden' }
      }
      matchedUsers = await directory.lookupUsersByEmail([normalized])
      const matched = matchedUsers.get(normalized)
      if (matched) {
        if (matched.id === args.requesterId) return { status: 'self-transfer-forbidden' }
        toUserId = matched.id
        toEmail = matched.email.trim().toLowerCase()
      } else {
        const validMap = await directory.validateEmails([normalized])
        if (validMap.get(normalized) !== true) return { status: 'invalid-target' }
        toEmail = normalized
      }
    }

    if (!toEmail) return { status: 'invalid-target' }

    const suppressed = await directory.getSuppressedEmails([toEmail], matchedUsers, args.now)
    if (suppressed.has(toEmail)) return { status: 'suppressed' }

    return { status: 'ok', toUserId, toEmail }
  }

  return {
    createOwnershipTransfer: ({ documentId, requesterId, requesterEmail, targetUserId, email }) =>
      withInviteSecret(async () => {
        const now = readNow()

        // Verify live owned document BEFORE rate-limit charging and BEFORE any directory/MX/suppression lookup
        // so non-owners cannot oracle suppression or trigger outbound MX lookups on arbitrary documents.
        const preGate = await store.checkManagerAccess({ documentId, requesterId, now })
        if (preGate.status !== 'ok') return preGate
        if (!isDocumentOwner(preGate.doc, requesterId)) return { status: 'forbidden' }

        const limited = await checkRateLimit('ownershipTransfer', requesterId)
        if (limited) return limited

        const target = await resolveTransferTarget({
          requesterId,
          requesterEmail,
          targetUserId,
          email,
          now
        })
        if (target.status !== 'ok') return target

        const outcome = await store.createOwnershipTransfer({
          documentId,
          requesterId,
          toUserId: target.toUserId,
          toEmail: target.toEmail,
          now
        })
        if (outcome.status !== 'ok') return outcome

        const owner = await loadActorProfile(requesterId)
        const docTitle = outcome.doc.title || outcome.doc.slug
        await Promise.all([
          outcome.transfer.toUserId
            ? // NEVER store `/invite#dpt_...` in notifications.action_url (bell rows allow copy-link).
              insertNotificationSafe({
                recipientUserId: outcome.transfer.toUserId,
                senderUserId: requesterId,
                type: 'invitation',
                workspaceId: outcome.doc.documentId,
                messagePreview: `wants to transfer ownership of ${docTitle} to you`,
                actionUrl: padLink(outcome.doc.slug, { kind: 'document' }, appUrl)
              })
            : Promise.resolve(),
          enqueueEmailSafe({
            type: 'ownership-transfer',
            payload: {
              transferId: outcome.transfer.id,
              ...(outcome.transfer.toUserId ? { recipientUserId: outcome.transfer.toUserId } : {}),
              recipientEmail: outcome.transfer.toEmail,
              documentId: outcome.doc.documentId,
              documentTitle: docTitle,
              documentSlug: outcome.doc.slug,
              fromOwnerName: owner.name,
              fromOwnerAvatarUrl: owner.avatarUrl,
              expiresDays: OWNERSHIP_TRANSFER_TTL_DAYS
            },
            jobId: `doc-owner-transfer-${outcome.transfer.id}`,
            context: { documentId, transferId: outcome.transfer.id },
            logMessage: 'Failed to enqueue ownership transfer email'
          })
        ])

        return {
          status: 'ok',
          data: {
            id: outcome.transfer.id,
            documentId: outcome.transfer.documentId,
            fromOwnerId: outcome.transfer.fromOwnerId,
            toUserId: outcome.transfer.toUserId,
            toEmail: outcome.transfer.toEmail,
            expiresAt: outcome.transfer.expiresAt.toISOString(),
            createdAt: outcome.transfer.createdAt.toISOString()
          }
        }
      }),

    cancelOwnershipTransfer: async ({ documentId, requesterId }) => {
      const outcome = await store.cancelOwnershipTransfer({
        documentId,
        requesterId,
        now: readNow()
      })
      if (outcome.status !== 'ok') return outcome

      await notifyTransferStatus({
        transferId: outcome.transfer.id,
        documentId: outcome.doc.documentId,
        slug: outcome.doc.slug,
        title: outcome.doc.title,
        status: 'cancelled',
        actorId: requesterId,
        recipientUserId: outcome.transfer.toUserId,
        recipientEmail: outcome.transfer.toEmail
      })
      return { status: 'ok', data: { cancelled: true } }
    },

    acceptOwnershipTransfer: async ({ documentId, callerId, callerEmail }) => {
      const outcome = await store.acceptOwnershipTransferByDoc({
        documentId,
        callerId,
        callerEmail,
        now: readNow()
      })
      if (outcome.status !== 'ok') return outcome

      await notifyTransferStatus({
        transferId: outcome.data.transferId,
        documentId: outcome.data.documentId,
        slug: outcome.data.slug,
        title: outcome.data.title,
        status: 'accepted',
        actorId: callerId,
        recipientUserId: outcome.data.fromOwnerId
      })
      return {
        status: 'ok',
        data: {
          status: 'accepted',
          documentId: outcome.data.documentId,
          slug: outcome.data.slug,
          ownerId: outcome.data.newOwnerId
        }
      }
    },

    declineOwnershipTransfer: async ({ documentId, callerId, callerEmail }) => {
      const outcome = await store.declineOwnershipTransferByDoc({
        documentId,
        callerId,
        callerEmail,
        now: readNow()
      })
      if (outcome.status !== 'ok') return outcome

      await notifyTransferStatus({
        transferId: outcome.transferId,
        documentId: outcome.documentId,
        slug: outcome.slug,
        title: outcome.title,
        status: 'declined',
        actorId: callerId,
        recipientUserId: outcome.fromOwnerId
      })
      return { status: 'ok', data: { status: 'declined', documentId: outcome.documentId } }
    }
  }
}
