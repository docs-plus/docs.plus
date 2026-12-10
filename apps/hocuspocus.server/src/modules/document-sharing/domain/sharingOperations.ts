import { resolveUserAvatarUrl } from '@docs.plus/pad-url'

import { chunkIds, mapWithConcurrency } from '../../../lib/concurrency'
import { isInviteLinkRoleAboveFloor, resolveGeneralAccess } from '../../../lib/documentAccess'
import { maskEmail } from '../../../lib/maskEmail'
import type { ProfileLite } from '../../../lib/profiles'
import { isUuid } from '../../../lib/uuid'
import type { DocumentInviteEmailRequest } from '../../../types/email.types'
import type {
  DocumentSharingOperations,
  DocumentSharingPorts,
  EmailInviteItemResult,
  InviteRateLimitBucket,
  ManagerGateError,
  MatchedEmailUser,
  RateLimitFailureOutcome
} from '../types'
import { isUsableInviteSecret, verifyInviteToken } from './inviteTokens'
import {
  canSeeGrantEmails,
  classifyEmailBatchPreMx,
  evaluateEmailInviteValidity,
  evaluateLinkInviteValidity,
  evaluatePreviewEmailMismatch,
  normalizeUniqueEmails,
  partitionMxValidatedEmails,
  preparePeopleRoster,
  projectDocumentPeople,
  toInviteLinkView,
  toRateLimitFailure
} from './sharingPolicy'

const PROFILE_CHUNK_SIZE = 100
const PROFILE_CHUNK_CONCURRENCY = 4

const isManagerGateError = (outcome: { status: string }): outcome is ManagerGateError =>
  outcome.status === 'not-found' ||
  outcome.status === 'open-document' ||
  outcome.status === 'unavailable' ||
  outcome.status === 'forbidden'

export const createDocumentSharingOperations = (
  ports: DocumentSharingPorts
): DocumentSharingOperations => {
  const { store, directory, logger, appUrl } = ports
  const readNow = () => ports.now?.() ?? new Date()

  const withInviteSecret = async <T>(
    fn: (secret: string) => Promise<T>
  ): Promise<T | { status: 'unconfigured' }> => {
    const secret = ports.inviteLinkSecret
    if (!isUsableInviteSecret(secret)) return { status: 'unconfigured' }
    return fn(secret)
  }

  const checkRateLimit = async (
    bucket: InviteRateLimitBucket,
    key: string,
    points?: number
  ): Promise<RateLimitFailureOutcome | null> =>
    toRateLimitFailure(await ports.consumeRateLimit(bucket, key, points))

  const enqueueInviteEmailSafe = async (
    request: DocumentInviteEmailRequest,
    logMessage: string,
    jobId?: string
  ): Promise<boolean> => {
    try {
      await directory.enqueueInviteEmail(request, jobId)
      return true
    } catch (err) {
      logger.warn(
        {
          err,
          documentId: request.documentId,
          ...(request.inviteId ? { inviteId: request.inviteId } : {}),
          to: maskEmail(request.recipientEmail)
        },
        logMessage
      )
      return false
    }
  }

  const loadProfilesMap = async (userIds: readonly string[]): Promise<Map<string, ProfileLite>> => {
    const validIds = [...new Set(userIds.filter(isUuid))]
    const map = new Map<string, ProfileLite>()
    if (validIds.length === 0) return map
    const settled = await mapWithConcurrency(
      chunkIds(validIds, PROFILE_CHUNK_SIZE),
      PROFILE_CHUNK_CONCURRENCY,
      (chunk) => directory.getProfiles(chunk)
    )
    for (const entry of settled) {
      if (entry.status === 'rejected') throw entry.reason
      for (const row of entry.value) map.set(row.id, row)
    }
    return map
  }

  const loadInviterProfile = async (
    userId: string
  ): Promise<{ name: string; avatarUrl?: string }> => {
    const profile = (await directory.getProfiles([userId]))[0]
    return {
      name: profile?.display_name || profile?.full_name || 'Someone',
      avatarUrl:
        resolveUserAvatarUrl(
          {
            id: profile?.id,
            avatarUrl: profile?.avatar_url,
            avatarUpdatedAt: profile?.avatar_updated_at
          },
          ports.supabaseUrl ?? null
        ) ?? undefined
    }
  }

  return {
    readPeople: async ({ documentId, requesterId, isAnonymous }) => {
      const now = readNow()
      const snap = await store.readPeopleSnapshot({ documentId, requesterId, isAnonymous, now })
      if (snap.status !== 'ok') return snap

      const grantUserIds = snap.grants.map((row) => row.userId)
      const [members, emailById] = await Promise.all([
        directory.getWorkspaceMembers(snap.doc.documentId),
        canSeeGrantEmails(snap.effectiveRole)
          ? directory.getUserEmails(grantUserIds)
          : Promise.resolve(new Map<string, string | null>())
      ])
      const roster = preparePeopleRoster({
        ownerId: snap.doc.ownerId,
        effectiveRole: snap.effectiveRole,
        editors: snap.editors,
        grants: snap.grants,
        members
      })

      const profileById = await loadProfilesMap(roster.profileIds)

      return {
        status: 'ok',
        data: projectDocumentPeople({
          doc: snap.doc,
          generalAccess: snap.generalAccess,
          effectiveRole: snap.effectiveRole,
          grants: snap.grants,
          inviteLinks: snap.inviteLinks,
          pendingEmailInvites: snap.pendingEmailInvites,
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

    upsertGrant: (args) => store.upsertGrant({ ...args, now: readNow() }),

    revokeGrant: (args) => store.revokeGrant({ ...args, now: readNow() }),

    updateDocumentSettings: (args) => store.updateDocumentSettings(args),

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

          const inviter = await loadInviterProfile(record.createdBy)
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

        const validity = evaluateEmailInviteValidity({
          invite: record,
          metadata: record.metadata,
          purged: record.purged,
          now
        })
        if (validity.status !== 'ok') return { status: 'invalid' }

        const inviter = await loadInviterProfile(record.invitedBy)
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

        return store.redeemInvite({
          verified,
          callerId,
          callerEmail,
          confirmMismatch,
          now: readNow()
        })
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
                loadInviterProfile(requesterId)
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
              await enqueueInviteEmailSafe(
                {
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
                'Failed to enqueue direct grant notification email'
              )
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
          await enqueueInviteEmailSafe(
            {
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
            'Failed to enqueue pending invitation email',
            `doc-invite-${pendingOutcome.inviteId}`
          )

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
          loadInviterProfile(requesterId)
        ])
        if (extended.status !== 'ok') return extended

        const queued = await enqueueInviteEmailSafe(
          {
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
          'Failed to enqueue resent invitation email',
          `doc-invite-resend-${extended.invite.id}-${extended.extendedAt.getTime()}`
        )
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
