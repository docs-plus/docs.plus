import { describe, expect, test } from 'bun:test'

import { getUserDetail } from '../../src/api/services/adminUsers.service'
import type { PrismaClient } from '../../src/generated/prisma/client'

interface BounceFilterCall {
  op: 'eq' | 'ilike'
  column: string
  value: string
}

function createMockSupabase(options: {
  userId: string
  email: string
  bounces?: Array<{
    id: string
    bounce_type: string
    provider: string | null
    reason: string | null
    created_at: string
  }>
}) {
  const bounceFilters: BounceFilterCall[] = []

  const client = {
    auth: {
      admin: {
        getUserById: async () => ({
          data: {
            user: {
              id: options.userId,
              email: options.email,
              created_at: '2026-01-01T00:00:00Z',
              app_metadata: { provider: 'email' },
              is_anonymous: false,
              email_confirmed_at: '2026-01-01T00:00:00Z',
              last_sign_in_at: '2026-12-01T00:00:00Z'
            }
          },
          error: null
        })
      }
    },
    from: (table: string) => {
      if (table === 'users') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: options.userId,
                  username: 'author',
                  email: options.email,
                  full_name: 'Prolific Author',
                  avatar_url: null,
                  avatar_updated_at: null,
                  status: 'ONLINE',
                  created_at: '2026-01-01T00:00:00Z',
                  online_at: '2026-12-01T00:00:00Z',
                  deleted_at: null,
                  notification_preferences: { email_enabled: true, email_frequency: 'daily' }
                },
                error: null
              })
            })
          })
        }
      }

      if (table === 'admin_users') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: null })
            })
          })
        }
      }

      if (table === 'push_subscriptions') {
        return {
          select: () => ({
            eq: () => ({
              order: () => ({
                limit: async () => ({ data: [], error: null })
              })
            })
          })
        }
      }

      if (table === 'workspace_members') {
        return {
          select: () => ({
            eq: () => ({
              limit: async () => ({ data: [], count: 3, error: null })
            })
          })
        }
      }

      if (table === 'email_bounces') {
        const query = {
          eq: (column: string, value: string) => {
            bounceFilters.push({ op: 'eq', column, value })
            return query
          },
          ilike: (column: string, value: string) => {
            bounceFilters.push({ op: 'ilike', column, value })
            return query
          },
          order: () => ({
            limit: async () => ({ data: options.bounces ?? [], error: null })
          })
        }
        return {
          select: () => query
        }
      }

      throw new Error(`Unexpected table query: ${table}`)
    }
  }

  return { supabase: client as never, bounceFilters }
}

describe('getUserDetail', () => {
  test('returns exact liveCount and trashedCount beyond the 25-row document preview cap', async () => {
    const userId = '11111111-1111-4111-8111-111111111111'
    const previewDocs = Array.from({ length: 25 }, (_, i) => ({
      id: i + 1,
      slug: `doc-${i + 1}`,
      documentId: `DOC-${i + 1}`,
      title: `Document ${i + 1}`,
      isPrivate: false,
      readOnly: false,
      versionCount: 2,
      headBytes: 512,
      updatedAt: new Date('2026-12-01T00:00:00Z'),
      deletedAt: i < 5 ? new Date('2026-12-02T00:00:00Z') : null
    }))

    const rawCalls: { sql: string; values: unknown[] }[] = []
    const prisma = {
      documentMetadata: {
        findMany: async () => previewDocs
      },
      $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        rawCalls.push({ sql: strings.join('?'), values })
        return [{ live_count: 42n, trashed_count: 11n }]
      }
    } as unknown as PrismaClient

    const { supabase } = createMockSupabase({ userId, email: 'author@example.com' })

    const detail = await getUserDetail(prisma, supabase, userId)

    expect(detail).not.toBeNull()
    expect(detail!.documents.items).toHaveLength(25)
    expect(detail!.documents.liveCount).toBe(42)
    expect(detail!.documents.trashedCount).toBe(11)
    expect(rawCalls).toHaveLength(1)
    expect(rawCalls[0].sql).toContain('COUNT(*) FILTER (WHERE "deletedAt" IS NULL)')
    expect(rawCalls[0].sql).toContain('COUNT(*) FILTER (WHERE "deletedAt" IS NOT NULL)')
    expect(rawCalls[0].values).toEqual([userId])
  })

  test('filters email_bounces with exact lowercase .eq instead of wildcard .ilike', async () => {
    const userId = '22222222-2222-4222-8222-222222222222'
    const wildcardEmail = 'Alice_100%@Example.COM'
    const bounceRow = {
      id: 'bounce-1',
      bounce_type: 'hard',
      provider: 'resend',
      reason: 'mailbox unavailable',
      created_at: '2026-12-05T00:00:00Z'
    }

    const prisma = {
      documentMetadata: {
        findMany: async () => []
      },
      $queryRaw: async () => [{ live_count: 0n, trashed_count: 0n }]
    } as unknown as PrismaClient

    const { supabase, bounceFilters } = createMockSupabase({
      userId,
      email: wildcardEmail,
      bounces: [bounceRow]
    })

    const detail = await getUserDetail(prisma, supabase, userId)

    expect(detail).not.toBeNull()
    expect(detail!.delivery.bounces).toEqual([bounceRow])
    expect(bounceFilters).toEqual([{ op: 'eq', column: 'email', value: 'alice_100%@example.com' }])
  })
})
