import type { ProfileLite } from '../../../../lib/profiles'
import { INVITE_RATE_LIMIT_SPECS } from '../../domain/sharingPolicy'
import type {
  ConsumeInviteRateLimit,
  DocumentChatBanRow,
  InviteRateLimitBucket,
  MatchedEmailUser,
  SharingDirectoryPort,
  SharingStorePort
} from '../../types'
import { createInMemoryAccessAndInviteStore } from './inMemoryAccessAndInviteStore'
import { createInMemoryRequestAndTransferStore } from './inMemoryRequestAndTransferStore'
import {
  createInMemorySharingState,
  type InMemorySharingPortsOptions
} from './inMemorySharingState'

export type {
  InMemoryAccessRequest,
  InMemoryDocument,
  InMemoryEmailInvite,
  InMemoryGrant,
  InMemoryInviteLink,
  InMemoryOwnershipTransfer,
  InMemorySharingPortsOptions
} from './inMemorySharingState'

/**
 * Typed in-memory `SharingStorePort` + `SharingDirectoryPort` + ADR-0005 rate limiter test adapter.
 * Reuses the real domain policies so route tests exercise full sharing behavior with zero fake Prisma.
 */
export function createInMemorySharingPorts(options: InMemorySharingPortsOptions) {
  const state = createInMemorySharingState(options)

  const store: SharingStorePort = {
    ...createInMemoryAccessAndInviteStore(state),
    ...createInMemoryRequestAndTransferStore(state)
  }

  const directory: SharingDirectoryPort = {
    getProfiles: async (ids) => {
      state.requestedProfileBatches.push([...ids])
      const build =
        options.profileBuilder ??
        ((id: string): ProfileLite => ({
          id,
          avatar_url: null,
          avatar_updated_at: null,
          full_name: `User ${id.slice(0, 4)}`,
          display_name: `u_${id.slice(0, 4)}`
        }))
      return ids.map(build)
    },
    getWorkspaceMembers: async () => {
      if (options.membersError) throw options.membersError
      return options.workspaceMembers ?? []
    },
    getUserEmails: async (ids) =>
      new Map(ids.map((id) => [id, options.emailForUserId ? options.emailForUserId(id) : null])),
    lookupUsersByEmail: async (emails) => {
      const out = new Map<string, MatchedEmailUser>()
      for (const email of emails) {
        const hit = state.matchedMap.get(email.toLowerCase())
        if (hit) out.set(email.toLowerCase(), hit)
      }
      return out
    },
    getSuppressedEmails: async (emails, matchedUsers) => {
      await options.onCheckSuppressed?.(emails, matchedUsers)
      const out = new Set<string>()
      for (const email of emails) {
        const lower = email.toLowerCase()
        const matched = matchedUsers.get(lower) ?? state.matchedMap.get(lower)
        if (state.suppressedSet.has(lower) && !matched?.emailReenabledAt) out.add(lower)
      }
      return out
    },
    validateEmails: async (emails) => {
      await options.onValidateEmails?.(emails)
      return new Map(emails.map((email) => [email, !state.invalidSet.has(email.toLowerCase())]))
    },
    enqueueEmail: async (data, jobId) => {
      if (data.type === 'document-invite' && options.failEnqueueEmailFor?.(data.payload)) {
        throw new Error('redis queue unavailable')
      }
      state.queuedJobs.push({ data, jobId })
      switch (data.type) {
        case 'document-invite':
          state.queuedByType['document-invite'].push({ request: data.payload, jobId })
          break
        case 'access-request':
          state.queuedByType['access-request'].push({ request: data.payload, jobId })
          break
        case 'access-request-outcome':
          state.queuedByType['access-request-outcome'].push({ request: data.payload, jobId })
          break
        case 'ownership-transfer':
          state.queuedByType['ownership-transfer'].push({ request: data.payload, jobId })
          break
        case 'ownership-transfer-status':
          state.queuedByType['ownership-transfer-status'].push({ request: data.payload, jobId })
          break
      }
    },
    insertNotification: async (args) => {
      state.notifications.push(args)
    },
    listChatBans: async () => [...state.chatBans.values()],
    upsertChatBan: async ({ userId, bannedBy }) => {
      const row: DocumentChatBanRow = {
        userId,
        bannedBy,
        createdAt: (options.now ?? (() => state.initialNow))().toISOString()
      }
      state.chatBans.set(userId, row)
      return row
    },
    deleteChatBan: async ({ userId }) => {
      state.chatBans.delete(userId)
    },
    stampChatBanMembersLeft: async (args) => {
      state.events.push('supabase:stampLeft')
      state.stampedLeft.push({ userIds: args.userIds, keepUserIds: args.keepUserIds })
    }
  }

  const rateLimitUsage = new Map<string, { used: number; resetAt: number }>()
  const consumeRateLimit: ConsumeInviteRateLimit = async (
    bucket: InviteRateLimitBucket,
    key: string,
    points = 1
  ) => {
    const spec = INVITE_RATE_LIMIT_SPECS[bucket]
    const nowMs = (options.now ?? (() => state.initialNow))().getTime()
    const mapKey = `${bucket}:${key}`
    const current = rateLimitUsage.get(mapKey)
    const active = current && current.resetAt > nowMs ? current : null
    const used = active?.used ?? 0
    if (used + points > spec.points) {
      return { kind: 'limited', retryAfter: 60 }
    }
    rateLimitUsage.set(mapKey, {
      used: used + points,
      resetAt: active?.resetAt ?? nowMs + spec.duration * 1000
    })
    return { kind: 'allowed' }
  }

  return {
    store,
    directory,
    consumeRateLimit,
    doc: state.doc,
    grants: state.grants,
    links: state.links,
    emailInvites: state.emailInvites,
    chatBans: state.chatBans,
    accessRequests: state.accessRequests,
    transfers: state.transfers,
    events: state.events,
    publishedEvents: state.publishedEvents,
    forgottenSlugs: state.forgottenSlugs,
    stampedLeft: state.stampedLeft,
    requestedProfileBatches: state.requestedProfileBatches,
    revokedLinkRoles: state.revokedLinkRoles,
    queuedJobs: state.queuedJobs,
    queuedEmails: state.queuedByType['document-invite'],
    queuedAccessRequestEmails: state.queuedByType['access-request'],
    queuedAccessRequestOutcomeEmails: state.queuedByType['access-request-outcome'],
    queuedOwnershipTransferEmails: state.queuedByType['ownership-transfer'],
    queuedOwnershipTransferStatusEmails: state.queuedByType['ownership-transfer-status'],
    notifications: state.notifications,
    mirrorUpserts: state.mirrorUpserts,
    revokeCalls: state.revokeCalls,
    extendCalls: state.extendCalls,
    setPurged: state.setPurged
  }
}
