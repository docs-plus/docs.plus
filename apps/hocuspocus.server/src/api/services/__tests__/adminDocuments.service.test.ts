import { describe, expect, test } from 'bun:test'

import type { PrismaClient } from '../../../generated/prisma/client'
import { deleteDocument, getDocumentDeletionImpact, listDocuments } from '../adminDocuments.service'

const BASE_DOC = {
  id: 42,
  slug: 'quarterly-plan',
  documentId: 'DocId12345678901234',
  title: 'Quarterly Plan',
  description: 'Q4 roadmap',
  generalAccess: 'PUBLIC' as const,
  isPrivate: false,
  readOnly: false,
  createdAt: new Date('2026-11-01T00:00:00.000Z'),
  updatedAt: new Date('2026-12-01T00:00:00.000Z'),
  deletedAt: null,
  ownerId: 'owner-1',
  email: 'fallback@example.com',
  versionCount: 4,
  headBytes: 1024,
  totalVersionBytes: 4096n
}

describe('adminDocuments.service', () => {
  test('listDocuments enriches owners via parameterized supabase .from("users").in() and degrades when supabase is null', async () => {
    const inCalls: Array<{ table: string; select: string; col: string; values: string[] }> = []

    const prisma = {
      documentMetadata: {
        findMany: async () => [
          BASE_DOC,
          {
            ...BASE_DOC,
            id: 43,
            slug: 'second-pad',
            documentId: 'DocId22345678901234',
            ownerId: 'owner-2'
          }
        ],
        count: async () => 2
      }
    } as unknown as PrismaClient

    const supabase = {
      from: (table: string) => ({
        select: (select: string) => ({
          in: async (col: string, values: string[]) => {
            inCalls.push({ table, select, col, values })
            return {
              data: [
                {
                  id: 'owner-1',
                  username: 'alice',
                  email: 'alice@example.com',
                  avatar_url: 'https://cdn.example.com/a.png',
                  avatar_updated_at: '2026-12-01T00:00:00.000Z'
                },
                {
                  id: 'owner-2',
                  username: null,
                  email: 'bob@example.com',
                  avatar_url: null,
                  avatar_updated_at: null
                }
              ],
              error: null
            }
          }
        })
      }),
      rpc: async (fn: string) => {
        if (fn === 'admin_get_document_member_counts') {
          return { data: [{ document_id: BASE_DOC.documentId, member_count: 5 }], error: null }
        }
        return {
          data: [
            { document_slug: BASE_DOC.documentId.toLowerCase(), views_7d: 12, unique_users_7d: 4 }
          ],
          error: null
        }
      }
    } as unknown as Parameters<typeof listDocuments>[1]

    const result = await listDocuments(prisma, supabase, {
      page: 1,
      limit: 20,
      sortBy: 'updatedAt',
      sortDir: 'desc',
      search: '',
      status: 'live'
    })

    expect(inCalls).toEqual([
      {
        table: 'users',
        select: 'id, username, email, avatar_url, avatar_updated_at',
        col: 'id',
        values: ['owner-1', 'owner-2']
      }
    ])
    expect(result.data[0].ownerName).toBe('alice')
    expect(result.data[0].ownerAvatarUrl).toBe('https://cdn.example.com/a.png')
    expect(result.data[0].memberCount).toBe(5)
    expect(result.data[0].views7d).toBe(12)
    expect(result.data[1].ownerName).toBe('bob')

    const degraded = await listDocuments(prisma, null, {
      page: 1,
      limit: 20,
      sortBy: 'updatedAt',
      sortDir: 'desc',
      search: '',
      status: 'live'
    })
    expect(degraded.data[0].ownerName).toBeNull()
    expect(degraded.data[0].memberCount).toBe(0)
    expect(degraded.pagination).toEqual({ page: 1, limit: 20, total: 2, totalPages: 1 })
  })

  test('getDocumentDeletionImpact looks up owner via parameterized .eq().maybeSingle() and falls back to document email', async () => {
    const eqCalls: Array<{ table: string; select: string; col: string; value: unknown }> = []
    const untrustedOwnerId = 'owner-1&or=(id.neq.0)'

    const prisma = {
      documentMetadata: {
        findUnique: async () => ({ ...BASE_DOC, ownerId: untrustedOwnerId })
      }
    } as unknown as PrismaClient

    const supabase = {
      from: (table: string) => ({
        select: (select: string) => ({
          eq: (col: string, value: unknown) => {
            eqCalls.push({ table, select, col, value })
            return {
              maybeSingle: async () => ({
                data: { username: 'alice', email: 'alice@example.com' },
                error: null
              })
            }
          }
        })
      }),
      rpc: async () => ({
        data: {
          hasWorkspace: true,
          channels: 3,
          messages: 18,
          members: 4,
          mediaBytes: 2048,
          mediaObjects: 2
        },
        error: null
      })
    } as unknown as Parameters<typeof getDocumentDeletionImpact>[1]

    const impact = await getDocumentDeletionImpact(prisma, supabase, 42)
    expect(eqCalls).toEqual([
      { table: 'users', select: 'username, email', col: 'id', value: untrustedOwnerId }
    ])
    expect(impact?.owner).toEqual({ username: 'alice', email: 'alice@example.com' })
    expect(impact?.workspace).toEqual({
      id: BASE_DOC.documentId,
      channelCount: 3,
      messageCount: 18,
      memberCount: 4,
      mediaBytes: 2048,
      mediaObjects: 2
    })

    const noSupabase = await getDocumentDeletionImpact(prisma, null, 42)
    expect(noSupabase?.owner).toEqual({ username: null, email: 'fallback@example.com' })
    expect(noSupabase?.workspace).toBeNull()
  })

  test('deleteDocument returns not_found for missing row and mismatch without purging when confirmSlug differs', async () => {
    let txCalled = false
    const prisma = {
      documentMetadata: {
        findUnique: async ({ where }: { where: { id: number } }) =>
          where.id === 42
            ? {
                id: 42,
                slug: 'quarterly-plan',
                title: 'Quarterly Plan',
                documentId: BASE_DOC.documentId
              }
            : null
      },
      $transaction: async () => {
        txCalled = true
        throw new Error('purge must not run on mismatch')
      }
    } as unknown as PrismaClient

    expect(await deleteDocument(prisma, null, 999, 'quarterly-plan')).toEqual({
      status: 'not_found'
    })
    expect(await deleteDocument(prisma, null, 42, 'wrong-slug')).toEqual({
      status: 'mismatch'
    })
    expect(txCalled).toBe(false)
  })
})
