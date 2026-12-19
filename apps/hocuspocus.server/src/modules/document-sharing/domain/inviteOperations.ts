import {
  evaluateOwnershipTransferAction,
  isInviteLinkRoleAboveFloor,
  resolveGeneralAccess
} from '../../../lib/documentAccess'
import { maskEmail } from '../../../lib/maskEmail'
import type { DocumentSharingOperations, EmailInviteItemResult, MatchedEmailUser } from '../types'
import { verifyInviteToken } from './inviteTokens'
import { isManagerGateError, type SharingContext } from './sharingContext'
import {
  classifyEmailBatchPreMx,
  evaluateEmailInviteValidity,
  evaluateLinkInviteValidity,
  evaluatePreviewEmailMismatch,
  normalizeUniqueEmails,
  partitionMxValidatedEmails,
  toInviteLinkView
} from './sharingPolicy'

export const createInviteOperations = (
  ctx: SharingContext
): Pick<
  DocumentSharingOperations,
  | 'createOrGetInviteLink'
  | 'updateInviteLinkExpiry'
  | 'resetInviteLink'
  | 'previewInvite'
  | 'redeemInvite'
  | 'declineInvite'
  | 'createEmailInvites'
  | 'resendEmailInvite'
  | 'updateEmailInviteRole'
  | 'revokeEmailInvite'
> => {
  const {
    store,
    directory,
    appUrl,
    readNow,
    withInviteSecret,
    checkRateLimit,
    loadActorProfile,
    enqueueEmailSafe,
    notifyTransferStatus
  } = ctx

  return {
    createOrGetInviteLink: (args) =>
      withInviteSecret(async (secret) => {
        const outcome = await store.createOrGetInviteLink({ ...args, now: readNow() })
        if (outcome.status !== 'ok') return outcome
        return { status: 'ok', data: toInviteLinkView(outcome.link, appUrl, secret) }
      }),

    updateInviteLinkExpiry: (args) =>
      withInviteSecret(async (secret) => {
        const outcome = await store.updateInviteLinkExpiry({ ...args, now: readNow() })
        if (outcome.status !== 'ok') return outcome
        return { status: 'ok', data: toInviteLinkView(outcome.link, appUrl, secret) }
      }),

    resetInviteLink: (args) =>
      withInviteSecret(async (secret) => {
        const now = readNow()
        const preGate = await store.checkManagerAccess({
          documentId: args.documentId,
          requesterId: args.requesterId,
          now
        })
        if (preGate.status !== 'ok') return preGate
        if (!isInviteLinkRoleAboveFloor(args.role, resolveGeneralAccess(preGate.doc))) {
          return { status: 'role-not-above-floor' }
        }

        const limited = await checkRateLimit('linkReset', args.documentId)
        if (limited) return limited

        const outcome = await store.resetInviteLink({ ...args, now })
        if (outcome.status !== 'ok') return outcome
        return { status: 'ok', data: toInviteLinkView(outcome.link, appUrl, secret) }
      }),

    previewInvite: async ({ token, rateLimitKey, callerEmail, isAnonymous }) => {
      // ADR-0005: check preview rate limit FIRST before HMAC verify or DB read.
      const limited = await checkRateLimit('preview', rateLimitKey)
      if (limited) return limited

      return withInviteSecret(async (secret) => {
        const verified = verifyInviteToken(token, secret)
        if (!verified) return { status: 'invalid' }

        const now = readNow()
        const record = await store.readInviteForPreview(verified)
        if (!record) return { status: 'invalid' }

        if (record.kind === 'link') {
          const validity = evaluateLinkInviteValidity({
            link: record,
            metadata: record.metadata,
            purged: record.purged,
            now
          })
          if (validity.status !== 'ok') return { status: 'invalid' }

          const inviter = await loadActorProfile(record.createdBy)
          return {
            status: 'ok',
            data: {
              kind: 'link',
              documentId: validity.doc.documentId,
              slug: validity.doc.slug,
              title: validity.doc.title || validity.doc.slug,
              role: validity.role,
              inviterName: inviter.name,
              expiresAt: record.expiresAt.toISOString()
            }
          }
        }

        if (record.kind === 'transfer') {
          const verdict = evaluateOwnershipTransferAction({
            transfer: record,
            doc: record.metadata,
            docPurged: record.purged,
            mode: 'preview',
            now
          })
          if (!verdict.ok) return { status: 'invalid' }
          const doc = verdict.doc

          const inviter = await loadActorProfile(record.fromOwnerId)
          const normalizedCaller = !isAnonymous ? (callerEmail?.trim().toLowerCase() ?? '') : ''
          const emailMismatch =
            normalizedCaller.length > 0 && normalizedCaller !== record.toEmail.trim().toLowerCase()

          return {
            status: 'ok',
            data: {
              kind: 'transfer',
              documentId: doc.documentId,
              slug: doc.slug,
              title: doc.title || doc.slug,
              role: 'owner',
              inviterName: inviter.name,
              expiresAt: record.expiresAt.toISOString(),
              email: record.toEmail,
              emailMismatch,
              allowMismatchClaim: false
            }
          }
        }

        const validity = evaluateEmailInviteValidity({
          invite: record,
          metadata: record.metadata,
          purged: record.purged,
          now
        })
        if (validity.status !== 'ok') return { status: 'invalid' }

        const inviter = await loadActorProfile(record.invitedBy)
        const { emailMismatch, allowMismatchClaim } = evaluatePreviewEmailMismatch({
          invitedEmail: record.email,
          callerEmail,
          role: record.role,
          isAnonymous
        })

        return {
          status: 'ok',
          data: {
            kind: 'email',
            documentId: validity.doc.documentId,
            slug: validity.doc.slug,
            title: validity.doc.title || validity.doc.slug,
            role: record.role,
            inviterName: inviter.name,
            expiresAt: record.expiresAt.toISOString(),
            email: record.email,
            note: record.note,
            emailMismatch,
            allowMismatchClaim
          }
        }
      })
    },

    redeemInvite: async ({ token, callerId, callerEmail, confirmMismatch }) => {
      // ADR-0005: check redeem rate limit FIRST before HMAC verify or DB read.
      const limited = await checkRateLimit('redeem', callerId)
      if (limited) return limited

      return withInviteSecret(async (secret) => {
        const verified = verifyInviteToken(token, secret)
        if (!verified) return { status: 'invalid' }

        const outcome = await store.redeemInvite({
          verified,
          callerId,
          callerEmail,
          confirmMismatch,
          now: readNow()
        })
        if (outcome.status !== 'ok') return outcome

        if (outcome.acceptedTransfer) {
          await notifyTransferStatus({
            transferId: outcome.acceptedTransfer.transferId,
            documentId: outcome.acceptedTransfer.documentId,
            slug: outcome.acceptedTransfer.slug,
            title: outcome.acceptedTransfer.title,
            status: 'accepted',
            actorId: callerId,
            recipientUserId: outcome.acceptedTransfer.fromOwnerId
          })
        }

        return { status: 'ok', data: outcome.data }
      })
    },

    declineInvite: async ({ token, callerId, callerEmail }) => {
      const limited = await checkRateLimit('redeem', callerId)
      if (limited) return limited

      return withInviteSecret(async (secret) => {
        const verified = verifyInviteToken(token, secret)
        if (!verified || verified.kind !== 'transfer') return { status: 'invalid' }

        const outcome = await store.declineOwnershipTransferById({
          transferId: verified.id,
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
      })
    },

    createEmailInvites: ({ documentId, requesterId, requesterEmail, emails, role, note, notify }) =>
      withInviteSecret(async () => {
        const now = readNow()

        const preGate = await store.checkManagerAccess({ documentId, requesterId, now })
        if (preGate.status !== 'ok') return preGate
        const doc = preGate.doc

        const uniqueEmails = normalizeUniqueEmails(emails)

        // ADR-0005: charge per-recipient budget BEFORE MX validation and account lookups.
        const limited = await checkRateLimit('emailInvite', requesterId, uniqueEmails.length)
        if (limited) return limited

        const { decided: preDecided, syntaxCandidates } = classifyEmailBatchPreMx(
          uniqueEmails,
          requesterEmail
        )
        const mxValidity =
          syntaxCandidates.length > 0
            ? await directory.validateEmails(syntaxCandidates)
            : new Map<string, boolean>()
        const { validEmails, decided } = partitionMxValidatedEmails(
          syntaxCandidates,
          mxValidity,
          preDecided
        )

        const [matchedUsers, inviter] =
          validEmails.length > 0
            ? await Promise.all([
                directory.lookupUsersByEmail(validEmails),
                loadActorProfile(requesterId)
              ])
            : [new Map<string, MatchedEmailUser>(), { name: 'Someone', avatarUrl: undefined }]

        const suppressedEmails =
          validEmails.length > 0
            ? await directory.getSuppressedEmails(validEmails, matchedUsers, now)
            : new Set<string>()

        const cleanNote = note?.trim() || undefined
        const fallbackTitle = doc.title || doc.slug
        const results: EmailInviteItemResult[] = []

        for (const email of uniqueEmails) {
          const pre = decided.get(email)
          if (pre) {
            results.push(pre)
            continue
          }

          const matchedUser = matchedUsers.get(email)
          const isSuppressed = suppressedEmails.has(email)

          if (matchedUser) {
            if (matchedUser.id === requesterId || (doc.ownerId && matchedUser.id === doc.ownerId)) {
              results.push({ email, status: 'skipped-self' })
              continue
            }

            const grantOutcome = await store.grantMatchedEmailRecipient({
              documentId: doc.documentId,
              requesterId,
              targetUserId: matchedUser.id,
              email,
              role,
              now: readNow()
            })
            if (isManagerGateError(grantOutcome)) return grantOutcome
            if (grantOutcome.status === 'skipped-self' || grantOutcome.status === 'cap-reached') {
              results.push({ email, status: grantOutcome.status })
              continue
            }

            if (notify && !isSuppressed) {
              await enqueueEmailSafe({
                type: 'document-invite',
                payload: {
                  recipientUserId: matchedUser.id,
                  recipientEmail: email,
                  documentId: grantOutcome.doc.documentId,
                  documentTitle: grantOutcome.doc.title || grantOutcome.doc.slug || fallbackTitle,
                  documentSlug: grantOutcome.doc.slug,
                  inviterName: inviter.name,
                  inviterAvatarUrl: inviter.avatarUrl,
                  role,
                  note: cleanNote,
                  isDirectGrant: true
                },
                context: { documentId: grantOutcome.doc.documentId, to: maskEmail(email) },
                logMessage: 'Failed to enqueue direct grant notification email'
              })
            }

            results.push({ email, status: 'granted', role })
            continue
          }

          // Bounce-suppressed unregistered recipients skip both pending invite creation and mail queueing.
          if (isSuppressed) {
            results.push({ email, status: 'suppressed' })
            continue
          }

          const pendingOutcome = await store.createPendingEmailInvite({
            documentId: doc.documentId,
            requesterId,
            email,
            role,
            note: cleanNote ?? null,
            now: readNow()
          })
          if (isManagerGateError(pendingOutcome)) return pendingOutcome
          if (pendingOutcome.status === 'already-pending') {
            results.push({
              email,
              status: 'already-pending',
              role: pendingOutcome.role,
              inviteId: pendingOutcome.inviteId
            })
            continue
          }
          if (pendingOutcome.status === 'cap-reached') {
            results.push({ email, status: 'cap-reached' })
            continue
          }

          // Queue job with inviteId ONLY — worker derives the HMAC `dpe_` token at render time.
          await enqueueEmailSafe({
            type: 'document-invite',
            payload: {
              inviteId: pendingOutcome.inviteId,
              recipientEmail: email,
              documentId: pendingOutcome.doc.documentId,
              documentTitle: pendingOutcome.doc.title || pendingOutcome.doc.slug || fallbackTitle,
              documentSlug: pendingOutcome.doc.slug,
              inviterName: inviter.name,
              inviterAvatarUrl: inviter.avatarUrl,
              role: pendingOutcome.role,
              note: cleanNote,
              isDirectGrant: false
            },
            jobId: `doc-invite-${pendingOutcome.inviteId}`,
            context: {
              documentId: pendingOutcome.doc.documentId,
              inviteId: pendingOutcome.inviteId,
              to: maskEmail(email)
            },
            logMessage: 'Failed to enqueue pending invitation email'
          })

          results.push({
            email,
            status: 'invited',
            role: pendingOutcome.role,
            inviteId: pendingOutcome.inviteId
          })
        }

        return { status: 'ok', data: { results } }
      }),

    resendEmailInvite: ({ documentId, inviteId, requesterId }) =>
      withInviteSecret(async () => {
        const now = readNow()

        const pre = await store.findPendingEmailInviteForManager({
          documentId,
          inviteId,
          requesterId,
          now
        })
        if (pre.status !== 'ok') return pre

        const limited = await checkRateLimit('emailResend', pre.invite.id)
        if (limited) return limited

        // `getSuppressedEmails` already looks up `email_reenabled_at` only if a bounce row exists.
        const suppressed = await directory.getSuppressedEmails([pre.invite.email], new Map(), now)
        if (suppressed.has(pre.invite.email.trim().toLowerCase())) return { status: 'suppressed' }

        const [extended, inviter] = await Promise.all([
          store.extendPendingEmailInvite({
            documentId,
            inviteId,
            requesterId,
            now: readNow()
          }),
          loadActorProfile(requesterId)
        ])
        if (extended.status !== 'ok') return extended

        const queued = await enqueueEmailSafe({
          type: 'document-invite',
          payload: {
            inviteId: extended.invite.id,
            recipientEmail: extended.invite.email,
            documentId: extended.doc.documentId,
            documentTitle: extended.doc.title || extended.doc.slug,
            documentSlug: extended.doc.slug,
            inviterName: inviter.name,
            inviterAvatarUrl: inviter.avatarUrl,
            role: extended.invite.role,
            note: extended.invite.note ?? undefined,
            isDirectGrant: false
          },
          jobId: `doc-invite-resend-${extended.invite.id}-${extended.extendedAt.getTime()}`,
          context: {
            documentId: extended.doc.documentId,
            inviteId: extended.invite.id,
            to: maskEmail(extended.invite.email)
          },
          logMessage: 'Failed to enqueue resent invitation email'
        })
        if (!queued) return { status: 'mail-unavailable' }

        return {
          status: 'ok',
          data: {
            id: extended.invite.id,
            email: extended.invite.email,
            role: extended.invite.role,
            expiresAt: extended.invite.expiresAt.toISOString()
          }
        }
      }),

    updateEmailInviteRole: (args) => store.updateEmailInviteRole({ ...args, now: readNow() }),

    revokeEmailInvite: (args) => store.revokeEmailInvite({ ...args, now: readNow() })
  }
}
