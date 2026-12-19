import { describe, expect, test } from 'bun:test'

import {
  deleteInactiveSubscriptions,
  disableFailedSubscriptions,
  unsuppressBouncedUser
} from '../adminNotificationFailures.service'

type MockRow = {
  id: string
  email: string | null
  deleted_at: string | null
  notification_preferences: Record<string, unknown> | null
  email_reenabled_at?: string | null
}

interface MockClientOptions {
  rpcResult?: { data: unknown; error: unknown }
  userRow?: MockRow | null
  readError?: unknown
  updateResult?: { data: { id: string; email_reenabled_at: string | null } | null; error: unknown }
}

function createMockClient(opts: MockClientOptions = {}) {
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = []
  const updates: Array<{
    table: string
    payload: Record<string, unknown>
    filters: Array<[string, string, unknown]>
  }> = []

  const client = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args })
      return opts.rpcResult ?? { data: null, error: null }
    },
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: opts.userRow ?? null,
            error: opts.readError ?? null
          })
        })
      }),
      update: (payload: Record<string, unknown>) => {
        const filters: Array<[string, string, unknown]> = []
        const entry = { table, payload, filters }
        updates.push(entry)
        const builder = {
          eq: (col: string, val: unknown) => {
            filters.push(['eq', col, val])
            return builder
          },
          is: (col: string, val: unknown) => {
            filters.push(['is', col, val])
            return builder
          },
          select: () => ({
            maybeSingle: async () =>
              opts.updateResult ?? {
                data: {
                  id: opts.userRow?.id ?? 'user-1',
                  email_reenabled_at: payload.email_reenabled_at as string
                },
                error: null
              }
          })
        }
        return builder
      }
    })
  }

  return { client: client as never, rpcCalls, updates }
}

describe('deleteInactiveSubscriptions', () => {
  test('returns deleted_count matching SQL RPC shape without bogus subscription_ids', async () => {
    const { client, rpcCalls } = createMockClient({
      rpcResult: { data: [{ deleted_count: 7 }], error: null }
    })

    const res = await deleteInactiveSubscriptions(client, null)
    expect(res).toEqual({ result: { deleted_count: 7 } })
    expect(rpcCalls).toEqual([
      { fn: 'delete_inactive_push_subscriptions', args: { p_subscription_ids: undefined } }
    ])
  })

  test('propagates RPC error', async () => {
    const rpcErr = new Error('db down')
    const { client } = createMockClient({ rpcResult: { data: null, error: rpcErr } })
    expect(await deleteInactiveSubscriptions(client, ['sub-1'])).toEqual({ error: rpcErr })
  })
})

describe('disableFailedSubscriptions', () => {
  test('maps array RPC row to disabled_count and subscription_ids', async () => {
    const { client } = createMockClient({
      rpcResult: { data: [{ disabled_count: 2, subscription_ids: ['a', 'b'] }], error: null }
    })
    expect(
      await disableFailedSubscriptions(client, {
        minFailures: 3,
        errorPattern: '%410%',
        subscriptionIds: ['a', 'b']
      })
    ).toEqual({ result: { disabled_count: 2, subscription_ids: ['a', 'b'] } })
  })
})

describe('unsuppressBouncedUser', () => {
  const fixedNow = new Date('2026-12-02T15:00:00.000Z')

  test('returns not_found when user does not exist', async () => {
    const { client, updates } = createMockClient({ userRow: null })
    expect(await unsuppressBouncedUser(client, 'u-missing', fixedNow)).toEqual({
      status: 'not_found'
    })
    expect(updates).toEqual([])
  })

  test('returns not_found when user is erased (deleted_at is set)', async () => {
    const { client, updates } = createMockClient({
      userRow: {
        id: 'u-erased',
        email: 'erased@example.com',
        deleted_at: '2026-11-01T00:00:00.000Z',
        notification_preferences: { email_enabled: false, email_bounce_info: { type: 'hard' } }
      }
    })
    expect(await unsuppressBouncedUser(client, 'u-erased', fixedNow)).toEqual({
      status: 'not_found'
    })
    expect(updates).toEqual([])
  })

  test('strips email_bounce_info, sets email_enabled=true, stamps email_reenabled_at, and preserves sibling prefs', async () => {
    const { client, updates } = createMockClient({
      userRow: {
        id: 'u-bounced',
        email: 'alice@example.com',
        deleted_at: null,
        notification_preferences: {
          email_enabled: false,
          email_frequency: 'weekly',
          email_mentions: true,
          email_reactions: false,
          email_bounce_info: { type: 'hard', reason: '550 5.1.1' }
        }
      }
    })

    const res = await unsuppressBouncedUser(client, 'u-bounced', fixedNow)
    expect(res).toEqual({
      status: 'ok',
      user_id: 'u-bounced',
      email_reenabled_at: '2026-12-02T15:00:00.000Z',
      cleared_bounce_info: true,
      previous_email_enabled: false,
      masked_email: 'a***@example.com'
    })

    expect(updates).toHaveLength(1)
    expect(updates[0].table).toBe('users')
    expect(updates[0].payload).toEqual({
      notification_preferences: {
        email_enabled: true,
        email_frequency: 'weekly',
        email_mentions: true,
        email_reactions: false
      },
      email_reenabled_at: '2026-12-02T15:00:00.000Z'
    })
    expect(updates[0].filters).toEqual([
      ['eq', 'id', 'u-bounced'],
      ['is', 'deleted_at', null]
    ])
  })

  test('returns not_found if concurrent erasure makes guarded update match 0 rows', async () => {
    const { client } = createMockClient({
      userRow: {
        id: 'u-race',
        email: 'race@example.com',
        deleted_at: null,
        notification_preferences: { email_enabled: false }
      },
      updateResult: { data: null, error: null }
    })

    expect(await unsuppressBouncedUser(client, 'u-race', fixedNow)).toEqual({
      status: 'not_found'
    })
  })

  test('returns error on read or update failure', async () => {
    const err = new Error('connection refused')
    const readFail = createMockClient({ readError: err })
    expect(await unsuppressBouncedUser(readFail.client, 'u-1', fixedNow)).toEqual({
      status: 'error',
      error: err
    })

    const writeFail = createMockClient({
      userRow: {
        id: 'u-1',
        email: 'a@b.co',
        deleted_at: null,
        notification_preferences: null
      },
      updateResult: { data: null, error: err }
    })
    expect(await unsuppressBouncedUser(writeFail.client, 'u-1', fixedNow)).toEqual({
      status: 'error',
      error: err
    })
  })
})
