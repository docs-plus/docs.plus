import { describe, expect, it } from 'bun:test'
import { QueryClient, type QueryKey } from '@tanstack/react-query'

import {
  afterAdminRoleChanged,
  afterAnonymousSessionsCleaned,
  afterDocumentFlagChanged,
  afterDocumentPurged,
  afterEmailDlqMutated,
  afterEmailUnsuppressed,
  afterPushSubscriptionsMutated,
  afterStaleDocumentsPurged,
  afterUserErased
} from './adminCache'

const SEEDED_KEYS: Record<string, QueryKey> = {
  overview: ['admin', 'overview', 7],
  docList: ['admin', 'documents', 'list', { status: 'live', page: 1 }],
  docDetailA: ['admin', 'documents', 'detail', 'pad-a'],
  docDetailB: ['admin', 'documents', 'detail', 'pad-b'],
  staleSummary: ['admin', 'documents', 'stale-summary'],
  staleList: ['admin', 'documents', 'stale-list', { page: 1 }],
  mediaStorage: ['admin', 'documents', 'media-storage', { page: 1 }],
  usersDirectory: ['admin', 'users', 'directory', { page: 1 }],
  connectedApps: ['admin', 'users', 'connected-apps'],
  userDetail1: ['admin', 'users', 'detail', 'user-1'],
  userDetail2: ['admin', 'users', 'detail', 'user-2'],
  ghostSummary: ['admin', 'users', 'ghost-summary', 7],
  ghostAccounts: ['admin', 'users', 'ghost-accounts', { page: 1 }],
  anonSessions: ['admin', 'users', 'anonymous-sessions', { page: 1 }],
  deliverySummary: ['admin', 'delivery', 'summary'],
  deliveryBounces: ['admin', 'delivery', 'bounces', { bounceDays: 30 }],
  deliveryFailedSubs: ['admin', 'delivery', 'failed-subs'],
  deliveryDlq: ['admin', 'delivery', 'dlq'],
  deliveryEmailSetup: ['admin', 'delivery', 'email-setup'],
  deliveryPushRecent: ['admin', 'delivery', 'push-recent'],
  mcpUsage: ['admin', 'mcp', 'usage', 7]
}

type SeedKeyName = keyof typeof SEEDED_KEYS

function seedQueryClient(): QueryClient {
  const qc = new QueryClient()
  for (const [name, key] of Object.entries(SEEDED_KEYS)) {
    qc.setQueryData(key, { seed: name })
  }
  return qc
}

function assertCacheOutcome(
  qc: QueryClient,
  expected: { invalidated: SeedKeyName[]; removed?: SeedKeyName[] }
): void {
  const invalidatedSet = new Set(expected.invalidated)
  const removedSet = new Set(expected.removed ?? [])

  for (const [name, key] of Object.entries(SEEDED_KEYS)) {
    const state = qc.getQueryState(key)
    if (removedSet.has(name)) {
      expect(state, `expected ${name} to be removed`).toBeUndefined()
    } else if (invalidatedSet.has(name)) {
      expect(state?.isInvalidated, `expected ${name} to be invalidated`).toBe(true)
    } else {
      expect(state?.isInvalidated, `expected ${name} to stay fresh`).toBe(false)
    }
  }
}

describe('adminCache domain invalidations', () => {
  it('afterDocumentFlagChanged invalidates list, target detail, stale-list, and users/detail', () => {
    const qc = seedQueryClient()
    afterDocumentFlagChanged(qc, 'pad-a')

    assertCacheOutcome(qc, {
      invalidated: ['docList', 'docDetailA', 'staleList', 'userDetail1', 'userDetail2']
    })
  })

  it('afterDocumentPurged removes target detail and invalidates document, user, and overview caches', () => {
    const qc = seedQueryClient()
    afterDocumentPurged(qc, 'pad-a')

    assertCacheOutcome(qc, {
      removed: ['docDetailA'],
      invalidated: [
        'docList',
        'staleSummary',
        'staleList',
        'mediaStorage',
        'usersDirectory',
        'userDetail1',
        'userDetail2',
        'overview'
      ]
    })
  })

  it('afterStaleDocumentsPurged removes each purged detail slug when provided', () => {
    const qc = seedQueryClient()
    afterStaleDocumentsPurged(qc, ['pad-a'])

    assertCacheOutcome(qc, {
      removed: ['docDetailA'],
      invalidated: [
        'staleSummary',
        'staleList',
        'docList',
        'mediaStorage',
        'usersDirectory',
        'userDetail1',
        'userDetail2',
        'overview'
      ]
    })
  })

  it('afterStaleDocumentsPurged invalidates documents/detail prefix when slugs are omitted', () => {
    const qc = seedQueryClient()
    afterStaleDocumentsPurged(qc)

    assertCacheOutcome(qc, {
      invalidated: [
        'docDetailA',
        'docDetailB',
        'staleSummary',
        'staleList',
        'docList',
        'mediaStorage',
        'usersDirectory',
        'userDetail1',
        'userDetail2',
        'overview'
      ]
    })
  })

  it('afterAdminRoleChanged invalidates only target user detail and directory', () => {
    const qc = seedQueryClient()
    afterAdminRoleChanged(qc, 'user-1')

    assertCacheOutcome(qc, {
      invalidated: ['userDetail1', 'usersDirectory']
    })
  })

  it('afterUserErased scopes users/detail when userId is provided and invalidates delivery + overview', () => {
    const qc = seedQueryClient()
    afterUserErased(qc, 'user-1')

    assertCacheOutcome(qc, {
      invalidated: [
        'userDetail1',
        'usersDirectory',
        'connectedApps',
        'ghostSummary',
        'ghostAccounts',
        'deliverySummary',
        'deliveryFailedSubs',
        'deliveryBounces',
        'overview'
      ]
    })
  })

  it('afterUserErased invalidates all users/detail entries for bulk erasure', () => {
    const qc = seedQueryClient()
    afterUserErased(qc)

    assertCacheOutcome(qc, {
      invalidated: [
        'userDetail1',
        'userDetail2',
        'usersDirectory',
        'connectedApps',
        'ghostSummary',
        'ghostAccounts',
        'deliverySummary',
        'deliveryFailedSubs',
        'deliveryBounces',
        'overview'
      ]
    })
  })

  it('afterAnonymousSessionsCleaned invalidates ghost-summary, anonymous-sessions, and overview', () => {
    const qc = seedQueryClient()
    afterAnonymousSessionsCleaned(qc)

    assertCacheOutcome(qc, {
      invalidated: ['ghostSummary', 'anonSessions', 'overview']
    })
  })

  it('afterEmailUnsuppressed invalidates bounces, delivery summary, user directory, and target user detail', () => {
    const qc = seedQueryClient()
    afterEmailUnsuppressed(qc, 'user-1')

    assertCacheOutcome(qc, {
      invalidated: ['deliveryBounces', 'deliverySummary', 'usersDirectory', 'userDetail1']
    })
  })

  it('afterEmailDlqMutated invalidates dlq, delivery summary, and email-setup', () => {
    const qc = seedQueryClient()
    afterEmailDlqMutated(qc)

    assertCacheOutcome(qc, {
      invalidated: ['deliveryDlq', 'deliverySummary', 'deliveryEmailSetup']
    })
  })

  it('afterPushSubscriptionsMutated invalidates failed-subs, delivery summary, and push-recent', () => {
    const qc = seedQueryClient()
    afterPushSubscriptionsMutated(qc)

    assertCacheOutcome(qc, {
      invalidated: ['deliveryFailedSubs', 'deliverySummary', 'deliveryPushRecent']
    })
  })
})
