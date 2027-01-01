import { describe, test, expect, beforeAll, beforeEach, afterEach, mock, spyOn } from 'bun:test'

// Null by default, so the membership read fails closed. The Private flip test sets
// a stub, because that write must reach the `document_access` mirror (#396).
let serviceRoleClient: unknown = null

// Drive requireUser/optionalUser through the real auth module + a stubbed anon
// client. Do NOT mock `lib/auth` itself — that sticky mock.module poisons later
// suites (e.g. auth.test.ts) in the same bun test process.
mock.module('../../src/lib/supabase', () => ({
  getAnonClient: () => ({ auth: { getUser: stubGetUser } }),
  getServiceRoleClient: () => serviceRoleClient
}))

import * as dns from 'node:dns/promises'
import { readdir } from 'fs/promises'
import path from 'path'
import { Hono } from 'hono'
import pino from 'pino'
import * as Y from 'yjs'
import {
  createDocumentsController,
  defaultDocumentsController
} from '../../src/api/controllers/documents.controller'
import { sendNewDocumentNotification } from '../../src/lib/email/newDocumentEmail'
import { getOwnerProfile } from '../../src/lib/profiles'
import {
  optionalPadReader,
  optionalUser,
  requireServiceRoleOrUser,
  requireUser
} from '../../src/api/middleware/auth'
import { createDocumentsRouter } from '../../src/api/routers/documents.router'
import { updateDocumentFlags } from '../../src/api/services/adminDocuments.service'
import * as documentPurgeService from '../../src/api/services/documentPurge.service'
import { getDocumentTitles, softDeleteDocument } from '../../src/api/services/documents.service'
import { searchDocuments } from '../../src/api/services/documentSearch.service'
import { config } from '../../src/config/env'
import { LARGE_DECODE_BYTES, largeDecodeGate } from '../../src/lib/largeDecodeGate'
import { setPadCardForgetter } from '../../src/lib/padLinkCards'
import { padSlugOfUrl } from '../../src/lib/slug'
import * as linkMetadata from '../../src/modules/link-metadata'
import {
  TestServer,
  createMockPrisma,
  createMockRedis,
  stubGetUser,
  useTempLocalStore
} from '../helpers/test-server'
import { createMemoryRedis } from '../helpers/memory-redis'
import {
  validDocument,
  invalidDocument,
  documentUpdate,
  mockDocumentMetadata,
  mockDocumentsList,
  createTestFile
} from '../fixtures/documents'

describe('Documents API', () => {
  let testServer: TestServer
  let app: Hono
  let mockPrisma: any
  const purgeCalls: documentPurgeService.PurgeDocumentOptions[] = []
  let purgeSpy: ReturnType<typeof spyOn> | undefined
  const queuedTrashPurges: Array<{ ownerId: string; ids?: string[] }> = []
  let enqueueTrashPurgeError: Error | null = null

  beforeAll(() => {
    app = new Hono()
    mockPrisma = createMockPrisma()

    app.use('*', async (c, next) => {
      c.set('prisma', mockPrisma)
      c.set('redis', createMockRedis())
      await next()
    })

    // Omit duplicateRateLimit here: the default export wires the live Redis limiter
    // (10 / 15 min), which trips 429 on back-to-back check:ci runs against local Redis.
    // Rate-limit enforcement is covered in tests/unit/middleware.test.ts.
    app.route(
      '/api/documents',
      createDocumentsRouter({
        controller: createDocumentsController({
          notifyNewDocument: sendNewDocumentNotification,
          getOwnerProfile,
          enqueueTrashPurge: async (job) => {
            if (enqueueTrashPurgeError) throw enqueueTrashPurgeError
            queuedTrashPurges.push(job)
          },
          largeDecodeWaitMs: 25
        }),
        optionalUser,
        optionalPadReader,
        requireUser,
        requireServiceRoleOrUser
      })
    )
    testServer = new TestServer(app)
  })

  beforeEach(() => {
    mockPrisma = createMockPrisma()
    purgeCalls.length = 0
    purgeSpy = spyOn(documentPurgeService, 'purgeDocumentFootprint').mockImplementation(
      async (_prisma, _supabase, opts) => {
        purgeCalls.push(opts)
        return { purged: 1 }
      }
    )
    queuedTrashPurges.length = 0
    enqueueTrashPurgeError = null
    serviceRoleClient = null
  })

  afterEach(() => {
    purgeSpy?.mockRestore()
    serviceRoleClient = null
  })

  describe('GET /api/documents', () => {
    test('should list all documents', async () => {
      mockPrisma.documentMetadata.findMany = async () => mockDocumentsList
      mockPrisma.documentMetadata.count = async () => mockDocumentsList.length

      const response = await testServer.get('/api/documents')
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(data.data).toHaveProperty('docs')
      expect(data.data).toHaveProperty('total')
      expect(Array.isArray(data.data.docs)).toBe(true)
    })

    test('should support pagination', async () => {
      const response = await testServer.get('/api/documents?limit=10&offset=0')
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
    })

    test('should support search by title', async () => {
      const response = await testServer.get('/api/documents?title=test')
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
    })

    test('should support search by keywords', async () => {
      const response = await testServer.get('/api/documents?keywords=test')
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
    })

    test('should support search by description', async () => {
      const response = await testServer.get('/api/documents?description=example')
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
    })

    test('handles literal % in search query without URIError and returns empty for punctuation-only queries', async () => {
      let queryCalls = 0
      mockPrisma.documentMetadata.findMany = async () => {
        queryCalls += 1
        return []
      }
      mockPrisma.documentMetadata.count = async () => 0

      // `%25` decodes to literal `%` in Hono; a second decodeURIComponent crashed with 500.
      const percentRes = await testServer.get('/api/documents?title=100%25')
      expect(percentRes.status).toBe(200)
      expect(queryCalls).toBe(1)

      // Punctuation-only search yields zero tokens and short-circuits without querying Prisma.
      const punctRes = await testServer.get('/api/documents?title=+++')
      const punctData = await punctRes.json()
      expect(punctRes.status).toBe(200)
      expect(punctData.data).toEqual({ docs: [], total: 0 })
      expect(queryCalls).toBe(1)
    })

    test('should return empty array when no documents found', async () => {
      mockPrisma.documentMetadata.findMany = async () => []
      mockPrisma.documentMetadata.count = async () => 0

      const response = await testServer.get('/api/documents')
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(data.data.docs).toHaveLength(0)
      expect(data.data.total).toBe(0)
    })

    test('should reject ownerId filter without auth', async () => {
      const response = await testServer.get(
        '/api/documents?ownerId=123e4567-e89b-12d3-a456-426614174000'
      )
      const data = await response.json()

      expect(response.status).toBe(401)
      expect(data.success).toBe(false)
      expect(data.error).toHaveProperty('code', 'UNAUTHORIZED')
    })

    test('should reject ownerId that does not match the token subject', async () => {
      // valid-test-token → sub 'user-123'; a UUID ownerId can never equal it.
      const response = await testServer.get(
        '/api/documents?ownerId=123e4567-e89b-12d3-a456-426614174000',
        { token: 'valid-test-token' }
      )
      const data = await response.json()

      expect(response.status).toBe(403)
      expect(data.success).toBe(false)
      expect(data.error).toHaveProperty('code', 'FORBIDDEN')
    })

    test('maps each sort key to the allowlisted Prisma orderBy', async () => {
      const cases: Array<[string, Record<string, string>]> = [
        ['updatedAt_desc', { updatedAt: 'desc' }],
        ['createdAt_desc', { createdAt: 'desc' }],
        ['title_asc', { title: 'asc' }],
        ['title_desc', { title: 'desc' }]
      ]

      for (const [sort, expected] of cases) {
        let captured: any
        mockPrisma.documentMetadata.findMany = async (args: any) => {
          captured = args
          return []
        }
        mockPrisma.documentMetadata.count = async () => 0

        const response = await testServer.get(`/api/documents?sort=${sort}`)
        expect(response.status).toBe(200)
        expect(captured.orderBy).toEqual(expected)
      }
    })

    test('lastOpenedAt_desc sorts only the owner live list; other calls fall back', async () => {
      let captured: { orderBy?: unknown } | undefined
      mockPrisma.documentMetadata.findMany = async (args: { orderBy?: unknown }) => {
        captured = args
        return []
      }
      mockPrisma.documentMetadata.count = async () => 0

      const response = await testServer.get('/api/documents?sort=lastOpenedAt_desc')
      expect(response.status).toBe(200)
      expect(captured?.orderBy).toEqual({ updatedAt: 'desc' })

      const base = { sort: 'lastOpenedAt_desc' as const, limit: 10, offset: 0 }
      await searchDocuments(mockPrisma, { ...base, requesterId: 'user-456' })
      expect(captured?.orderBy).toEqual({ updatedAt: 'desc' })

      await searchDocuments(mockPrisma, { ...base, requesterId: 'user-456', ownerId: 'user-123' })
      expect(captured?.orderBy).toEqual({ updatedAt: 'desc' })
    })

    test('defaults to updatedAt_desc when sort is omitted', async () => {
      let captured: any
      mockPrisma.documentMetadata.findMany = async (args: any) => {
        captured = args
        return []
      }

      const response = await testServer.get('/api/documents')
      expect(response.status).toBe(200)
      expect(captured.orderBy).toEqual({ updatedAt: 'desc' })
    })

    test('anon fleet list without ownerId clamps out private rows', async () => {
      let captured: any
      mockPrisma.documentMetadata.findMany = async (args: any) => {
        captured = args
        return []
      }

      const response = await testServer.get('/api/documents')
      expect(response.status).toBe(200)
      // Both the page query and its count must exclude private rows so `total`
      // neither leaks private counts nor over-runs Load more.
      expect(captured.where).toMatchObject({ isPrivate: false })
      // Soft-deleted rows are invisible in the list branch until the reaper purges them.
      expect(captured.where.deletedAt).toBeNull()
    })

    test('anon title search clamps out private rows', async () => {
      let captured: any
      mockPrisma.documentMetadata.findMany = async (args: any) => {
        captured = args
        return []
      }

      const response = await testServer.get('/api/documents?title=secret-handbook')
      expect(response.status).toBe(200)
      expect(captured.where.isPrivate).toBe(false)
      // Soft-deleted rows are also excluded from the search branch.
      expect(captured.where.deletedAt).toBeNull()
    })

    test('trash list requires authentication', async () => {
      const response = await testServer.get('/api/documents?deleted=true')
      const data = await response.json()

      expect(response.status).toBe(401)
      expect(data.error).toHaveProperty('code', 'UNAUTHORIZED')
    })

    test('trash list returns only the caller-owned soft-deleted docs, newest tombstone first', async () => {
      let captured: any
      mockPrisma.documentMetadata.findMany = async (args: any) => {
        captured = args
        return []
      }
      mockPrisma.documentMetadata.count = async () => 0

      const response = await testServer.get('/api/documents?deleted=true', {
        token: 'valid-test-token'
      })
      expect(response.status).toBe(200)
      // Owner-scoped to the token subject (never a client-supplied ownerId) and
      // inverted to deletedAt-NOT-null, ordered by newest tombstone first.
      expect(captured.where.ownerId).toBe('user-123')
      expect(captured.where.deletedAt).toEqual({ not: null })
      expect(captured.orderBy).toEqual({ deletedAt: 'desc' })
    })
  })

  describe('GET /api/documents?scope', () => {
    // A small in-memory Prisma over the where shapes the scoped list writes. Comparisons
    // follow SQL: `{ not: x }` and `{ in }` are never true on NULL, which is the trap.
    type Row = Record<string, any> & {
      favorites: { userId: string }[]
      grants: { userId: string; role: string; revokedAt: Date | null; expiresAt: Date | null }[]
    }

    const matches = (row: Record<string, any>, where: any): boolean =>
      Object.entries(where ?? {}).every(([key, cond]: [string, any]) => {
        if (key === 'AND') return cond.every((w: any) => matches(row, w))
        if (key === 'OR') return cond.some((w: any) => matches(row, w))
        if (key === 'NOT')
          return Array.isArray(cond) ? !cond.some((w: any) => matches(row, w)) : !matches(row, cond)
        if (key === 'favorites' && cond.some)
          return row.favorites.some((f: any) => matches(f, cond.some))
        if (key === 'favorites' && cond.none)
          return !row.favorites.some((f: any) => matches(f, cond.none))
        if (key === 'grants' && cond.some)
          return (row.grants ?? []).some((g: any) => matches(g, cond.some))
        if (key === 'grants' && cond.none)
          return !(row.grants ?? []).some((g: any) => matches(g, cond.none))
        const value = row[key]
        if (cond === null || typeof cond !== 'object') return value === cond
        if ('in' in cond) return value != null && cond.in.includes(value)
        if ('gt' in cond) return value != null && value > cond.gt
        if ('not' in cond)
          return cond.not === null ? value != null : value != null && value !== cond.not
        if ('contains' in cond) return typeof value === 'string' && value.includes(cond.contains)
        if ('search' in cond) return typeof value === 'string' && value.includes(cond.search)
        throw new Error(`Unsupported filter on ${key}`)
      })

    const compare = (orderBy: any) => (a: Row, b: Row) => {
      for (const term of [orderBy].flat()) {
        const [field, spec] = Object.entries(term)[0] as [string, any]
        if (typeof spec === 'object' && '_count' in spec) throw new Error('Unexpected count order')
        const dir = typeof spec === 'string' ? spec : spec.sort
        const [av, bv] = [a[field], b[field]]
        if (av === bv) continue
        if (av == null) return 1
        if (bv == null) return -1
        return (av < bv ? -1 : 1) * (dir === 'desc' ? -1 : 1)
      }
      return 0
    }

    const project = (row: Row, select: any) =>
      Object.fromEntries(
        Object.entries(select).flatMap(([key, on]: [string, any]) =>
          key === 'favorites'
            ? [[key, row.favorites.filter((f) => matches(f, on.where))]]
            : key === 'grants'
              ? [
                  [
                    key,
                    (row.grants ?? [])
                      .filter((g) => matches(g, on.where))
                      .slice(0, on.take ?? undefined)
                  ]
                ]
              : on
                ? [[key, row[key]]]
                : []
        )
      )

    const fakePrisma = (rows: Row[]) =>
      ({
        ...createMockPrisma(),
        documentMetadata: {
          count: async ({ where }: any) => rows.filter((r) => matches(r, where)).length,
          findMany: async ({ where, orderBy, select, skip = 0, take }: any) =>
            rows
              .filter((r) => matches(r, where))
              .sort(compare(orderBy))
              .slice(skip, skip + take)
              .map((r) => project(r, select))
        }
      }) as any

    const day = (n: number) => new Date(Date.UTC(2026, 8, n))
    const row = (slug: string, fields: Partial<Row> = {}): Row => ({
      id: 0,
      slug,
      title: slug,
      description: '',
      documentId: `id-${slug}`,
      keywords: '',
      ownerId: null,
      readOnly: false,
      isPrivate: false,
      createdAt: day(1),
      updatedAt: day(1),
      deletedAt: null,
      lastOpenedAt: null,
      preview: { heading: null, lines: [] },
      generalAccess: 'edit',
      favorites: [],
      grants: [],
      ...fields
    })

    const ME = 'user-123'
    const OTHER = 'user-456'
    const rows: Row[] = [
      row('own-opened', {
        ownerId: ME,
        title: 'Garden notes',
        updatedAt: day(2),
        lastOpenedAt: day(20)
      }),
      row('own-private', { ownerId: ME, isPrivate: true, updatedAt: day(3) }),
      row('own-fav', { ownerId: ME, updatedAt: day(4), favorites: [{ userId: ME }] }),
      row('own-deleted', { ownerId: ME, deletedAt: day(5) }),
      // The owner's star and open stamp: neither may pin, sort or show for the caller.
      row('other-public', {
        ownerId: OTHER,
        title: 'Budget',
        updatedAt: day(9),
        lastOpenedAt: day(29),
        favorites: [{ userId: OTHER }]
      }),
      row('other-private', { ownerId: OTHER, title: 'Garden secret', isPrivate: true }),
      row('other-deleted', { ownerId: OTHER, deletedAt: day(6) }),
      row('ownerless', { title: 'Garden plan', updatedAt: day(8) }),
      row('ownerless-private', { isPrivate: true }),
      row('stranger', { ownerId: OTHER })
    ]
    const memberOf = [
      'own-opened',
      'other-public',
      'other-private',
      'other-deleted',
      'ownerless',
      'ownerless-private'
    ].map((slug) => `id-${slug}`)

    const list = (scope: 'all' | 'joined', extra: Record<string, unknown> = {}) =>
      searchDocuments(fakePrisma(rows), {
        requesterId: ME,
        membership: { scope, documentIds: memberOf },
        limit: 100,
        offset: 0,
        ...extra
      })
    const slugs = (result: { docs: { slug: string }[] }) => result.docs.map((d) => d.slug)

    test('all lists owned rows plus public live memberships, never private or deleted ones', async () => {
      for (const sort of ['updatedAt_desc', 'lastOpenedAt_desc', 'title_asc'] as const) {
        const result = await list('all', { sort })
        expect(slugs(result).sort()).toEqual(
          ['other-public', 'own-fav', 'own-opened', 'own-private', 'ownerless'].sort()
        )
        expect(result.total).toBe(5)
      }
    })

    test('joined keeps ownerless rows and drops owned, private and deleted ones', async () => {
      const result = await list('joined')
      expect(slugs(result)).toEqual(['other-public', 'ownerless'])
      expect(result.total).toBe(2)
    })

    test('search composes with the scope instead of replacing it', async () => {
      expect(slugs(await list('joined', { title: 'Garden' }))).toEqual(['ownerless'])
      const all = await list('all', { title: 'Garden' })
      expect(slugs(all).sort()).toEqual(['own-opened', 'ownerless'])
      expect(all.total).toBe(2)
    })

    test('search keeps vowel signs and joiners, but not a lone emoji mark', async () => {
      const titled = [
        row('hindi', { ownerId: ME, title: 'बैठक' }),
        row('persian', { ownerId: ME, title: 'می\u200cشود' }),
        row('thai-rice', { ownerId: ME, title: 'ข้าว' }),
        row('thai-news', { ownerId: ME, title: 'ข่าว' }),
        row('thai-white', { ownerId: ME, title: 'ขาว' }),
        row('latin', { ownerId: ME, title: 'love' })
      ]
      const find = async (title: string) =>
        slugs(
          await searchDocuments(fakePrisma(titled), {
            ownerId: ME,
            requesterId: ME,
            title,
            limit: 10,
            offset: 0
          })
        )
      expect(await find('बैठक')).toEqual(['hindi'])
      expect(await find('می\u200cشود')).toEqual(['persian'])
      expect(await find('ข้าว')).toEqual(['thai-rice'])
      expect(await find('\u2764\uFE0F love')).toEqual(['latin'])
    })

    test("pins only the caller's favorites and strips owner fields from non-owned rows", async () => {
      const result = await list('all')
      expect(slugs(result)).toEqual([
        'own-fav',
        'other-public',
        'ownerless',
        'own-private',
        'own-opened'
      ])
      const bySlug = Object.fromEntries(result.docs.map((d: any) => [d.slug, d]))
      expect(bySlug['own-fav']).toMatchObject({ isOwner: true, isFavorite: true })
      expect(bySlug['own-opened'].lastOpenedAt).toEqual(day(20))
      for (const slug of ['other-public', 'ownerless']) {
        expect(bySlug[slug].isOwner).toBe(false)
        expect(bySlug[slug]).not.toHaveProperty('isFavorite')
        expect(bySlug[slug]).not.toHaveProperty('lastOpenedAt')
      }
    })

    test('Last opened sorts a non-owned row as never opened', async () => {
      const result = await list('all', { sort: 'lastOpenedAt_desc' })
      expect(slugs(result)).toEqual([
        'own-fav',
        'own-opened',
        'other-public',
        'ownerless',
        'own-private'
      ])
    })

    test('offset pages walk the tiers without gaps or repeats', async () => {
      const whole = slugs(await list('all', { sort: 'lastOpenedAt_desc' }))
      const paged: string[] = []
      for (let offset = 0; offset < whole.length; offset += 2) {
        paged.push(...slugs(await list('all', { sort: 'lastOpenedAt_desc', limit: 2, offset })))
      }
      expect(paged).toEqual(whole)
    })

    test('scope requires a token', async () => {
      const response = await testServer.get('/api/documents?scope=all')
      expect(response.status).toBe(401)
    })

    test('scope cannot be combined with Trash', async () => {
      const response = await testServer.get('/api/documents?scope=joined&deleted=true', {
        token: 'valid-test-token'
      })
      expect(response.status).toBe(400)
    })

    test('fails closed with 503 when membership cannot be read', async () => {
      let listed = false
      mockPrisma.documentMetadata.findMany = async () => {
        listed = true
        return []
      }
      // The suite's service-role client is null, so the membership read fails.
      const response = await testServer.get('/api/documents?scope=all', {
        token: 'valid-test-token'
      })
      const data = await response.json()
      expect(response.status).toBe(503)
      expect(data.error).toHaveProperty('code', 'SERVICE_UNAVAILABLE')
      expect(listed).toBe(false)
    })

    test('scope=owned is the owner live list of the token subject', async () => {
      const { count, findMany } = fakePrisma(rows).documentMetadata
      Object.assign(mockPrisma.documentMetadata, { count, findMany })
      const response = await testServer.get('/api/documents?scope=owned', {
        token: 'valid-test-token'
      })
      expect(response.status).toBe(200)
      const { data } = await response.json()
      expect(slugs(data)).toEqual(['own-fav', 'own-private', 'own-opened'])
      expect(data.total).toBe(3)
    })

    test('scope=shared lists active non-owner grants without touching joined-membership RPC', async () => {
      const sharedRows: Row[] = [
        row('shared-invite-only', {
          ownerId: OTHER,
          generalAccess: 'invite',
          isPrivate: true,
          lastOpenedAt: day(25),
          grants: [{ userId: ME, role: 'edit', revokedAt: null, expiresAt: null }]
        }),
        row('shared-revoked', {
          ownerId: OTHER,
          generalAccess: 'invite',
          isPrivate: true,
          grants: [{ userId: ME, role: 'view', revokedAt: day(5), expiresAt: null }]
        })
      ]
      const { count, findMany } = fakePrisma(sharedRows).documentMetadata
      Object.assign(mockPrisma.documentMetadata, { count, findMany })

      // Service-role client is null, proving scope=shared does not depend on joined-doc RPC.
      const response = await testServer.get('/api/documents?scope=shared', {
        token: 'valid-test-token'
      })
      expect(response.status).toBe(200)
      const { data } = await response.json()
      expect(slugs(data)).toEqual(['shared-invite-only'])
      expect(data.docs[0]).toMatchObject({
        myRole: 'edit',
        generalAccess: 'invite',
        isFavorite: false,
        ownerDisplay: null
      })
      expect(data.docs[0]).not.toHaveProperty('lastOpenedAt')
    })

    test("the owner live list pins only the caller's own favorites", async () => {
      // ME's star sits on the oldest row and OTHER's on the newest, so a plain sort fails.
      // The two dates disagree on the rest, so each sort has its own order.
      const owned = [
        row('mine-starred', { ownerId: ME, updatedAt: day(2), favorites: [{ userId: ME }] }),
        row('other-starred', {
          ownerId: ME,
          updatedAt: day(9),
          lastOpenedAt: day(9),
          favorites: [{ userId: OTHER }]
        }),
        row('plain', { ownerId: ME, updatedAt: day(5), lastOpenedAt: day(20) })
      ]
      const cases = [
        ['updatedAt_desc', ['mine-starred', 'other-starred', 'plain']],
        ['lastOpenedAt_desc', ['mine-starred', 'plain', 'other-starred']]
      ] as const
      for (const [sort, expected] of cases) {
        const result = await searchDocuments(fakePrisma(owned), {
          ownerId: ME,
          requesterId: ME,
          sort,
          limit: 10,
          offset: 0
        })
        expect(slugs(result)).toEqual([...expected])
        expect(result.total).toBe(3)
        const bySlug = Object.fromEntries(result.docs.map((d: any) => [d.slug, d]))
        expect(bySlug['mine-starred'].isFavorite).toBe(true)
        expect(bySlug['other-starred'].isFavorite).toBe(false)
      }
    })

    test('Trash and the fleet keep a plain order with no Favorite pin', async () => {
      // ME's star sits on the older row, so a pin would put it first.
      const listed = [
        row('starred', {
          ownerId: ME,
          updatedAt: day(2),
          deletedAt: day(3),
          favorites: [{ userId: ME }]
        }),
        row('plain', { ownerId: ME, updatedAt: day(8), deletedAt: day(7) })
      ]
      const trash = await searchDocuments(fakePrisma(listed), {
        ownerId: ME,
        requesterId: ME,
        deleted: true,
        limit: 10,
        offset: 0
      })
      expect(slugs(trash)).toEqual(['plain', 'starred'])
      expect(trash.docs[0]).not.toHaveProperty('isFavorite')

      const live = listed.map((r) => ({ ...r, deletedAt: null }))
      const fleet = await searchDocuments(fakePrisma(live), {
        requesterId: ME,
        limit: 10,
        offset: 0
      })
      expect(slugs(fleet)).toEqual(['plain', 'starred'])
    })
  })

  describe('GET /api/documents/titles', () => {
    const matchesWhere = (row: Record<string, any>, where: any): boolean =>
      Object.entries(where ?? {}).every(([key, cond]: [string, any]) => {
        if (key === 'OR') return cond.some((branch: any) => matchesWhere(row, branch))
        const value = row[key]
        if (cond === null || typeof cond !== 'object') return value === cond
        if ('in' in cond) return value != null && cond.in.includes(value)
        if ('gt' in cond) return value != null && value > cond.gt
        if ('some' in cond) {
          return Array.isArray(value) && value.some((item) => matchesWhere(item, cond.some))
        }
        throw new Error(`Unsupported filter on ${key}`)
      })

    test('requires authentication and never falls through to /:docName', async () => {
      let slugLookups = 0
      let batchLookups = 0
      mockPrisma.documentMetadata.findUnique = async () => {
        slugLookups += 1
        return null
      }
      mockPrisma.documentMetadata.findMany = async () => {
        batchLookups += 1
        return []
      }

      for (const [path, headers] of [
        ['/api/documents/titles', {}],
        ['/api/documents/titles?ids=doc-1', {}],
        ['/api/documents/titles?ids=doc-1', { Authorization: 'Bearer invalid-token' }]
      ] as const) {
        const response = await testServer.get(path, headers)
        const body = await response.json()
        expect(response.status).toBe(401)
        expect(body.success).toBe(false)
        expect(body.error).toHaveProperty('code', 'UNAUTHORIZED')
      }

      expect(slugLookups).toBe(0)
      expect(batchLookups).toBe(0)
    })

    test('returns public and own private live titles, deduplicates ids, and omits other private or trashed docs', async () => {
      const deletedAt = new Date('2026-01-01T00:00:00.000Z')
      const table = [
        {
          documentId: 'pub-1',
          title: 'Public Plan',
          slug: 'public-plan',
          isPrivate: false,
          ownerId: 'user-456',
          deletedAt: null
        },
        {
          documentId: 'pub-null-title',
          title: null,
          slug: 'untitled-pad',
          isPrivate: false,
          ownerId: null,
          deletedAt: null
        },
        {
          documentId: 'own-priv',
          title: 'My Secret',
          slug: 'my-secret',
          isPrivate: true,
          ownerId: 'user-123',
          deletedAt: null
        },
        {
          documentId: 'other-priv',
          title: 'Other Secret',
          slug: 'other-secret',
          isPrivate: true,
          ownerId: 'user-456',
          deletedAt: null
        },
        {
          documentId: 'ownerless-priv',
          title: 'Orphan Secret',
          slug: 'orphan-secret',
          isPrivate: true,
          ownerId: null,
          deletedAt: null
        },
        {
          documentId: 'own-trashed',
          title: 'Deleted Own',
          slug: 'deleted-own',
          isPrivate: false,
          ownerId: 'user-123',
          deletedAt
        },
        {
          documentId: 'pub-trashed',
          title: 'Deleted Public',
          slug: 'deleted-public',
          isPrivate: false,
          ownerId: 'user-456',
          deletedAt
        }
      ]

      let slugLookups = 0
      let captured: any
      mockPrisma.documentMetadata.findUnique = async () => {
        slugLookups += 1
        return null
      }
      mockPrisma.documentMetadata.findMany = async (args: any) => {
        captured = args
        return table
          .filter((row) => matchesWhere(row, args.where))
          .map((row) =>
            Object.fromEntries(
              Object.entries(args.select)
                .filter(([, selected]) => Boolean(selected))
                .map(([field]) => [field, (row as Record<string, unknown>)[field]])
            )
          )
      }

      const idsParam = [
        'pub-1',
        'pub-null-title',
        'own-priv',
        'other-priv',
        'ownerless-priv',
        'own-trashed',
        'pub-trashed',
        'missing-doc',
        'pub-1'
      ].join(',')

      const response = await testServer.get(`/api/documents/titles?ids=${idsParam}`, {
        token: 'valid-test-token'
      })
      const body = await response.json()

      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('private, no-store')
      expect(slugLookups).toBe(0)
      expect(captured).toMatchObject({
        where: {
          documentId: {
            in: [
              'pub-1',
              'pub-null-title',
              'own-priv',
              'other-priv',
              'ownerless-priv',
              'own-trashed',
              'pub-trashed',
              'missing-doc'
            ]
          },
          deletedAt: null,
          OR: [
            { isPrivate: false },
            { ownerId: 'user-123' },
            {
              grants: {
                some: {
                  userId: 'user-123',
                  revokedAt: null
                }
              }
            }
          ]
        },
        select: {
          documentId: true,
          title: true,
          slug: true
        }
      })
      expect(body).toEqual({
        success: true,
        data: {
          'pub-1': { title: 'Public Plan', slug: 'public-plan' },
          'pub-null-title': { title: null, slug: 'untitled-pad' },
          'own-priv': { title: 'My Secret', slug: 'my-secret' }
        }
      })
    })

    test('restricts anonymous callers to public documents only', async () => {
      let captured: any
      const prisma = {
        documentMetadata: {
          findMany: async (args: any) => {
            captured = args
            return [{ documentId: 'pub-1', title: 'Public Plan', slug: 'public-plan' }]
          }
        }
      } as any

      const result = await getDocumentTitles(prisma, ['pub-1', 'own-priv'], 'user-123', true)

      expect(captured.where).toEqual({
        documentId: { in: ['pub-1', 'own-priv'] },
        deletedAt: null,
        isPrivate: false
      })
      expect(result).toEqual({
        'pub-1': { title: 'Public Plan', slug: 'public-plan' }
      })
    })

    test('rejects missing, empty, malformed, and >50 unique ids with 400 VALIDATION_ERROR', async () => {
      let batchLookups = 0
      mockPrisma.documentMetadata.findMany = async () => {
        batchLookups += 1
        return []
      }

      const fiftyOneIds = Array.from({ length: 51 }, (_, i) => `doc-${i + 1}`).join(',')
      const invalidPaths = [
        '/api/documents/titles',
        '/api/documents/titles?ids=',
        '/api/documents/titles?ids=,,,',
        '/api/documents/titles?ids=valid-id,../bad',
        `/api/documents/titles?ids=${fiftyOneIds}`
      ]

      for (const path of invalidPaths) {
        const response = await testServer.get(path, { token: 'valid-test-token' })
        const body = await response.json()
        expect(response.status).toBe(400)
        expect(body.success).toBe(false)
        expect(body.error).toHaveProperty('code', 'VALIDATION_ERROR')
      }

      expect(batchLookups).toBe(0)

      // 50 unique ids plus one duplicate stays inside the 50-id cap after deduplication.
      const fiftyUniquePlusDup = [
        ...Array.from({ length: 50 }, (_, i) => `doc-${i + 1}`),
        'doc-1'
      ].join(',')
      let receivedIds: string[] = []
      mockPrisma.documentMetadata.findMany = async (args: any) => {
        receivedIds = args.where.documentId.in
        return []
      }

      const okRes = await testServer.get(`/api/documents/titles?ids=${fiftyUniquePlusDup}`, {
        token: 'valid-test-token'
      })
      expect(okRes.status).toBe(200)
      expect(receivedIds).toHaveLength(50)
    })
  })

  describe('GET /api/documents/:slug', () => {
    test('should get document by slug when exists', async () => {
      mockPrisma.documentMetadata.findUnique = async () => mockDocumentMetadata

      const response = await testServer.get('/api/documents/test-document')
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(data.data).toHaveProperty('slug')
      expect(data.data).toHaveProperty('title')
    })

    test('private doc, no token → 403 sign-in-required', async () => {
      mockPrisma.documentMetadata.findUnique = async () => ({
        ...mockDocumentMetadata,
        isPrivate: true,
        ownerId: 'user-123'
      })

      const response = await testServer.get('/api/documents/secret-doc')
      const data = await response.json()

      expect(response.status).toBe(403)
      expect(data.success).toBe(false)
      expect(data.error).toHaveProperty('code', 'FORBIDDEN')
      expect(data.access).toBe('sign-in-required')
    })

    test('private doc, signed-in non-owner → 403 denied', async () => {
      mockPrisma.documentMetadata.findUnique = async () => ({
        ...mockDocumentMetadata,
        isPrivate: true,
        ownerId: 'someone-else'
      })

      const response = await testServer.get('/api/documents/secret-doc', {
        token: 'valid-test-token'
      })
      const data = await response.json()

      expect(response.status).toBe(403)
      expect(data.success).toBe(false)
      expect(data.access).toBe('denied')
    })

    test('private doc, owner → 200 full metadata', async () => {
      mockPrisma.documentMetadata.findUnique = async () => ({
        ...mockDocumentMetadata,
        isPrivate: true,
        ownerId: 'user-123'
      })

      const response = await testServer.get('/api/documents/secret-doc', {
        token: 'valid-test-token'
      })
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(data.data).toHaveProperty('slug')
      expect(data.data.isPrivate).toBe(true)
    })

    test('should return draft document when not found', async () => {
      mockPrisma.documentMetadata.findUnique = async () => null

      const response = await testServer.get('/api/documents/non-existent')
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(data.data).toHaveProperty('slug')
      expect(data.data.slug).toBe('non-existent')
    })

    test('should handle slug with special characters', async () => {
      const response = await testServer.get('/api/documents/test-doc-123')
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
    })

    test('should decode JWT token when provided', async () => {
      mockPrisma.documentMetadata.findUnique = async () => mockDocumentMetadata

      const response = await testServer.get('/api/documents/test-document?userId=user123', {
        token:
          'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'
      })
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
    })

    test('should handle invalid JWT token gracefully', async () => {
      mockPrisma.documentMetadata.findUnique = async () => mockDocumentMetadata

      const response = await testServer.get('/api/documents/test-document?userId=user123', {
        token: 'invalid-token'
      })
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
    })

    test('should handle database error when fetching document', async () => {
      mockPrisma.documentMetadata.findUnique = async () => {
        throw new Error('Database error')
      }

      // `bun run check:ci` passes NODE_ENV=development down, and development
      // shows the raw text. Pin the production mask that this case asserts.
      const originalNodeEnv = process.env.NODE_ENV
      process.env.NODE_ENV = 'production'
      let response: Response
      try {
        response = await testServer.get('/api/documents/test-document')
      } finally {
        process.env.NODE_ENV = originalNodeEnv
      }
      const data = await response.json()

      // Errors flow through getErrorResponse: a raw throw is mapped to a
      // DatabaseError (statusCode 500) with a lowercase `error` envelope.
      expect(response.status).toBe(500)
      expect(data.success).toBe(false)
      expect(data.error).toHaveProperty('code', 'DATABASE_ERROR')
      expect(data.error.message).toBe('Internal server error')
    })
  })

  describe('POST /api/documents', () => {
    // `requireUser` runs before validation, and this harness has no live Supabase to mint
    // a verified user, so these tests assert the 401 auth gate and not the create path.
    test('should reject creation without authentication', async () => {
      mockPrisma.documentMetadata.create = async (data: any) => ({
        id: 1,
        ...data.data,
        createdAt: new Date(),
        updatedAt: new Date()
      })

      const response = await testServer.post('/api/documents', validDocument)
      const data = await response.json()

      expect(response.status).toBe(401)
      expect(data.success).toBe(false)
      expect(data.error).toHaveProperty('code', 'UNAUTHORIZED')
    })

    test('should reject with an invalid token', async () => {
      const response = await testServer.post('/api/documents', validDocument, {
        Authorization: 'Bearer invalid-token'
      })
      const data = await response.json()

      expect(response.status).toBe(401)
      expect(data.success).toBe(false)
      expect(data.error).toHaveProperty('code', 'UNAUTHORIZED')
    })

    test('auth gate runs before body validation', async () => {
      // Missing required fields would fail zod, but the auth gate fires first,
      // so the response is 401 (auth), not 400 (validation).
      const response = await testServer.post('/api/documents', invalidDocument)
      const data = await response.json()

      expect(response.status).toBe(401)
      expect(data.error).toHaveProperty('code', 'UNAUTHORIZED')
    })
  })

  describe('POST /api/documents with service-role content', () => {
    // Read the effective key rather than a literal: a developer shell that
    // exports a real one wins over the test preload's default.
    const SERVICE_AUTH = { Authorization: `Bearer ${config.supabase.serviceRoleKey}` }
    const titleContent = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Seeded' }] }
      ]
    }

    test('a user JWT presenting content is forbidden and writes nothing', async () => {
      let created = false
      mockPrisma.documentMetadata.create = async () => {
        created = true
        return {}
      }

      const response = await testServer.post(
        '/api/documents',
        { ...validDocument, content: titleContent },
        { token: 'valid-test-token' }
      )
      const data = await response.json()

      expect(response.status).toBe(403)
      expect(data.error).toHaveProperty('code', 'FORBIDDEN')
      expect(created).toBe(false)
    })

    test('a user JWT presenting ownerId is forbidden', async () => {
      const response = await testServer.post(
        '/api/documents',
        { ...validDocument, ownerId: 'someone-else' },
        { token: 'valid-test-token' }
      )

      expect(response.status).toBe(403)
    })

    test('service role writes metadata and version 1 in one transaction', async () => {
      let metaCreate: any
      let docsCreate: any
      let transactions = 0
      const originalTransaction = mockPrisma.$transaction
      mockPrisma.$transaction = async (arg: any) => {
        transactions += 1
        return originalTransaction(arg)
      }
      mockPrisma.documentMetadata.create = async (args: any) => {
        metaCreate = args
        return { id: 1, ...args.data, createdAt: new Date() }
      }
      mockPrisma.documents.create = async (args: any) => {
        docsCreate = args
        return { id: 1, ...args.data }
      }

      const response = await testServer.post(
        '/api/documents',
        { ...validDocument, content: titleContent, ownerId: 'owner-abc' },
        SERVICE_AUTH
      )
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(transactions).toBe(1)
      expect(data.data.documentId).toMatch(/^[0-9A-Za-z]{19}$/)
      expect(metaCreate.data.ownerId).toBe('owner-abc')
      expect(docsCreate.data.version).toBe(1)
      expect(docsCreate.data.documentId).toBe(metaCreate.data.documentId)
      expect(docsCreate.data.data.byteLength).toBeGreaterThan(0)
    })

    test('invalid content is 422 and never creates the metadata row', async () => {
      let created = false
      mockPrisma.documentMetadata.create = async () => {
        created = true
        return {}
      }

      const response = await testServer.post(
        '/api/documents',
        {
          ...validDocument,
          content: {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'no title' }] }]
          }
        },
        SERVICE_AUTH
      )
      const data = await response.json()

      expect(response.status).toBe(422)
      expect(data.error).toHaveProperty('code', 'UNPROCESSABLE_ENTITY')
      expect(created).toBe(false)
    })

    test('an over-cap body is 413 before either row is written', async () => {
      let metaCreated = false
      let docCreated = false
      mockPrisma.documentMetadata.create = async () => {
        metaCreated = true
        return {}
      }
      mockPrisma.documents.create = async () => {
        docCreated = true
        return {}
      }

      const response = await testServer.post(
        '/api/documents',
        {
          ...validDocument,
          content: {
            type: 'doc',
            content: [
              {
                type: 'heading',
                attrs: { level: 1 },
                content: [{ type: 'text', text: 'x'.repeat(5 * 1024 * 1024 + 1024) }]
              }
            ]
          }
        },
        SERVICE_AUTH
      )
      const data = await response.json()

      expect(response.status).toBe(413)
      expect(data.error).toHaveProperty('code', 'PAYLOAD_TOO_LARGE')
      expect(metaCreated).toBe(false)
      expect(docCreated).toBe(false)
    })

    test('a taken slug conflicts rather than being silently renamed', async () => {
      mockPrisma.documentMetadata.create = async () => {
        throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' })
      }

      const response = await testServer.post(
        '/api/documents',
        { ...validDocument, content: titleContent },
        SERVICE_AUTH
      )
      const data = await response.json()

      expect(response.status).toBe(409)
      expect(data.error).toHaveProperty('code', 'CONFLICT')
    })

    test('service role without content keeps the plain create path and honours ownerId', async () => {
      let metaCreate: any
      let docCreated = false
      mockPrisma.documentMetadata.create = async (args: any) => {
        metaCreate = args
        return { id: 1, ...args.data }
      }
      mockPrisma.documents.create = async () => {
        docCreated = true
        return {}
      }

      const response = await testServer.post(
        '/api/documents',
        { ...validDocument, ownerId: 'owner-xyz' },
        SERVICE_AUTH
      )

      expect(response.status).toBe(200)
      expect(metaCreate.data.ownerId).toBe('owner-xyz')
      expect(docCreated).toBe(false)
    })
  })

  describe('PUT /api/documents/:docId', () => {
    test('should update document with valid data', async () => {
      mockPrisma.documentMetadata.upsert = async (data: any) => ({
        id: 1,
        documentId: 'abc123',
        ...data.update,
        createdAt: new Date(),
        updatedAt: new Date()
      })

      const response = await testServer.put('/api/documents/abc123', documentUpdate)
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(data.data).toHaveProperty('documentId')
    })

    test('should handle partial updates', async () => {
      mockPrisma.documentMetadata.upsert = async (data: any) => ({
        id: 1,
        documentId: 'abc123',
        ...data.update
      })

      const response = await testServer.put('/api/documents/abc123', {
        title: 'Only Title Updated'
      })
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
    })

    test('rejects a readOnly change on a signed-out create with 400', async () => {
      let upserted = 0
      mockPrisma.documentMetadata.upsert = async () => {
        upserted += 1
        return { id: 1, documentId: 'abc123', readOnly: false }
      }

      const response = await testServer.put('/api/documents/abc123', {
        readOnly: true
      })
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.success).toBe(false)
      expect(data.error).toHaveProperty('code', 'VALIDATION_ERROR')
      expect(upserted).toBe(0)
    })

    test('prevents an anonymous Supabase session from claiming ownerId or setting locks on create', async () => {
      const anonPrisma = createMockPrisma() as any
      let createdArgs: any
      let writes = 0
      anonPrisma.documentMetadata.findUnique = async () => null
      anonPrisma.documentMetadata.create = async (args: any) => {
        writes += 1
        createdArgs = args.data
        return {
          id: 1,
          documentId: 'anon-doc-1',
          slug: args.data.slug,
          title: args.data.title,
          description: '',
          keywords: '',
          ownerId: args.data.ownerId,
          readOnly: false,
          isPrivate: false
        }
      }
      anonPrisma.documentMetadata.update = async () => {
        writes += 1
        return {}
      }

      const anonApp = new Hono()
      anonApp.use('*', async (c, next) => {
        c.set('prisma', anonPrisma)
        c.set('redis', createMockRedis())
        await next()
      })
      const anonOptionalUser = async (c: any, next: any) => {
        c.set('user', { sub: 'anon-user-99', is_anonymous: true })
        c.set('userId', 'anon-user-99')
        await next()
      }
      anonApp.route(
        '/api/documents',
        createDocumentsRouter({
          controller: defaultDocumentsController,
          optionalUser: anonOptionalUser,
          optionalPadReader: anonOptionalUser,
          requireUser,
          requireServiceRoleOrUser
        })
      )
      const anonServer = new TestServer(anonApp)

      const lockedRes = await anonServer.put('/api/documents/anon-doc-1', {
        title: 'Anon Draft',
        isPrivate: true,
        readOnly: true
      })
      const lockedData = await lockedRes.json()
      expect(lockedRes.status).toBe(400)
      expect(lockedData.error).toHaveProperty('code', 'VALIDATION_ERROR')
      expect(writes).toBe(0)

      const openRes = await anonServer.put('/api/documents/anon-doc-1', {
        title: 'Anon Draft'
      })
      const openData = await openRes.json()
      expect(openRes.status).toBe(200)
      expect(openData.success).toBe(true)
      expect(createdArgs.ownerId).toBeNull()
      expect(createdArgs).not.toHaveProperty('readOnly')
      expect(createdArgs).not.toHaveProperty('isPrivate')
    })

    // Without the owner refusal, anyone could retitle a document someone owns.
    test('refuses a metadata change on an owned document from anyone but its owner', async () => {
      mockPrisma.documentMetadata.findUnique = async () => ({
        ownerId: 'user-123',
        readOnly: false,
        isPrivate: false,
        deletedAt: null,
        title: 'Owned'
      })
      let upserted = 0
      mockPrisma.documentMetadata.upsert = async () => {
        upserted++
        return {}
      }

      for (const headers of [{}, { token: 'other-user-token' }]) {
        const response = await testServer.put('/api/documents/abc123', { title: 'Taken' }, headers)
        const data = await response.json()

        expect(response.status).toBe(403)
        expect(data.error).toHaveProperty('code', 'FORBIDDEN')
      }
      expect(upserted).toBe(0)
    })

    // Locking an ownerless row seals it against everyone, with nobody able to undo it.
    test('rejects a lock change on an open document with 400, signed out or signed in', async () => {
      mockPrisma.documentMetadata.findUnique = async () => ({
        ownerId: null,
        readOnly: false,
        isPrivate: false,
        deletedAt: null,
        title: 'Open'
      })
      let upserted = 0
      mockPrisma.documentMetadata.upsert = async () => {
        upserted += 1
        return { id: 1, documentId: 'abc123', ownerId: null, readOnly: false, isPrivate: false }
      }

      const cases = [
        [{ readOnly: true }, {}],
        [{ isPrivate: true }, {}],
        [{ readOnly: true }, { token: 'valid-test-token' }],
        [{ isPrivate: true }, { token: 'valid-test-token' }]
      ] as const
      for (const [body, headers] of cases) {
        const response = await testServer.put('/api/documents/abc123', body, headers)
        const data = await response.json()
        expect(response.status).toBe(400)
        expect(data.error).toHaveProperty('code', 'VALIDATION_ERROR')
      }

      expect(upserted).toBe(0)
    })

    test('should update isPrivate flag and clear readOnly when owner', async () => {
      serviceRoleClient = {
        from: () => ({ upsert: async () => ({ error: null }) })
      }
      mockPrisma.documentMetadata.findUnique = async () => ({
        ownerId: 'user-123',
        readOnly: true,
        isPrivate: false
      })
      let capturedUpdate: any
      mockPrisma.documentMetadata.update = async (args: any) => {
        capturedUpdate = args.data
        return {
          id: 1,
          documentId: 'abc123',
          ownerId: 'user-123',
          isPrivate: args.data.isPrivate,
          readOnly: args.data.readOnly,
          keywords: ''
        }
      }

      const response = await testServer.put(
        '/api/documents/abc123',
        { isPrivate: true },
        { token: 'valid-test-token' }
      )
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(data.data.isPrivate).toBe(true)
      expect(data.data.readOnly).toBe(false)
      expect(capturedUpdate).toMatchObject({ isPrivate: true, readOnly: false })
    })

    test('writes document_access mirror with general_access edit when legacy readOnly false widens a view document', async () => {
      const mirrorWrites: Array<{ table: string; payload: Record<string, unknown> }> = []
      serviceRoleClient = {
        from: (table: string) => ({
          upsert: async (payload: Record<string, unknown>) => {
            mirrorWrites.push({ table, payload })
            return { error: null }
          }
        })
      }
      mockPrisma.documentMetadata.findUnique = async () => ({
        ownerId: 'user-123',
        generalAccess: 'view',
        readOnly: true,
        isPrivate: false,
        deletedAt: null,
        title: 'Spec'
      })
      let capturedUpdate: any
      mockPrisma.documentMetadata.update = async (args: any) => {
        capturedUpdate = args.data
        return {
          id: 1,
          documentId: 'abc123',
          ownerId: 'user-123',
          generalAccess: args.data.generalAccess,
          isPrivate: false,
          readOnly: args.data.readOnly,
          keywords: ''
        }
      }

      const response = await testServer.put(
        '/api/documents/abc123',
        { readOnly: false },
        { token: 'valid-test-token' }
      )
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(capturedUpdate).toMatchObject({ generalAccess: 'edit', readOnly: false })
      expect(mirrorWrites).toHaveLength(1)
      expect(mirrorWrites[0]?.table).toBe('document_access')
      expect(mirrorWrites[0]?.payload).toMatchObject({
        document_id: 'abc123',
        general_access: 'edit',
        is_private: false,
        owner_id: 'user-123',
        is_deleted: false
      })
    })

    test('mirrors edit -> comment fail-closed before Postgres and mirrors new readOnly doc as comment (not edit)', async () => {
      const events: string[] = []
      const mirrorWrites: Array<Record<string, unknown>> = []
      serviceRoleClient = {
        from: (table: string) => ({
          upsert: async (payload: Record<string, unknown>) => {
            events.push(`mirror:${table}:${payload.general_access}`)
            mirrorWrites.push(payload)
            return { error: null }
          }
        })
      }

      // Existing public edit doc narrowed via legacy readOnly: true must mirror 'comment' BEFORE Prisma.
      mockPrisma.documentMetadata.findUnique = async () => ({
        slug: 'edit-doc',
        ownerId: 'user-123',
        generalAccess: 'edit',
        readOnly: false,
        isPrivate: false,
        deletedAt: null,
        title: 'Edit Doc'
      })
      mockPrisma.documentMetadata.update = async (args: any) => {
        events.push(`prisma:upsert:${args.data.generalAccess}`)
        return {
          id: 1,
          documentId: 'edit-doc-1',
          slug: 'edit-doc',
          ownerId: 'user-123',
          generalAccess: args.data.generalAccess,
          isPrivate: false,
          readOnly: true,
          keywords: ''
        }
      }

      const narrowRes = await testServer.put(
        '/api/documents/edit-doc-1',
        { readOnly: true },
        { token: 'valid-test-token' }
      )
      expect(narrowRes.status).toBe(200)
      expect(events).toEqual(['mirror:document_access:comment', 'prisma:upsert:comment'])

      // Brand-new doc created with readOnly: true must mirror 'comment' fail-closed, never 'edit'.
      events.length = 0
      mirrorWrites.length = 0
      mockPrisma.documentMetadata.findUnique = async () => null
      mockPrisma.documentMetadata.create = async (args: any) => {
        events.push(`prisma:create:${args.data.generalAccess}`)
        return {
          id: 2,
          documentId: 'new-ro-doc',
          slug: args.data.slug,
          ownerId: 'user-123',
          generalAccess: args.data.generalAccess,
          isPrivate: false,
          readOnly: true,
          keywords: ''
        }
      }

      const createRoRes = await testServer.put(
        '/api/documents/new-ro-doc',
        { title: 'Read Only New', readOnly: true },
        { token: 'valid-test-token' }
      )
      expect(createRoRes.status).toBe(200)
      expect(events).toEqual(['mirror:document_access:comment', 'prisma:create:comment'])
      expect(mirrorWrites).toHaveLength(1)
      expect(mirrorWrites[0]).toMatchObject({ general_access: 'comment', is_private: false })
    })

    test('legacy isPrivate: true syncs existing active grants before mirror and preserves kept grantees', async () => {
      const events: string[] = []
      const syncedGrantBatches: unknown[] = []
      const GRANTEE_ID = '22222222-2222-4222-8222-222222222222'
      serviceRoleClient = {
        from: (table: string) => ({
          upsert: async (payload: unknown) => {
            events.push(`mirror:${table}`)
            if (table === 'document_access_grants') syncedGrantBatches.push(payload)
            return { error: null }
          },
          select: () => ({
            eq: () => ({
              order: () => ({
                range: async () => ({ data: [], error: null })
              }),
              is: () => ({
                order: () => ({
                  range: async () => ({ data: [], error: null })
                })
              })
            })
          })
        })
      }
      mockPrisma.documentMetadata.findUnique = async () => ({
        slug: 'shared-doc',
        ownerId: 'user-123',
        generalAccess: 'edit',
        readOnly: false,
        isPrivate: false,
        deletedAt: null,
        title: 'Shared Doc'
      })
      mockPrisma.documentGrant.findMany = async () => [
        { userId: GRANTEE_ID, role: 'edit', expiresAt: null }
      ]
      mockPrisma.documentMetadata.update = async (args: any) => {
        events.push('prisma:upsert')
        return {
          id: 1,
          documentId: 'legacy-priv-1',
          slug: 'shared-doc',
          ownerId: 'user-123',
          generalAccess: args.data.generalAccess,
          isPrivate: true,
          readOnly: false,
          keywords: ''
        }
      }

      const res = await testServer.put(
        '/api/documents/legacy-priv-1',
        { isPrivate: true },
        { token: 'valid-test-token' }
      )
      expect(res.status).toBe(200)
      expect(events).toEqual([
        'mirror:document_access_grants',
        'mirror:document_access',
        'prisma:upsert'
      ])
      expect(syncedGrantBatches).toEqual([
        [{ document_id: 'legacy-priv-1', user_id: GRANTEE_ID, role: 'edit', expires_at: null }]
      ])
    })

    test('admin updateDocumentFlags handles idempotent isPrivate: true retry and empty no-op without throwing', async () => {
      const mirrorCalls: Array<{ table: string; payload: unknown }> = []
      const rawSqlQueries: string[] = []
      const updatedAt = new Date('2026-12-01T00:00:00.000Z')
      serviceRoleClient = {
        from: (table: string) => ({
          upsert: async (payload: unknown) => {
            mirrorCalls.push({ table, payload })
            return { error: null }
          }
        })
      }

      mockPrisma.documentMetadata.findUnique = async () => ({
        id: 42,
        documentId: 'admin-doc-42',
        slug: 'admin-doc',
        title: 'Admin Doc',
        generalAccess: 'invite',
        isPrivate: true,
        readOnly: false,
        ownerId: 'user-123',
        deletedAt: null,
        updatedAt
      })
      mockPrisma.$executeRaw = async (strings: TemplateStringsArray) => {
        const sql = strings.join('?')
        if (sql.includes('UPDATE "DocumentMetadata"')) rawSqlQueries.push(sql)
        return 0
      }

      // Idempotent isPrivate: true retry repairs the Supabase mirror and returns sound result without SQL UPDATE.
      const retryRes = await updateDocumentFlags(mockPrisma, 42, { isPrivate: true })
      expect(retryRes).toEqual({
        status: 'ok',
        before: { generalAccess: 'invite', isPrivate: true, readOnly: false },
        document: {
          id: 42,
          docId: 'admin-doc',
          title: 'Admin Doc',
          generalAccess: 'invite',
          isPrivate: true,
          readOnly: false,
          updatedAt
        }
      })
      expect(rawSqlQueries).toEqual([])
      expect(mirrorCalls.some((c) => c.table === 'document_access')).toBe(true)

      // Empty updateData {} also returns sound result without crashing or touching DB/mirror.
      mirrorCalls.length = 0
      mockPrisma.documentMetadata.findUnique = async () => ({
        id: 42,
        documentId: 'admin-doc-42',
        slug: 'admin-doc',
        title: 'Admin Doc',
        generalAccess: 'edit',
        isPrivate: false,
        readOnly: false,
        ownerId: 'user-123',
        deletedAt: null,
        updatedAt
      })
      const noopRes = await updateDocumentFlags(mockPrisma, 42, {})
      expect(noopRes).toEqual({
        status: 'ok',
        before: { generalAccess: 'edit', isPrivate: false, readOnly: false },
        document: {
          id: 42,
          docId: 'admin-doc',
          title: 'Admin Doc',
          generalAccess: 'edit',
          isPrivate: false,
          readOnly: false,
          updatedAt
        }
      })
      expect(rawSqlQueries).toEqual([])
      expect(mirrorCalls).toEqual([])
    })

    test('should fail with invalid data types', async () => {
      const response = await testServer.put('/api/documents/abc123', {
        readOnly: 'not-a-boolean' // Should be boolean
      })

      expect(response.status).toBe(400)
    })

    test('should handle database error when updating document', async () => {
      mockPrisma.documentMetadata.create = async () => {
        throw new Error('Database update error')
      }
      mockPrisma.documentMetadata.update = async () => {
        throw new Error('Database update error')
      }

      const response = await testServer.put('/api/documents/abc123', documentUpdate)
      const data = await response.json()

      // A raw throw maps to DatabaseError (500) with the lowercase `error` envelope.
      expect(response.status).toBe(500)
      expect(data.success).toBe(false)
      expect(data.error).toHaveProperty('code', 'DATABASE_ERROR')
    })

    test('should create document if not exists during update (upsert)', async () => {
      mockPrisma.documentMetadata.upsert = async (data: any) => ({
        id: 1,
        documentId: 'new-doc-id',
        slug: data.create.slug,
        title: data.create.title,
        description: data.create.description || '',
        keywords: data.create.keywords || '',
        readOnly: false,
        createdAt: new Date(),
        updatedAt: new Date()
      })

      const response = await testServer.put('/api/documents/new-doc-id', {
        title: 'Brand New Document',
        description: 'Created via upsert'
      })
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(data.data.title).toBe('Brand New Document')
      expect(data.data).toHaveProperty('slug')
    })

    test('should return 404 and create nothing for a purged document id', async () => {
      mockPrisma.documentPurgeTombstone.findUnique = async () => ({ documentId: 'purged-doc' })
      let upserted = false
      mockPrisma.documentMetadata.upsert = async () => {
        upserted = true
        return {}
      }

      const response = await testServer.put('/api/documents/purged-doc', { title: 'Revived' })

      expect(response.status).toBe(404)
      expect(upserted).toBe(false)
    })
  })

  describe('DELETE /api/documents/:documentId (soft-delete)', () => {
    test('rejects delete without authentication', async () => {
      const response = await testServer.delete('/api/documents/abc123')
      const data = await response.json()

      expect(response.status).toBe(401)
      expect(data.error).toHaveProperty('code', 'UNAUTHORIZED')
    })

    test('non-owner delete is forbidden and never writes', async () => {
      mockPrisma.documentMetadata.findUnique = async () => ({ ownerId: 'someone-else' })
      let updated = false
      mockPrisma.documentMetadata.update = async () => {
        updated = true
        return {}
      }

      const response = await testServer.delete('/api/documents/abc123', {
        token: 'valid-test-token'
      })
      const data = await response.json()

      expect(response.status).toBe(403)
      expect(data.error).toHaveProperty('code', 'FORBIDDEN')
      expect(updated).toBe(false)
    })

    test('ownerless doc delete is forbidden and never writes', async () => {
      mockPrisma.documentMetadata.findUnique = async () => ({ ownerId: null })
      let updated = false
      mockPrisma.documentMetadata.update = async () => {
        updated = true
        return {}
      }

      const response = await testServer.delete('/api/documents/abc123', {
        token: 'valid-test-token'
      })

      expect(response.status).toBe(403)
      expect(updated).toBe(false)
    })

    test('owner delete writes mirror is_deleted=true before Prisma and sets deletedAt', async () => {
      const events: string[] = []
      const upserts: Record<string, unknown>[] = []
      serviceRoleClient = {
        from: () => ({
          upsert: async (row: Record<string, unknown>) => {
            events.push(`mirror:deleted=${row.is_deleted}`)
            upserts.push(row)
            return { error: null }
          }
        })
      }
      let captured: any
      mockPrisma.documentMetadata.findUnique = async () => ({
        ownerId: 'user-123',
        isPrivate: false,
        slug: 'my-doc'
      })
      mockPrisma.documentMetadata.update = async (args: any) => {
        events.push('prisma')
        captured = args
        return { id: 1, documentId: 'abc123', deletedAt: args.data.deletedAt }
      }

      const response = await testServer.delete('/api/documents/abc123', {
        token: 'valid-test-token'
      })
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(events).toEqual(['mirror:deleted=true', 'prisma'])
      expect(upserts[0]).toMatchObject({
        document_id: 'abc123',
        is_private: false,
        owner_id: 'user-123',
        is_deleted: true
      })
      expect(captured.where).toEqual({ documentId: 'abc123' })
      expect(captured.data.deletedAt).toBeInstanceOf(Date)
    })

    test('softDeleteDocument enqueues cancelled ownership-transfer emails post-commit and never fails soft-delete on queue errors', async () => {
      serviceRoleClient = {
        from: () => ({
          upsert: async () => ({ error: null })
        })
      }
      mockPrisma.documentMetadata.findUnique = async () => ({
        ownerId: 'user-123',
        generalAccess: 'invite',
        isPrivate: true,
        readOnly: false,
        slug: 'my-doc',
        title: 'My Doc'
      })
      mockPrisma.documentMetadata.update = async (args: any) => ({
        id: 1,
        documentId: 'abc123',
        deletedAt: args.data.deletedAt
      })
      mockPrisma.documentOwnershipTransfer = {
        findMany: async () => [
          {
            id: 'tr-soft-del-1',
            fromOwnerId: 'user-123',
            toUserId: 'user-456',
            toEmail: 'target@example.com'
          }
        ],
        updateMany: async () => ({ count: 1 })
      }

      const queued: Array<{ job: unknown; jobId?: string }> = []
      const res = await softDeleteDocument(mockPrisma, 'abc123', 'user-123', {
        readActorProfile: async () => ({
          id: 'user-123',
          avatar_url: null,
          avatar_updated_at: null,
          full_name: 'Alice Owner',
          display_name: 'Alice'
        }),
        enqueueEmail: async (job, jobId) => {
          queued.push({ job, jobId })
          return { jobId: jobId ?? 'job-1' }
        }
      })

      expect(res).toEqual({ authorized: true })
      expect(queued).toHaveLength(1)
      expect(queued[0]!.jobId).toBe('doc-owner-transfer-cancelled-tr-soft-del-1')
      expect(queued[0]!.job).toMatchObject({
        type: 'ownership-transfer-status',
        payload: {
          transferId: 'tr-soft-del-1',
          recipientUserId: 'user-456',
          recipientEmail: 'target@example.com',
          documentId: 'abc123',
          documentTitle: 'My Doc',
          documentSlug: 'my-doc',
          status: 'cancelled',
          actorName: 'Alice'
        }
      })

      // Queue failure must never fail the soft-delete mutation.
      const resOnError = await softDeleteDocument(mockPrisma, 'abc123', 'user-123', {
        readActorProfile: async () => null,
        enqueueEmail: async () => {
          throw new Error('redis down')
        }
      })
      expect(resOnError).toEqual({ authorized: true })
    })

    test('soft-delete fails closed with 503 and skips Prisma when mirror is unavailable', async () => {
      let updated = false
      mockPrisma.documentMetadata.findUnique = async () => ({
        ownerId: 'user-123',
        isPrivate: false,
        slug: 'my-doc'
      })
      mockPrisma.documentMetadata.update = async () => {
        updated = true
        return {}
      }

      const response = await testServer.delete('/api/documents/abc123', {
        token: 'valid-test-token'
      })
      const data = await response.json()

      expect(response.status).toBe(503)
      expect(data.error).toHaveProperty('code', 'SERVICE_UNAVAILABLE')
      expect(updated).toBe(false)
    })

    test('re-delete after the row is gone (P2025) still succeeds', async () => {
      serviceRoleClient = { from: () => ({ upsert: async () => ({ error: null }) }) }
      mockPrisma.documentMetadata.findUnique = async () => ({ ownerId: 'user-123' })
      mockPrisma.documentMetadata.update = async () => {
        throw { code: 'P2025' }
      }

      const response = await testServer.delete('/api/documents/abc123', {
        token: 'valid-test-token'
      })
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
    })
  })

  describe('POST /api/documents/:documentId/restore', () => {
    test('rejects restore without authentication', async () => {
      const response = await testServer.post('/api/documents/abc123/restore', {})
      const data = await response.json()

      expect(response.status).toBe(401)
      expect(data.error).toHaveProperty('code', 'UNAUTHORIZED')
    })

    test('non-owner restore is forbidden', async () => {
      mockPrisma.documentMetadata.findUnique = async () => ({ ownerId: 'someone-else' })
      let updated = false
      mockPrisma.documentMetadata.update = async () => {
        updated = true
        return {}
      }

      const response = await testServer.post(
        '/api/documents/abc123/restore',
        {},
        { token: 'valid-test-token' }
      )

      expect(response.status).toBe(403)
      expect(updated).toBe(false)
    })

    test('public owner restore clears deletedAt first, then upserts mirror is_deleted=false', async () => {
      const events: string[] = []
      const upserts: Record<string, unknown>[] = []
      serviceRoleClient = {
        from: () => ({
          upsert: async (row: Record<string, unknown>) => {
            events.push(`mirror:private=${row.is_private},deleted=${row.is_deleted}`)
            upserts.push(row)
            return { error: null }
          }
        })
      }
      let captured: any
      mockPrisma.documentMetadata.findUnique = async () => ({
        ownerId: 'user-123',
        isPrivate: false,
        slug: 'my-doc'
      })
      mockPrisma.documentMetadata.update = async (args: any) => {
        events.push('prisma')
        captured = args
        return { id: 1, documentId: 'abc123', deletedAt: null }
      }

      const response = await testServer.post(
        '/api/documents/abc123/restore',
        {},
        { token: 'valid-test-token' }
      )
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(captured.data.deletedAt).toBeNull()
      expect(events).toEqual(['prisma', 'mirror:private=false,deleted=false'])
      expect(upserts[0]).toMatchObject({
        document_id: 'abc123',
        is_private: false,
        owner_id: 'user-123',
        is_deleted: false
      })
    })

    test('private restore uses 3-step fail-closed sequence and keeps is_deleted=true if Prisma fails', async () => {
      const events: string[] = []
      serviceRoleClient = {
        from: () => ({
          upsert: async (row: Record<string, unknown>) => {
            events.push(`mirror:private=${row.is_private},deleted=${row.is_deleted}`)
            return { error: null }
          }
        })
      }
      mockPrisma.documentMetadata.findUnique = async () => ({
        ownerId: 'user-123',
        isPrivate: true,
        slug: 'secret-doc'
      })
      mockPrisma.documentMetadata.update = async () => {
        events.push('prisma')
        return { id: 1, documentId: 'abc123', deletedAt: null }
      }

      const okRes = await testServer.post(
        '/api/documents/abc123/restore',
        {},
        { token: 'valid-test-token' }
      )
      expect(okRes.status).toBe(200)
      expect(events).toEqual([
        'mirror:private=true,deleted=true',
        'prisma',
        'mirror:private=true,deleted=false'
      ])

      // If Prisma throws (or P2025), step 3 never runs so mirror stays is_deleted=true.
      events.length = 0
      mockPrisma.documentMetadata.update = async () => {
        events.push('prisma-p2025')
        throw { code: 'P2025' }
      }
      const raceRes = await testServer.post(
        '/api/documents/abc123/restore',
        {},
        { token: 'valid-test-token' }
      )
      expect(raceRes.status).toBe(200)
      expect(events).toEqual(['mirror:private=true,deleted=true', 'prisma-p2025'])
    })
  })

  describe('POST /api/documents/:documentId/duplicate', () => {
    test('rejects duplicate without authentication', async () => {
      const response = await testServer.post('/api/documents/abc123/duplicate', {})
      const data = await response.json()

      expect(response.status).toBe(401)
      expect(data.error).toHaveProperty('code', 'UNAUTHORIZED')
    })

    test('non-owner on Private, trashed, or missing source returns identical 404 with zero writes', async () => {
      const cases = [
        {
          label: 'private non-owner',
          row: {
            ownerId: 'someone-else',
            title: 'Secret',
            isPrivate: true,
            readOnly: false,
            deletedAt: null
          }
        },
        {
          label: 'trashed public',
          row: {
            ownerId: 'someone-else',
            title: 'Old',
            isPrivate: false,
            readOnly: false,
            deletedAt: new Date()
          }
        },
        {
          label: 'missing',
          row: null
        }
      ]

      let created = false
      mockPrisma.documentMetadata.create = async () => {
        created = true
        return {}
      }

      const bodies: unknown[] = []
      for (const { row } of cases) {
        mockPrisma.documentMetadata.findUnique = async () => row
        const response = await testServer.post(
          '/api/documents/abc123/duplicate',
          {},
          { token: 'valid-test-token' }
        )
        const data = await response.json()
        expect(response.status).toBe(404)
        expect(data.error).toHaveProperty('code', 'NOT_FOUND')
        bodies.push(data)
      }

      // Indistinguishable responses: no Private-document existence oracle.
      expect(bodies[0]).toEqual(bodies[1])
      expect(bodies[1]).toEqual(bodies[2])
      expect(created).toBe(false)
    })

    for (const variant of [
      {
        label: 'public document owned by someone else',
        source: {
          ownerId: 'someone-else',
          title: 'Public Notes',
          description: 'desc',
          keywords: 'k',
          isPrivate: false,
          readOnly: false,
          deletedAt: null
        }
      },
      {
        label: 'public Read-only document owned by someone else',
        source: {
          ownerId: 'someone-else',
          title: 'Locked Notes',
          description: 'desc',
          keywords: 'k',
          isPrivate: false,
          readOnly: true,
          deletedAt: null
        }
      },
      {
        label: 'Open document with no owner',
        source: {
          ownerId: null,
          title: 'Open Pad',
          description: 'desc',
          keywords: 'k',
          isPrivate: false,
          readOnly: false,
          deletedAt: null
        }
      }
    ]) {
      test(`non-owner can duplicate a ${variant.label} into an owned copy`, async () => {
        const sourceBytes = Buffer.from([1, 2, 3, 4])
        mockPrisma.documentMetadata.findUnique = async (args: {
          where?: { documentId?: string }
        }) => (args?.where?.documentId ? variant.source : null)
        mockPrisma.documents.findFirst = async () => ({ data: sourceBytes })

        let metaCreate: { data: Record<string, unknown> } | undefined
        let metaUpdated = false
        mockPrisma.documentMetadata.create = async (args: { data: Record<string, unknown> }) => {
          metaCreate = args
          return { id: 2, ...args.data }
        }
        mockPrisma.documentMetadata.update = async () => {
          metaUpdated = true
          return {}
        }

        const response = await testServer.post(
          '/api/documents/abc123/duplicate',
          {},
          { token: 'valid-test-token' }
        )
        const data = await response.json()

        expect(response.status).toBe(200)
        expect(data.success).toBe(true)
        expect(metaCreate?.data.ownerId).toBe('user-123')
        expect(metaCreate?.data.isPrivate).toBe(false)
        expect(metaCreate?.data.readOnly).toBe(false)
        expect(metaCreate?.data.deletedAt).toBeNull()
        expect(metaCreate?.data.title).toBe(`${variant.source.title} (copy)`)
        // Source row is never mutated or claimed (CONTEXT.md:81).
        expect(metaUpdated).toBe(false)
      })
    }

    test('soft-deleted source is rejected as not found', async () => {
      mockPrisma.documentMetadata.findUnique = async () => ({
        ownerId: 'user-123',
        title: 'Doc',
        isPrivate: false,
        readOnly: false,
        deletedAt: new Date()
      })
      let created = false
      mockPrisma.documentMetadata.create = async () => {
        created = true
        return {}
      }

      const response = await testServer.post(
        '/api/documents/abc123/duplicate',
        {},
        { token: 'valid-test-token' }
      )
      const data = await response.json()

      expect(response.status).toBe(404)
      expect(data.error).toHaveProperty('code', 'NOT_FOUND')
      expect(created).toBe(false)
    })

    test('owner duplicate creates a copy with reset flags, media-less bytes unchanged', async () => {
      const sourceBytes = Buffer.from([1, 2, 3, 4])
      mockPrisma.documentMetadata.findUnique = async (args: { where?: { documentId?: string } }) =>
        args?.where?.documentId
          ? {
              ownerId: 'user-123',
              title: 'My Notes',
              description: 'desc',
              keywords: 'a,b',
              isPrivate: true,
              readOnly: true,
              deletedAt: null
            }
          : null
      mockPrisma.documents.findFirst = async () => ({ data: sourceBytes })

      let metaCreate: any
      let docsCreate: any
      mockPrisma.documentMetadata.create = async (args: any) => {
        metaCreate = args
        return { id: 2, ...args.data }
      }
      mockPrisma.documents.create = async (args: any) => {
        docsCreate = args
        return { id: 9, ...args.data }
      }

      const response = await testServer.post(
        '/api/documents/abc123/duplicate',
        {},
        { token: 'valid-test-token' }
      )
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)

      // New metadata: fresh id, (copy) title, owner = requester, flags reset.
      expect(metaCreate.data.documentId).not.toBe('abc123')
      expect(metaCreate.data.title).toBe('My Notes (copy)')
      expect(metaCreate.data.ownerId).toBe('user-123')
      expect(metaCreate.data.isPrivate).toBe(false)
      expect(metaCreate.data.readOnly).toBe(false)
      expect(metaCreate.data.deletedAt).toBeNull()

      // No media to re-host, so the snapshot is passed through untouched; a source
      // WITH media has its URLs repointed at the copy's prefix (rehostMediaUrls).
      expect(docsCreate.data.version).toBe(1)
      expect(docsCreate.data.commitMessage).toBe('')
      expect(docsCreate.data.data).toBe(sourceBytes)
      expect(docsCreate.data.documentId).toBe(metaCreate.data.documentId)

      expect(data.data.documentId).toBe(metaCreate.data.documentId)
      expect(data.data.title).toBe('My Notes (copy)')
      expect(data.data).toHaveProperty('slug')
    })

    // A copy is public, so copying an object it may not read would serve that media again.
    test("copies only live media the caller may read, never another user's Private or a trashed one", async () => {
      const { dir: storageDir, restore } = await useTempLocalStore('dup-media-')
      const media = [
        ['private-doc', 'secret.png'],
        ['trashed-doc', 'gone.png'],
        ['abc123', 'own.png']
      ]
      try {
        // Every source object exists, so only the filter can keep one out of the copy.
        for (const [prefix, fileName] of media) {
          await Bun.write(path.join(storageDir, prefix, fileName), `bytes of ${fileName}`)
        }

        const source = new Y.Doc()
        source.getXmlFragment('default').insert(
          0,
          media.map(([prefix, fileName]) => {
            const image = new Y.XmlElement('image')
            image.setAttribute(
              'src',
              `http://localhost:4000/api/plugins/hypermultimedia/${prefix}/${fileName}`
            )
            return image
          })
        )
        // Non-owner duplicating a public pad owned by someone else.
        mockPrisma.documentMetadata.findUnique = async (args: {
          where?: { documentId?: string }
        }) =>
          args?.where?.documentId
            ? {
                ownerId: 'user-456',
                title: 'Media',
                isPrivate: false,
                readOnly: false,
                deletedAt: null
              }
            : null
        mockPrisma.documents.findFirst = async () => ({
          data: Buffer.from(Y.encodeStateAsUpdate(source))
        })
        mockPrisma.documentMetadata.findMany = async () => [
          { documentId: 'private-doc', deletedAt: null, isPrivate: true, ownerId: 'user-456' },
          {
            documentId: 'trashed-doc',
            deletedAt: new Date(),
            isPrivate: false,
            ownerId: 'user-456'
          },
          { documentId: 'abc123', deletedAt: null, isPrivate: false, ownerId: 'user-456' }
        ]
        let docsCreate: any
        mockPrisma.documents.create = async (args: any) => {
          docsCreate = args
          return { id: 9, ...args.data }
        }

        const response = await testServer.post(
          '/api/documents/abc123/duplicate',
          {},
          { token: 'valid-test-token' }
        )
        expect(response.status).toBe(200)
        const copyId = (await response.json()).data.documentId

        expect(await readdir(path.join(storageDir, copyId))).toEqual(['own.png'])

        // Every URL now names the copy's prefix; the refused ones point at nothing.
        const copy = new Y.Doc()
        Y.applyUpdate(copy, new Uint8Array(docsCreate.data.data))
        const stored = copy.getXmlFragment('default').toString()
        expect(stored).toContain(`/hypermultimedia/${copyId}/own.png`)
        expect(stored).not.toContain('/private-doc/')
        expect(stored).not.toContain('/trashed-doc/')
      } finally {
        await restore()
      }
    })

    test('returns 503 with Retry-After when a >= 4 MiB snapshot hits a busy large-decode gate', async () => {
      mockPrisma.documentMetadata.findUnique = async () => ({
        ownerId: 'user-123',
        title: 'Large Pad',
        isPrivate: false,
        readOnly: false,
        deletedAt: null
      })
      mockPrisma.documents.findFirst = async () => ({
        data: Buffer.alloc(LARGE_DECODE_BYTES)
      })
      let created = false
      mockPrisma.documentMetadata.create = async () => {
        created = true
        return {}
      }

      let release!: () => void
      let holdDone!: Promise<unknown>
      const holdReady = new Promise<void>((resolve) => {
        holdDone = largeDecodeGate.runAsync(
          { bytes: LARGE_DECODE_BYTES, route: 'export', waitMs: 0 },
          () => {
            resolve()
            return new Promise<void>((done) => {
              release = done
            })
          }
        )
      })
      await holdReady
      try {
        const response = await testServer.post(
          '/api/documents/abc123/duplicate',
          {},
          { token: 'valid-test-token' }
        )
        const data = await response.json()

        expect(response.status).toBe(503)
        expect(response.headers.get('retry-after')).toBe('10')
        expect(data.error).toHaveProperty('code', 'SERVICE_UNAVAILABLE')
        expect(created).toBe(false)
      } finally {
        release()
        await holdDone
      }
    })
  })

  describe('DELETE /api/documents/:documentId/permanent', () => {
    test('rejects permanent delete without authentication', async () => {
      const response = await testServer.delete('/api/documents/abc123/permanent')
      const data = await response.json()

      expect(response.status).toBe(401)
      expect(data.error).toHaveProperty('code', 'UNAUTHORIZED')
    })

    test('non-owner permanent delete is forbidden and never purges', async () => {
      mockPrisma.documentMetadata.findUnique = async () => ({
        ownerId: 'someone-else',
        slug: 'their-doc',
        deletedAt: new Date()
      })

      const response = await testServer.delete('/api/documents/abc123/permanent', {
        token: 'valid-test-token'
      })
      const data = await response.json()

      expect(response.status).toBe(403)
      expect(data.error).toHaveProperty('code', 'FORBIDDEN')
      expect(purgeCalls).toHaveLength(0)
    })

    test('permanent delete of a live (non-deleted) doc is rejected and never purges', async () => {
      mockPrisma.documentMetadata.findUnique = async () => ({
        ownerId: 'user-123',
        slug: 'live-doc',
        deletedAt: null
      })

      const response = await testServer.delete('/api/documents/abc123/permanent', {
        token: 'valid-test-token'
      })
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.error).toHaveProperty('code', 'BAD_REQUEST')
      expect(purgeCalls).toHaveLength(0)
    })

    test('owner permanent delete of a soft-deleted doc purges the footprint', async () => {
      mockPrisma.documentMetadata.findUnique = async () => ({
        ownerId: 'user-123',
        slug: 'my-slug',
        deletedAt: new Date()
      })

      const response = await testServer.delete('/api/documents/abc123/permanent', {
        token: 'valid-test-token'
      })
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      // The purge path runs and receives the row's own slug and owner trash scope.
      expect(purgeCalls).toHaveLength(1)
      expect(purgeCalls[0]).toMatchObject({
        documentId: 'abc123',
        slug: 'my-slug',
        scope: { trashedByOwner: 'user-123' }
      })
    })

    test('permanent delete of an already-gone doc is idempotent success', async () => {
      mockPrisma.documentMetadata.findUnique = async () => null

      const response = await testServer.delete('/api/documents/abc123/permanent', {
        token: 'valid-test-token'
      })
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(purgeCalls).toHaveLength(0)
    })
  })

  describe('POST /api/documents/trash/purge (bulk / empty trash)', () => {
    test('rejects without authentication', async () => {
      const response = await testServer.post('/api/documents/trash/purge', {})
      const data = await response.json()

      expect(response.status).toBe(401)
      expect(data.error).toHaveProperty('code', 'UNAUTHORIZED')
    })

    test('empty trash (no ids) enqueues an owner-scoped worker job and returns 202', async () => {
      const response = await testServer.post(
        '/api/documents/trash/purge',
        {},
        { token: 'valid-test-token' }
      )
      const data = await response.json()

      expect(response.status).toBe(202)
      expect(data).toEqual({ success: true, data: { queued: true } })
      expect(queuedTrashPurges).toEqual([{ ownerId: 'user-123' }])
      expect(purgeCalls).toHaveLength(0)
    })

    test('selected ids enqueues only those ids for the authenticated owner and returns 202', async () => {
      const response = await testServer.post(
        '/api/documents/trash/purge',
        { ids: ['a1', 'b2'] },
        { token: 'valid-test-token' }
      )
      const data = await response.json()

      expect(response.status).toBe(202)
      expect(data).toEqual({ success: true, data: { queued: true } })
      expect(queuedTrashPurges).toEqual([{ ownerId: 'user-123', ids: ['a1', 'b2'] }])
      expect(purgeCalls).toHaveLength(0)
    })

    test('returns 503 SERVICE_UNAVAILABLE when the trash purge queue is unavailable', async () => {
      enqueueTrashPurgeError = new Error('Redis connection refused')

      const response = await testServer.post(
        '/api/documents/trash/purge',
        {},
        { token: 'valid-test-token' }
      )
      const data = await response.json()

      expect(response.status).toBe(503)
      expect(data.error).toEqual({
        code: 'SERVICE_UNAVAILABLE',
        message: 'Trash purge is temporarily unavailable'
      })
    })
  })

  describe('POST /api/documents/trash/restore (bulk)', () => {
    test('rejects without authentication', async () => {
      const response = await testServer.post('/api/documents/trash/restore', { ids: ['a1'] })
      const data = await response.json()

      expect(response.status).toBe(401)
      expect(data.error).toHaveProperty('code', 'UNAUTHORIZED')
    })

    test('requires a non-empty ids array', async () => {
      const response = await testServer.post(
        '/api/documents/trash/restore',
        { ids: [] },
        { token: 'valid-test-token' }
      )

      expect(response.status).toBe(400)
    })

    test('restores each owned id and clears deletedAt', async () => {
      serviceRoleClient = { from: () => ({ upsert: async () => ({ error: null }) }) }
      const updated: string[] = []
      mockPrisma.documentMetadata.findUnique = async () => ({ ownerId: 'user-123' })
      mockPrisma.documentMetadata.update = async (args: any) => {
        updated.push(args.where.documentId)
        expect(args.data.deletedAt).toBeNull()
        return {}
      }

      const response = await testServer.post(
        '/api/documents/trash/restore',
        { ids: ['a1', 'b2'] },
        { token: 'valid-test-token' }
      )
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.data.restored).toBe(2)
      expect(updated).toEqual(['a1', 'b2'])
    })

    test('skips non-owned ids; count reflects restored only', async () => {
      serviceRoleClient = { from: () => ({ upsert: async () => ({ error: null }) }) }
      mockPrisma.documentMetadata.findUnique = async (args: any) =>
        args.where.documentId === 'mine' ? { ownerId: 'user-123' } : { ownerId: 'someone-else' }
      let updates = 0
      mockPrisma.documentMetadata.update = async () => {
        updates += 1
        return {}
      }

      const response = await testServer.post(
        '/api/documents/trash/restore',
        { ids: ['mine', 'theirs'] },
        { token: 'valid-test-token' }
      )
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.data.restored).toBe(1)
      expect(updates).toBe(1)
    })
  })

  describe('Error Handling', () => {
    test('should handle database errors gracefully', async () => {
      mockPrisma.documentMetadata.findMany = async () => {
        throw new Error('Database connection failed')
      }

      const response = await testServer.get('/api/documents')
      const data = await response.json()

      // DatabaseError maps to 500 with the lowercase `error` envelope.
      expect(response.status).toBe(500)
      expect(data.success).toBe(false)
      expect(data.error).toHaveProperty('code', 'DATABASE_ERROR')
    })

    test('should handle malformed JSON', async () => {
      const response = await app.request('http://localhost:3001/api/documents', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: 'invalid json{'
      })

      expect(response.status).toBeGreaterThanOrEqual(400)
    })
  })

  describe('PUT /api/documents/:documentId/favorite', () => {
    test('rejects a missing token', async () => {
      const response = await testServer.put('/api/documents/doc-1/favorite', { favorite: true })
      const data = await response.json()
      expect(response.status).toBe(401)
      expect(data.error).toHaveProperty('code', 'UNAUTHORIZED')
    })

    test('rejects a missing favorite field', async () => {
      const response = await testServer.put(
        '/api/documents/doc-1/favorite',
        {},
        { token: 'valid-test-token' }
      )
      expect(response.status).toBe(400)
    })

    test('upserts when the owner favorites a live document', async () => {
      let upserted: any
      mockPrisma.documentMetadata.findUnique = async () => ({
        ownerId: 'user-123',
        deletedAt: null
      })
      mockPrisma.documentFavorite.upsert = async (args: any) => {
        upserted = args
        return args.create
      }

      const response = await testServer.put(
        '/api/documents/doc-1/favorite',
        { favorite: true },
        { token: 'valid-test-token' }
      )
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.data).toEqual({ documentId: 'doc-1', isFavorite: true })
      expect(upserted.create).toEqual({ documentId: 'doc-1', userId: 'user-123' })
    })

    test('deletes the join row when the owner unfavorites', async () => {
      let deleted: any
      mockPrisma.documentMetadata.findUnique = async () => ({
        ownerId: 'user-123',
        deletedAt: null
      })
      mockPrisma.documentFavorite.deleteMany = async (args: any) => {
        deleted = args
        return { count: 1 }
      }

      const response = await testServer.put(
        '/api/documents/doc-1/favorite',
        { favorite: false },
        { token: 'valid-test-token' }
      )
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.data).toEqual({ documentId: 'doc-1', isFavorite: false })
      expect(deleted.where).toEqual({ documentId: 'doc-1', userId: 'user-123' })
    })

    test('forbids a non-owner', async () => {
      mockPrisma.documentMetadata.findUnique = async () => ({
        ownerId: 'other-user',
        deletedAt: null
      })

      const response = await testServer.put(
        '/api/documents/doc-1/favorite',
        { favorite: true },
        { token: 'valid-test-token' }
      )
      const data = await response.json()

      expect(response.status).toBe(403)
      expect(data.error).toHaveProperty('code', 'FORBIDDEN')
    })

    test('allows an active non-expired grant holder and forbids once revoked', async () => {
      mockPrisma.documentMetadata.findUnique = async () => ({
        ownerId: 'other-user',
        deletedAt: null
      })
      mockPrisma.documentGrant.findUnique = async () => ({
        role: 'view',
        revokedAt: null,
        expiresAt: null
      })
      mockPrisma.documentFavorite.upsert = async (args: any) => args.create

      const okRes = await testServer.put(
        '/api/documents/doc-1/favorite',
        { favorite: true },
        { token: 'valid-test-token' }
      )
      expect(okRes.status).toBe(200)
      expect((await okRes.json()).data).toEqual({ documentId: 'doc-1', isFavorite: true })

      mockPrisma.documentGrant.findUnique = async () => ({
        role: 'view',
        revokedAt: new Date(),
        expiresAt: null
      })
      const revokedRes = await testServer.put(
        '/api/documents/doc-1/favorite',
        { favorite: false },
        { token: 'valid-test-token' }
      )
      expect(revokedRes.status).toBe(403)
    })

    test('returns 404 for a missing or soft-deleted document', async () => {
      mockPrisma.documentMetadata.findUnique = async () => ({
        ownerId: 'user-123',
        deletedAt: new Date()
      })

      const response = await testServer.put(
        '/api/documents/doc-1/favorite',
        { favorite: true },
        { token: 'valid-test-token' }
      )
      const data = await response.json()

      expect(response.status).toBe(404)
      expect(data.error).toHaveProperty('code', 'NOT_FOUND')
    })
  })

  describe('Security', () => {
    test('should sanitize slug input', async () => {
      mockPrisma.documentMetadata.findUnique = async () => null

      // Use a simpler XSS attempt that still matches the route
      const response = await testServer.get('/api/documents/test-xss-attempt')

      expect(response.status).toBe(200)
      // Even if someone tries XSS in slug, it won't execute
      const text = await response.text()
      expect(text).toBeDefined()
      expect(response.status).not.toBe(500) // Should handle gracefully
    })

    test('should handle SQL injection attempts', async () => {
      mockPrisma.documentMetadata.findMany = async () => []

      const response = await testServer.get("/api/documents?title=' OR 1=1--")

      expect(response.status).toBe(200)
      // Should not crash, Prisma handles this
    })
  })

  // A Private pad's title stayed in the link-metadata cache for 24 h after the flip.
  describe('PUT /api/documents/:documentId — Private drops cached link cards', () => {
    const APP_URL = 'https://docs.plus'
    const HOSTS = new Set(['docs.plus', 'new.docs.plus'])
    const TITLE = 'Launch plan — salaries'
    let fetchSpy: ReturnType<typeof spyOn>
    let dnsSpy: ReturnType<typeof spyOn>

    beforeEach(() => {
      fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
        (async () =>
          new Response(`<!doctype html><html><head><title>${TITLE}</title></head></html>`, {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' }
          })) as never
      )
      dnsSpy = spyOn(dns, 'lookup').mockResolvedValue([
        { address: '93.184.216.34', family: 4 }
      ] as never)
    })

    afterEach(() => {
      fetchSpy.mockRestore()
      dnsSpy.mockRestore()
      setPadCardForgetter(null)
    })

    test('every cached URL form of the pad loses its title', async () => {
      const metadata = linkMetadata.init({
        redis: createMemoryRedis(),
        logger: pino({ level: 'silent' }),
        padSlugOf: (url) => padSlugOfUrl(url, HOSTS)
      })
      const forgets: Promise<void>[] = []
      setPadCardForgetter((slug) => {
        const forget = metadata.forgetPad(slug)
        forgets.push(forget)
        return forget
      })
      const cardApp = new Hono().route(linkMetadata.LINK_METADATA_MOUNT_PATH, metadata.router)
      const card = async (url: string) =>
        (await (await cardApp.request(`/api/metadata?url=${encodeURIComponent(url)}`)).json()) as {
          title: string
          cached: boolean
        }
      const urls = [
        `${APP_URL}/launch-plan`,
        `${APP_URL}/Launch-Plan/salaries?chatroom=h2`,
        'http://docs.plus/launch-plan?id=h1',
        'https://new.docs.plus/launch-plan'
      ]

      for (const url of urls) await card(url)
      for (const url of urls) expect(await card(url)).toMatchObject({ title: TITLE, cached: true })

      serviceRoleClient = {
        from: () => ({
          upsert: async () => ({ error: null }),
          select: () => ({
            eq: () => ({
              order: () => ({
                range: async () => ({ data: [], error: null })
              }),
              is: () => ({
                order: () => ({
                  range: async () => ({ data: [], error: null })
                })
              })
            })
          })
        })
      }
      mockPrisma.documentMetadata.findUnique = async () => ({
        slug: 'launch-plan',
        ownerId: 'user-123',
        readOnly: false,
        isPrivate: false
      })
      mockPrisma.documentMetadata.update = async (args: any) => ({
        id: 1,
        documentId: 'abc123',
        slug: 'launch-plan',
        ownerId: 'user-123',
        isPrivate: args.data.isPrivate,
        readOnly: false,
        keywords: ''
      })
      const response = await testServer.put(
        '/api/documents/abc123',
        { isPrivate: true },
        { token: 'valid-test-token' }
      )
      expect(response.status).toBe(200)
      await Promise.all(forgets)

      for (const url of urls) expect((await card(url)).cached).toBe(false)
    })
  })
})
