import { describe, expect, test } from 'bun:test'

import type { PrismaClient } from '../../../generated/prisma/client'
import type {
  AccountStore,
  AuthUser,
  ErasureTarget,
  GhostDeletionImpact,
  SoftDeleteOutcome,
  UnfinishedErasure
} from '../adminGhostAccounts.service'
import {
  cleanupAnonymousSessions,
  eraseAccounts,
  erasureFailureText,
  isUnfinishedErasure,
  resendGhostConfirmation,
  supabaseAccountStore
} from '../adminGhostAccounts.service'

const OLD = '2020-01-01T00:00:00.000Z'
// An unconfirmed email sign-up: a ghost at any age.
const ghostUser = (id: string, email?: string): AuthUser => ({
  id,
  email,
  created_at: OLD,
  app_metadata: {}
})
// Confirmed and signed in: never a ghost.
const activeUser = (id: string, email?: string): AuthUser => ({
  id,
  email,
  created_at: OLD,
  email_confirmed_at: OLD,
  last_sign_in_at: OLD,
  app_metadata: { provider: 'email' }
})

type Seed = {
  users?: AuthUser[]
  admins?: string[]
  impacts?: Record<string, GhostDeletionImpact>
  owned?: Record<string, number>
  soft?: Record<string, SoftDeleteOutcome>
  faults?: Partial<Record<keyof AccountStore, unknown>>
}

// The second adapter: in memory, with a journal of every call and a fault per method.
function fakeStore(seed: Seed = {}) {
  const calls: [keyof AccountStore, unknown][] = []
  const step = (method: keyof AccountStore, arg: unknown) => {
    calls.push([method, arg])
    if (seed.faults && method in seed.faults) throw seed.faults[method]
  }
  const store: AccountStore = {
    async readAuthUser(id) {
      step('readAuthUser', id)
      return seed.users?.find((u) => u.id === id) ?? null
    },
    async isAdmin(id) {
      step('isAdmin', id)
      return seed.admins?.includes(id) ?? false
    },
    async readImpact(id) {
      step('readImpact', id)
      return seed.impacts?.[id] ?? {}
    },
    async ownedDocumentCounts(ids) {
      step('ownedDocumentCounts', ids)
      return new Map(Object.entries(seed.owned ?? {}).filter(([id]) => ids.includes(id)))
    },
    async softDelete(targets) {
      step('softDelete', targets)
      return targets.map(({ id }) => seed.soft?.[id] ?? { id, status: 'ok' })
    },
    async hardDelete(target) {
      step('hardDelete', target)
    }
  }
  const called = (method: keyof AccountStore) => calls.filter(([m]) => m === method)
  return { store, calls, called }
}

const WRITES: (keyof AccountStore)[] = ['softDelete', 'hardDelete']

describe('eraseAccounts — owner request', () => {
  test('soft-deletes an active account with its email and never reads impact, counts or hard-deletes', async () => {
    const { store, called } = fakeStore({ users: [activeUser('a', 'Alice@Example.com')] })
    expect(await eraseAccounts(store, 'owner_request', ['a'])).toEqual([
      { id: 'a', status: 'soft_deleted', reason: undefined }
    ])
    expect(called('softDelete')).toEqual([
      ['softDelete', [{ id: 'a', email: 'Alice@Example.com' }]]
    ])
    expect(called('readImpact')).toEqual([])
    expect(called('ownedDocumentCounts')).toEqual([])
    expect(called('hardDelete')).toEqual([])
  })

  test('refuses an unknown id and an admin, and writes nothing', async () => {
    const { store, called } = fakeStore({ users: [activeUser('admin')], admins: ['admin'] })
    expect(await eraseAccounts(store, 'owner_request', ['gone', 'admin'])).toEqual([
      { id: 'gone', status: 'refused', reason: 'User not found' },
      { id: 'admin', status: 'refused', reason: 'User is an admin' }
    ])
    for (const m of WRITES) expect(called(m)).toEqual([])
  })
})

describe('eraseAccounts — ghost gate (#412)', () => {
  test('refuses an unknown id, a non-ghost and an admin, and writes nothing', async () => {
    const { store, called } = fakeStore({
      users: [activeUser('active'), ghostUser('admin')],
      admins: ['admin']
    })
    expect(await eraseAccounts(store, 'ghost', ['gone', 'active', 'admin'])).toEqual([
      { id: 'gone', status: 'refused', reason: 'User not found' },
      { id: 'active', status: 'refused', reason: 'User is no longer a ghost account' },
      { id: 'admin', status: 'refused', reason: 'User is an admin' }
    ])
    expect(called('isAdmin').map(([, id]) => id)).toEqual(['admin'])
    expect(called('readImpact')).toEqual([])
    expect(called('ownedDocumentCounts')).toEqual([])
    for (const m of WRITES) expect(called(m)).toEqual([])
  })

  test('a gate read fault is a failure carrying the thrown value, never a refusal', async () => {
    const fault = { message: 'admin read down' }
    const { store, called } = fakeStore({ users: [ghostUser('g')], faults: { isAdmin: fault } })
    const [o] = await eraseAccounts(store, 'ghost', ['g'])
    expect(o).toEqual({ id: 'g', status: 'failed', error: fault })
    expect(isUnfinishedErasure(o)).toBe(true)
    expect(erasureFailureText(o as UnfinishedErasure)).toBe('Unknown error')
    for (const m of WRITES) expect(called(m)).toEqual([])
  })

  test('every store call sees the lowercased id and preserves email on delete target', async () => {
    const id = 'ABCDEF00-0000-4000-8000-00000000000A'
    const lower = id.toLowerCase()
    const { store, calls } = fakeStore({ users: [ghostUser(lower, 'ghost@example.com')] })
    expect(await eraseAccounts(store, 'ghost', [id])).toEqual([
      { id: lower, status: 'hard_deleted' }
    ])
    for (const [method, arg] of calls) {
      if (method === 'hardDelete') {
        expect(arg).toEqual({ id: lower, email: 'ghost@example.com' })
      } else {
        expect([arg].flat()).toEqual([lower])
      }
    }
  })
})

describe('eraseAccounts — ghost soft or hard', () => {
  test('an owner of live documents is soft-deleted, ahead of the message reason', async () => {
    const { store } = fakeStore({
      users: [ghostUser('o')],
      owned: { o: 2 },
      impacts: { o: { has_blocking_messages: true, message_count: 9 } }
    })
    expect(await eraseAccounts(store, 'ghost', ['o'])).toEqual([
      {
        id: 'o',
        status: 'soft_deleted',
        reason: 'User owns 2 document(s) — soft-deleted + banned so they keep an owner'
      }
    ])
  })

  test('blocking messages give a soft delete; nothing blocking gives a hard delete', async () => {
    const { store, called } = fakeStore({
      users: [ghostUser('m', 'msg@example.com'), ghostUser('h', 'hard@example.com')],
      impacts: { m: { has_blocking_messages: true, message_count: 3 } }
    })
    expect(await eraseAccounts(store, 'ghost', ['m', 'h'])).toEqual([
      {
        id: 'm',
        status: 'soft_deleted',
        reason: 'User has 3 messages — soft-deleted + banned to preserve history'
      },
      { id: 'h', status: 'hard_deleted' }
    ])
    expect(called('softDelete')).toEqual([['softDelete', [{ id: 'm', email: 'msg@example.com' }]]])
    expect(called('hardDelete')).toEqual([['hardDelete', { id: 'h', email: 'hard@example.com' }]])
  })

  test('a count fault rejects the call before any write', async () => {
    const { store, called } = fakeStore({
      users: [ghostUser('g')],
      faults: { ownedDocumentCounts: new Error('db down') }
    })
    await expect(eraseAccounts(store, 'ghost', ['g'])).rejects.toThrow('db down')
    for (const m of WRITES) expect(called(m)).toEqual([])
  })
})

describe('eraseAccounts — batch outcomes', () => {
  test('refusals and faults first, then soft, then hard; duplicates kept; one count of all ids', async () => {
    const { store, called } = fakeStore({
      users: [ghostUser('h'), ghostUser('s'), ghostUser('f')],
      owned: { s: 1 }
    })
    // `f` fails its impact read only.
    const readImpact = store.readImpact.bind(store)
    store.readImpact = async (id) => {
      if (id === 'f') throw new Error('rpc down')
      return readImpact(id)
    }
    const outcomes = await eraseAccounts(store, 'ghost', ['h', 'gone', 's', 'f', 'h'], {
      batch: true
    })
    expect(outcomes.map((o) => `${o.id}:${o.status}`)).toEqual([
      'gone:refused',
      'f:failed',
      's:soft_deleted',
      'h:hard_deleted',
      'h:hard_deleted'
    ])
    expect(called('ownedDocumentCounts')).toEqual([
      ['ownedDocumentCounts', ['h', 'gone', 's', 'f', 'h']]
    ])
    expect(outcomes.filter(isUnfinishedErasure).map(erasureFailureText)).toEqual([
      'User not found',
      'rpc down'
    ])
  })

  // The bulk route always counted, so a count fault there answers 500 even with none admitted.
  test('a batch count fault rejects even when every id is refused', async () => {
    const { store, called } = fakeStore({ faults: { ownedDocumentCounts: new Error('db down') } })
    await expect(eraseAccounts(store, 'ghost', ['gone'], { batch: true })).rejects.toThrow(
      'db down'
    )
    for (const m of WRITES) expect(called(m)).toEqual([])
  })

  test('soft-delete results map to failed and incomplete with their texts', async () => {
    const { store } = fakeStore({
      users: [ghostUser('x'), ghostUser('y')],
      owned: { x: 1, y: 1 },
      soft: {
        x: { id: 'x', status: 'failed', error: 'row clear failed' },
        y: { id: 'y', status: 'incomplete', steps: ['ban', 'queued email removal'] }
      }
    })
    const failures = (await eraseAccounts(store, 'ghost', ['x', 'y'], { batch: true })).filter(
      isUnfinishedErasure
    )
    expect(failures.map(erasureFailureText)).toEqual([
      'row clear failed',
      'ban and queued email removal failed'
    ])
  })

  test('a hard-delete fault fails that id only', async () => {
    const { store } = fakeStore({ users: [ghostUser('a'), ghostUser('b')] })
    store.hardDelete = async ({ id }: ErasureTarget) => {
      if (id === 'a') throw new Error('auth down')
    }
    const outcomes = await eraseAccounts(store, 'ghost', ['a', 'b'], { batch: true })
    expect(outcomes.map((o) => `${o.id}:${o.status}`)).toEqual(['a:failed', 'b:hard_deleted'])
  })
})

describe('supabaseAccountStore — erasure hygiene (#856)', () => {
  function makeDeps(
    overrides: {
      workspaceMembersError?: { message: string } | null
      channelMembersError?: { message: string } | null
      mirrorGrantsError?: { message: string } | null
      grantsError?: Error
      favoritesError?: Error
      sentLogError?: Error
    } = {}
  ) {
    const events: string[] = []
    let groupByWhere: unknown
    let grantWhere: unknown
    let favoriteWhere: unknown
    let sentLogArgs: unknown
    let workspaceMembersFilter: {
      update?: Record<string, unknown>
      eq?: [string, unknown]
      is?: [string, unknown]
    } = {}
    let channelMembersFilter: {
      update?: Record<string, unknown>
      eq?: [string, unknown]
      is?: [string, unknown]
    } = {}

    const prisma = {
      documentMetadata: {
        groupBy: async (args: { where: unknown }) => {
          groupByWhere = args.where
          return [{ ownerId: 'u1', _count: { _all: 2 } }]
        }
      },
      documentGrant: {
        deleteMany: async (args: { where: unknown }) => {
          events.push('prisma:grants')
          grantWhere = args.where
          if (overrides.grantsError) throw overrides.grantsError
          return { count: 1 }
        }
      },
      documentFavorite: {
        deleteMany: async (args: { where: unknown }) => {
          events.push('prisma:favorites')
          favoriteWhere = args.where
          if (overrides.favoritesError) throw overrides.favoritesError
          return { count: 1 }
        }
      },
      emailSentLog: {
        updateMany: async (args: unknown) => {
          events.push('prisma:emailSentLog')
          sentLogArgs = args
          if (overrides.sentLogError) throw overrides.sentLogError
          return { count: 1 }
        }
      }
    } as unknown as PrismaClient

    const client = {
      storage: {
        from: () => ({
          list: async () => ({ data: [], error: null }),
          remove: async () => ({ error: null })
        })
      },
      auth: {
        admin: {
          updateUserById: async () => ({ error: null }),
          deleteUser: async (id: string) => {
            events.push(`auth:deleteUser:${id}`)
            return { error: null }
          }
        }
      },
      from: (table: string) => {
        if (table === 'document_access_grants') {
          return {
            delete: () => ({
              eq: async () => {
                events.push('supabase:document_access_grants')
                return { error: overrides.mirrorGrantsError ?? null }
              }
            })
          }
        }
        if (table === 'workspace_members') {
          return {
            update: (payload: Record<string, unknown>) => {
              workspaceMembersFilter.update = payload
              return {
                eq: (col: string, val: unknown) => {
                  workspaceMembersFilter.eq = [col, val]
                  return {
                    is: async (isCol: string, isVal: unknown) => {
                      workspaceMembersFilter.is = [isCol, isVal]
                      events.push('supabase:workspace_members')
                      return { error: overrides.workspaceMembersError ?? null }
                    }
                  }
                }
              }
            }
          }
        }
        if (table === 'channel_members') {
          return {
            update: (payload: Record<string, unknown>) => {
              channelMembersFilter.update = payload
              return {
                eq: (col: string, val: unknown) => {
                  channelMembersFilter.eq = [col, val]
                  return {
                    is: async (isCol: string, isVal: unknown) => {
                      channelMembersFilter.is = [isCol, isVal]
                      events.push('supabase:channel_members')
                      return { error: overrides.channelMembersError ?? null }
                    }
                  }
                }
              }
            }
          }
        }
        return {
          update: () => ({
            eq: () => ({
              is: async () => ({ error: null }),
              then: (resolve: (v: { error: null }) => void) => resolve({ error: null })
            })
          }),
          delete: () => ({
            eq: () => ({
              eq: async () => ({ error: null }),
              then: (resolve: (v: { error: null }) => void) => resolve({ error: null })
            })
          })
        }
      }
    } as unknown as Parameters<typeof supabaseAccountStore>[0]

    return {
      store: supabaseAccountStore(client, prisma),
      events,
      getGroupByWhere: () => groupByWhere,
      getGrantWhere: () => grantWhere,
      getFavoriteWhere: () => favoriteWhere,
      getSentLogArgs: () => sentLogArgs,
      getWorkspaceMembersFilter: () => workspaceMembersFilter,
      getChannelMembersFilter: () => channelMembersFilter
    }
  }

  test('ownedDocumentCounts includes trashed documents (no deletedAt filter)', async () => {
    const { store, getGroupByWhere } = makeDeps()
    const counts = await store.ownedDocumentCounts(['u1'])
    expect(counts.get('u1')).toBe(2)
    expect(getGroupByWhere()).toEqual({ ownerId: { in: ['u1'] } })
  })

  test('hardDelete removes grants, favorites, and scrubs EmailSentLog before auth.deleteUser, and aborts on error', async () => {
    const ok = makeDeps()
    await ok.store.hardDelete({ id: 'u1', email: 'Alice@Example.com' })
    expect(ok.events).toEqual([
      'supabase:document_access_grants',
      'prisma:grants',
      'prisma:favorites',
      'prisma:emailSentLog',
      'auth:deleteUser:u1'
    ])
    expect(ok.getGrantWhere()).toEqual({ userId: 'u1' })
    expect(ok.getFavoriteWhere()).toEqual({ userId: 'u1' })
    expect(ok.getSentLogArgs()).toEqual({
      where: { recipient: { equals: 'Alice@Example.com', mode: 'insensitive' } },
      data: { recipient: '<erased>' }
    })

    const noEmail = makeDeps()
    await noEmail.store.hardDelete({ id: 'u2', email: null })
    expect(noEmail.events).toEqual([
      'supabase:document_access_grants',
      'prisma:grants',
      'prisma:favorites',
      'auth:deleteUser:u2'
    ])

    const fail = makeDeps({ sentLogError: new Error('prisma down') })
    await expect(fail.store.hardDelete({ id: 'u3', email: 'a@b.test' })).rejects.toThrow(
      'prisma down'
    )
    expect(fail.events).toEqual([
      'supabase:document_access_grants',
      'prisma:grants',
      'prisma:favorites',
      'prisma:emailSentLog'
    ])
  })

  test('softDelete marks active workspace_members and channel_members left, removes grants mirror-first fail-closed, and reports step errors without aborting siblings', async () => {
    const ok = makeDeps()
    const [okRes] = await ok.store.softDelete([{ id: 'u1', email: 'Bob@Example.com' }])
    expect(okRes).toEqual({ id: 'u1', status: 'ok' })
    expect(ok.getWorkspaceMembersFilter().eq).toEqual(['member_id', 'u1'])
    expect(ok.getWorkspaceMembersFilter().is).toEqual(['left_at', null])
    expect(typeof ok.getWorkspaceMembersFilter().update?.left_at).toBe('string')
    expect(ok.getChannelMembersFilter().eq).toEqual(['member_id', 'u1'])
    expect(ok.getChannelMembersFilter().is).toEqual(['left_at', null])
    expect(typeof ok.getChannelMembersFilter().update?.left_at).toBe('string')
    expect(ok.events.indexOf('supabase:document_access_grants')).toBeLessThan(
      ok.events.indexOf('prisma:grants')
    )
    expect(ok.getGrantWhere()).toEqual({ userId: 'u1' })
    expect(ok.getFavoriteWhere()).toEqual({ userId: 'u1' })
    expect(ok.getSentLogArgs()).toEqual({
      where: { recipient: { equals: 'Bob@Example.com', mode: 'insensitive' } },
      data: { recipient: '<erased>' }
    })

    // Mirror grant failure skips Prisma grant delete (fail-closed) while sibling steps still run.
    const mirrorFail = makeDeps({
      workspaceMembersError: { message: 'wm failed' },
      channelMembersError: { message: 'cm failed' },
      mirrorGrantsError: { message: 'mirror grant failed' },
      favoritesError: new Error('fav failed'),
      sentLogError: new Error('log failed')
    })
    const [mirrorInc] = await mirrorFail.store.softDelete([{ id: 'u1', email: 'Bob@Example.com' }])
    expect(mirrorFail.events).not.toContain('prisma:grants')
    expect(mirrorInc).toEqual({
      id: 'u1',
      status: 'incomplete',
      steps: [
        'workspace membership cleanup',
        'channel membership cleanup',
        'mirrored grant removal',
        'favorite removal',
        'sent email log scrub'
      ]
    })

    // Prisma grant failure after successful mirror delete reports document grant removal.
    const prismaFail = makeDeps({ grantsError: new Error('grant failed') })
    const [prismaInc] = await prismaFail.store.softDelete([{ id: 'u1', email: 'Bob@Example.com' }])
    expect(prismaInc).toEqual({
      id: 'u1',
      status: 'incomplete',
      steps: ['document grant removal']
    })
  })
})

describe('resendGhostConfirmation', () => {
  type ResendMockOptions = {
    getUserById: () => Promise<{
      data: { user: AuthUser | null }
      error: { status?: number; message: string } | null
    }>
    resend?: (args: {
      type: string
      email: string
    }) => Promise<{ error: { message: string } | null }>
  }

  function makeAuthClient(opts: ResendMockOptions) {
    const resendCalls: Array<{ type: string; email: string }> = []
    const client = {
      auth: {
        admin: {
          getUserById: opts.getUserById
        },
        resend: async (args: { type: string; email: string }) => {
          resendCalls.push(args)
          return opts.resend ? opts.resend(args) : { error: null }
        }
      }
    } as unknown as Parameters<typeof resendGhostConfirmation>[0]
    return { client, resendCalls }
  }

  test('returns not_found on 404 error or missing user and never calls resend', async () => {
    const notFoundErr = makeAuthClient({
      getUserById: async () => ({
        data: { user: null },
        error: { status: 404, message: 'not found' }
      })
    })
    expect(await resendGhostConfirmation(notFoundErr.client, 'u-404')).toEqual({
      status: 'not_found'
    })
    expect(notFoundErr.resendCalls).toEqual([])

    const nullUser = makeAuthClient({
      getUserById: async () => ({ data: { user: null }, error: null })
    })
    expect(await resendGhostConfirmation(nullUser.client, 'u-null')).toEqual({
      status: 'not_found'
    })
    expect(nullUser.resendCalls).toEqual([])
  })

  test('throws on non-404 lookup error', async () => {
    const { client, resendCalls } = makeAuthClient({
      getUserById: async () => ({
        data: { user: null },
        error: { status: 500, message: 'auth outage' }
      })
    })
    await expect(resendGhostConfirmation(client, 'u-500')).rejects.toEqual({
      status: 500,
      message: 'auth outage'
    })
    expect(resendCalls).toEqual([])
  })

  test('returns not_pending for active user or user without email and never calls resend', async () => {
    const confirmed = makeAuthClient({
      getUserById: async () => ({ data: { user: activeUser('u-active', 'a@b.test') }, error: null })
    })
    expect(await resendGhostConfirmation(confirmed.client, 'u-active')).toEqual({
      status: 'not_pending'
    })
    expect(confirmed.resendCalls).toEqual([])

    const noEmail = makeAuthClient({
      getUserById: async () => ({ data: { user: ghostUser('u-no-email') }, error: null })
    })
    expect(await resendGhostConfirmation(noEmail.client, 'u-no-email')).toEqual({
      status: 'not_pending'
    })
    expect(noEmail.resendCalls).toEqual([])
  })

  test('resends signup confirmation and returns masked email with ghostType; throws on resend error', async () => {
    const recentUnconfirmed: AuthUser = {
      id: 'u-recent',
      email: 'alice@example.com',
      created_at: new Date().toISOString(),
      app_metadata: { provider: 'email' }
    }
    const ok = makeAuthClient({
      getUserById: async () => ({ data: { user: recentUnconfirmed }, error: null })
    })
    expect(await resendGhostConfirmation(ok.client, 'u-recent')).toEqual({
      status: 'sent',
      maskedEmail: 'a***@example.com',
      ghostType: 'unconfirmed_magic_link'
    })
    expect(ok.resendCalls).toEqual([{ type: 'signup', email: 'alice@example.com' }])

    const stale = makeAuthClient({
      getUserById: async () => ({
        data: { user: ghostUser('u-stale', 'bob@example.com') },
        error: null
      }),
      resend: async () => ({ error: { message: 'rate limited' } })
    })
    await expect(resendGhostConfirmation(stale.client, 'u-stale')).rejects.toEqual({
      message: 'rate limited'
    })
  })
})

describe('cleanupAnonymousSessions', () => {
  test('counts partial delete failures, clamps remaining at 0, and bypasses ghostDeleteRefusal', async () => {
    const deletedIds: string[] = []
    let touchedAdminUsers = false
    let touchedGetUserById = false

    const client = {
      rpc: async (_fn: string, args: { p_min_age_days: number; p_limit: number }) => {
        expect(args).toEqual({ p_min_age_days: 90, p_limit: 50 })
        return {
          data: [
            { user_id: 'anon-1', total_matching: 10 },
            { user_id: 'anon-2', total_matching: 10 },
            { user_id: 'anon-3', total_matching: 10 }
          ],
          error: null
        }
      },
      from: () => {
        touchedAdminUsers = true
        throw new Error('should not query tables')
      },
      auth: {
        admin: {
          getUserById: async () => {
            touchedGetUserById = true
            throw new Error('should not call getUserById')
          },
          deleteUser: async (id: string) => {
            deletedIds.push(id)
            if (id === 'anon-2') return { error: { message: 'delete failed' } }
            if (id === 'anon-3') throw new Error('network drop')
            return { error: null }
          }
        }
      }
    } as unknown as Parameters<typeof cleanupAnonymousSessions>[0]

    expect(await cleanupAnonymousSessions(client, 90)).toEqual({
      deleted: 1,
      failed: 2,
      remaining: 7
    })
    expect(deletedIds).toEqual(['anon-1', 'anon-2', 'anon-3'])
    expect(touchedAdminUsers).toBe(false)
    expect(touchedGetUserById).toBe(false)

    // Clamps remaining to 0 when totalMatching < ids.length.
    const clampedClient = {
      rpc: async () => ({
        data: [
          { user_id: 'anon-a', total_matching: 1 },
          { user_id: 'anon-b', total_matching: 1 }
        ],
        error: null
      }),
      auth: {
        admin: {
          deleteUser: async () => ({ error: null })
        }
      }
    } as unknown as Parameters<typeof cleanupAnonymousSessions>[0]

    expect(await cleanupAnonymousSessions(clampedClient, 30, 10)).toEqual({
      deleted: 2,
      failed: 0,
      remaining: 0
    })
  })
})
