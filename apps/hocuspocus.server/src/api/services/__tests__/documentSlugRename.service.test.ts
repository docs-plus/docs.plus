import { describe, expect, test } from 'bun:test'
import { Hono, type MiddlewareHandler } from 'hono'

import { createMockPrisma, TestServer } from '../../../../tests/helpers/test-server'
import type { PrismaClient } from '../../../generated/prisma/client'
import type { GeneralAccess } from '../../../lib/documentAccess'
import { resolveBaseSaveSlug } from '../../../lib/firstSaveMetadata'
import {
  avoidReservedSlug,
  isReservedRenameSlug,
  MAX_DOCUMENT_SLUG_ALIASES,
  normalizeCreateSlug,
  resolveDocumentBySlug,
  validateCustomSlug
} from '../../../lib/slug'
import { createDocumentWithContent } from '../../../modules/document-content/infra/contentStore'
import { createDocumentsController } from '../../controllers/documents.controller'
import { createDocumentsRouter } from '../../routers/documents.router'
import {
  checkDocumentSlugAvailability,
  createDocument,
  ensureDraftDocumentMetadata,
  getDocumentBySlug,
  renameDocumentSlug,
  updateDocument
} from '../documents.service'

const OWNER_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_ID = '22222222-2222-4222-8222-222222222222'
const DOC_A = 'docA000000000000001'
const DOC_B = 'docB000000000000002'

interface InMemoryDoc {
  documentId: string
  slug: string
  title: string | null
  description: string | null
  keywords: string | null
  ownerId: string | null
  generalAccess: GeneralAccess
  agentAccessPolicy: 'owner_only'
  disableViewerExport: boolean
  allowVisitorCopy: boolean
  isPrivate: boolean
  readOnly: boolean
  deletedAt: Date | null
  createdAt: Date
  updatedAt: Date
  id: number
}

const createInMemorySlugPrisma = (
  initialDocs: Partial<InMemoryDoc>[],
  initialAliases: Array<{ slug: string; documentId: string }> = []
) => {
  const docs = new Map<string, InMemoryDoc>()
  initialDocs.forEach((d, idx) => {
    const documentId = d.documentId ?? `doc-${idx + 1}`
    const generalAccess: GeneralAccess = d.generalAccess ?? (d.isPrivate ? 'invite' : 'edit')
    docs.set(documentId, {
      id: idx + 1,
      documentId,
      slug: d.slug ?? `slug-${idx + 1}`,
      title: d.title ?? 'Title',
      description: d.description ?? '',
      keywords: d.keywords ?? '',
      ownerId: d.ownerId === undefined ? OWNER_ID : d.ownerId,
      generalAccess,
      agentAccessPolicy: 'owner_only',
      disableViewerExport: false,
      allowVisitorCopy: true,
      isPrivate: d.isPrivate ?? generalAccess === 'invite',
      readOnly: d.readOnly ?? (generalAccess === 'view' || generalAccess === 'comment'),
      deletedAt: d.deletedAt ?? null,
      createdAt: new Date('2026-12-01T00:00:00.000Z'),
      updatedAt: new Date('2026-12-01T00:00:00.000Z')
    })
  })

  const aliases = new Map<string, { slug: string; documentId: string }>()
  for (const a of initialAliases) aliases.set(a.slug, { ...a })

  const locks: string[] = []
  const base = createMockPrisma() as any

  base.$executeRaw = async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    for (const v of values) {
      if (typeof v === 'string') locks.push(v)
    }
    return 0
  }

  base.documentMetadata.findUnique = async (args: {
    where: { documentId?: string; slug?: string }
  }) => {
    if (args.where.documentId !== undefined) {
      const hit = docs.get(args.where.documentId)
      return hit ? { ...hit } : null
    }
    if (args.where.slug !== undefined) {
      for (const hit of docs.values()) {
        if (hit.slug === args.where.slug) return { ...hit }
      }
    }
    return null
  }

  base.documentMetadata.createMany = async (args: {
    data: Array<{ documentId: string; slug: string; title?: string; ownerId?: string | null }>
  }) => {
    let count = 0
    for (const row of args.data) {
      if (docs.has(row.documentId)) continue
      const taken = [...docs.values()].some((d) => d.slug === row.slug)
      if (taken) continue
      docs.set(row.documentId, {
        id: docs.size + 1,
        documentId: row.documentId,
        slug: row.slug,
        title: row.title ?? row.slug,
        description: '',
        keywords: '',
        ownerId: row.ownerId ?? null,
        generalAccess: 'edit',
        agentAccessPolicy: 'owner_only',
        disableViewerExport: false,
        allowVisitorCopy: true,
        isPrivate: false,
        readOnly: false,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date()
      })
      count += 1
    }
    return { count }
  }

  base.documentMetadata.update = async (args: {
    where: { documentId: string }
    data: Partial<InMemoryDoc>
  }) => {
    const existing = docs.get(args.where.documentId)
    if (!existing) throw new Error('not found')
    const next = { ...existing, ...args.data }
    docs.set(args.where.documentId, next)
    return { ...next }
  }

  base.documentSlugAlias = {
    findUnique: async (args: { where: { slug: string }; select?: { metadata?: unknown } }) => {
      const hit = aliases.get(args.where.slug)
      if (!hit) return null
      if (args.select?.metadata) {
        const meta = docs.get(hit.documentId)
        return meta ? { metadata: { ...meta } } : null
      }
      return { ...hit }
    },
    count: async (args: { where: { documentId: string } }) =>
      [...aliases.values()].filter((a) => a.documentId === args.where.documentId).length,
    create: async (args: { data: { slug: string; documentId: string } }) => {
      aliases.set(args.data.slug, { ...args.data })
      return { ...args.data, createdAt: new Date() }
    },
    delete: async (args: { where: { slug: string } }) => {
      const prev = aliases.get(args.where.slug)
      aliases.delete(args.where.slug)
      return prev ?? { slug: args.where.slug, documentId: '' }
    }
  }

  return { prisma: base as PrismaClient, docs, aliases, locks }
}

describe('custom link name validation and reserved words (#619)', () => {
  test('enforces 3..60 lowercase alphanumeric hyphen shape and rejects malformed forms', () => {
    expect(validateCustomSlug('team-handbook')).toEqual({ ok: true, slug: 'team-handbook' })
    expect(validateCustomSlug('abc')).toEqual({ ok: true, slug: 'abc' })
    expect(validateCustomSlug('a'.repeat(60))).toEqual({ ok: true, slug: 'a'.repeat(60) })

    expect(validateCustomSlug('')).toMatchObject({ ok: false, reason: 'empty' })
    expect(validateCustomSlug('ab')).toMatchObject({ ok: false, reason: 'too-short' })
    expect(validateCustomSlug('a'.repeat(61))).toMatchObject({ ok: false, reason: 'too-long' })
    expect(validateCustomSlug('team-')).toMatchObject({ ok: false, reason: 'invalid-format' })
    expect(validateCustomSlug('-team')).toMatchObject({ ok: false, reason: 'invalid-format' })
    expect(validateCustomSlug('team--doc')).toMatchObject({ ok: false, reason: 'invalid-format' })
    expect(validateCustomSlug('Team-Doc')).toMatchObject({ ok: false, reason: 'invalid-format' })
    expect(validateCustomSlug('team_doc')).toMatchObject({ ok: false, reason: 'invalid-format' })
  })

  test('reserves pad-url routes plus server-only admin/settings/notifications, while leaving demo unreserved', () => {
    for (const reserved of [
      'invite',
      'privacy',
      'terms',
      'api',
      'admin',
      'settings',
      'notifications'
    ]) {
      expect(isReservedRenameSlug(reserved)).toBe(true)
    }
    expect(isReservedRenameSlug('demo')).toBe(false)
    expect(isReservedRenameSlug('team-handbook')).toBe(false)
  })
})

describe('checkDocumentSlugAvailability & renameDocumentSlug (#619)', () => {
  test('distinguishes free, same, own, taken (current or alias of another doc), and reserved', async () => {
    const { prisma } = createInMemorySlugPrisma(
      [
        { documentId: DOC_A, slug: 'doc-alpha', ownerId: OWNER_ID },
        { documentId: DOC_B, slug: 'doc-beta', ownerId: OTHER_ID }
      ],
      [
        { slug: 'alpha-old', documentId: DOC_A },
        { slug: 'beta-old', documentId: DOC_B }
      ]
    )

    expect(await checkDocumentSlugAvailability(prisma, DOC_A, OWNER_ID, 'fresh-name')).toEqual({
      status: 'ok',
      name: 'fresh-name',
      availability: 'free'
    })
    expect(await checkDocumentSlugAvailability(prisma, DOC_A, OWNER_ID, 'doc-alpha')).toEqual({
      status: 'ok',
      name: 'doc-alpha',
      availability: 'same'
    })
    expect(await checkDocumentSlugAvailability(prisma, DOC_A, OWNER_ID, 'alpha-old')).toEqual({
      status: 'ok',
      name: 'alpha-old',
      availability: 'own'
    })
    expect(await checkDocumentSlugAvailability(prisma, DOC_A, OWNER_ID, 'doc-beta')).toEqual({
      status: 'ok',
      name: 'doc-beta',
      availability: 'taken'
    })
    expect(await checkDocumentSlugAvailability(prisma, DOC_A, OWNER_ID, 'beta-old')).toEqual({
      status: 'ok',
      name: 'beta-old',
      availability: 'taken'
    })
    expect(await checkDocumentSlugAvailability(prisma, DOC_A, OWNER_ID, 'settings')).toEqual({
      status: 'ok',
      name: 'settings',
      availability: 'reserved'
    })
    expect(await checkDocumentSlugAvailability(prisma, DOC_A, OTHER_ID, 'fresh-name')).toEqual({
      status: 'forbidden'
    })
  })

  test('renames atomically under doc-access then sorted doc-slug locks, invalidates cards, and supports A -> B -> A self-reclaim even at the 20-alias cap', async () => {
    const existingAliases = Array.from({ length: MAX_DOCUMENT_SLUG_ALIASES }, (_, i) => ({
      slug: `old-name-${i + 1}`,
      documentId: DOC_A
    }))
    const { prisma, docs, aliases, locks } = createInMemorySlugPrisma(
      [{ documentId: DOC_A, slug: 'current-slug', ownerId: OWNER_ID }],
      existingAliases
    )
    const forgotten: string[] = []
    const forgetPadCards = async (slug: string) => {
      forgotten.push(slug)
    }

    // At 20 aliases, a brand-new slug hits ALIAS_LIMIT.
    expect(
      await renameDocumentSlug(prisma, DOC_A, OWNER_ID, 'brand-new-slug', { forgetPadCards })
    ).toEqual({ status: 'alias-limit' })

    // Reclaiming one of this document's own old names deletes that alias and inserts current-slug (net count unchanged).
    locks.length = 0
    const reclaimed = await renameDocumentSlug(prisma, DOC_A, OWNER_ID, 'old-name-1', {
      forgetPadCards
    })
    expect(reclaimed).toEqual({
      status: 'ok',
      slug: 'old-name-1',
      previousSlug: 'current-slug'
    })
    expect(docs.get(DOC_A)?.slug).toBe('old-name-1')
    expect(aliases.has('old-name-1')).toBe(false)
    expect(aliases.get('current-slug')?.documentId).toBe(DOC_A)
    expect(forgotten).toEqual(['current-slug', 'old-name-1'])
    // Lock order: doc-access first, then doc-slug sorted lexicographically.
    expect(locks).toEqual([`doc-access:${DOC_A}`, 'doc-slug:current-slug', 'doc-slug:old-name-1'])

    // Same name is an idempotent no-op.
    forgotten.length = 0
    expect(
      await renameDocumentSlug(prisma, DOC_A, OWNER_ID, 'old-name-1', { forgetPadCards })
    ).toEqual({ status: 'ok', slug: 'old-name-1', previousSlug: 'old-name-1' })
    expect(forgotten).toEqual([])
  })

  test('refuses Invite only documents with DOCUMENT_PRIVATE and another document alias with SLUG_TAKEN', async () => {
    const { prisma } = createInMemorySlugPrisma(
      [
        { documentId: DOC_A, slug: 'priv-doc', ownerId: OWNER_ID, generalAccess: 'invite' },
        { documentId: DOC_B, slug: 'pub-doc', ownerId: OWNER_ID, generalAccess: 'edit' }
      ],
      [{ slug: 'claimed-old', documentId: DOC_A }]
    )

    expect(await renameDocumentSlug(prisma, DOC_A, OWNER_ID, 'new-public')).toEqual({
      status: 'document-private'
    })
    expect(await checkDocumentSlugAvailability(prisma, DOC_A, OWNER_ID, 'new-public')).toEqual({
      status: 'document-private'
    })
    expect(await renameDocumentSlug(prisma, DOC_B, OWNER_ID, 'claimed-old')).toEqual({
      status: 'slug-taken'
    })
    expect(await renameDocumentSlug(prisma, DOC_B, OWNER_ID, 'admin')).toEqual({
      status: 'slug-reserved'
    })
  })
})

describe('open-draft hijacking protection and alias HTTP resolution (#619)', () => {
  test('ensureDraftDocumentMetadata allocates a suffixed slug when a rename stole the draft slug or an alias holds it', async () => {
    const { prisma, docs } = createInMemorySlugPrisma(
      [{ documentId: DOC_A, slug: 'other-doc', ownerId: OWNER_ID }],
      [{ slug: 'team-notes', documentId: DOC_A }]
    )

    const result = await ensureDraftDocumentMetadata(prisma, {
      documentId: 'draftDoc00000000001',
      slug: 'team-notes',
      ownerId: OTHER_ID
    })

    expect(result.created).toBe(true)
    expect(result.renamed).toBe(true)
    expect(result.slug).toMatch(/^team-notes-/)
    expect(docs.get('draftDoc00000000001')?.slug).toBe(result.slug!)
  })

  test('GET /api/documents/:docName resolves aliases with matchedAlias=true and returns 404 for trashed aliases', async () => {
    const { prisma, docs } = createInMemorySlugPrisma(
      [{ documentId: DOC_A, slug: 'new-handbook', ownerId: null }],
      [{ slug: 'old-handbook', documentId: DOC_A }]
    )

    const resolved = await getDocumentBySlug(prisma, 'old-handbook', false)
    expect(resolved).toMatchObject({
      documentId: DOC_A,
      slug: 'new-handbook',
      matchedAlias: true
    })

    // Mount router to verify HTTP 200 on live alias, 404 on trashed alias, and slug check/rename routes.
    const auth: MiddlewareHandler = async (c, next) => {
      c.set('user', { sub: OWNER_ID, email: 'owner@example.com', is_anonymous: false })
      c.set('userId', OWNER_ID)
      await next()
    }
    const app = new Hono()
    app.use('*', async (c, next) => {
      c.set('prisma', prisma)
      await next()
    })
    app.route(
      '/api/documents',
      createDocumentsRouter({
        controller: createDocumentsController({
          notifyNewDocument: async () => true,
          getOwnerProfile: async () => null
        }),
        optionalUser: auth,
        optionalPadReader: auth,
        requireUser: auth,
        requireServiceRoleOrUser: auth
      })
    )
    const server = new TestServer(app)

    const liveRes = await server.get('/api/documents/old-handbook')
    expect(liveRes.status).toBe(200)
    expect((await liveRes.json()).data).toMatchObject({
      documentId: DOC_A,
      slug: 'new-handbook',
      matchedAlias: true
    })

    // Trashed document reached via an old alias returns 404 (not draft, not redirect).
    docs.get(DOC_A)!.deletedAt = new Date('2026-12-05T00:00:00.000Z')
    const trashedRes = await server.get('/api/documents/old-handbook')
    expect(trashedRes.status).toBe(404)

    // Restore and make owned to exercise GET /:id/slug/check and PUT /:id/slug over HTTP.
    docs.get(DOC_A)!.deletedAt = null
    docs.get(DOC_A)!.ownerId = OWNER_ID
    const checkRes = await server.get(`/api/documents/${DOC_A}/slug/check?name=old-handbook`)
    expect(checkRes.status).toBe(200)
    expect((await checkRes.json()).data).toEqual({ name: 'old-handbook', status: 'own' })

    const renameRes = await server.put(`/api/documents/${DOC_A}/slug`, { name: 'final-handbook' })
    expect(renameRes.status).toBe(200)
    expect((await renameRes.json()).data).toEqual({
      slug: 'final-handbook',
      previousSlug: 'new-handbook'
    })
  })

  test('reserved slugs are blocked on explicit creation, suffixed on auto-allocation, and still readable for legacy pads', async () => {
    expect(avoidReservedSlug('settings')).toBe('settings-document')
    expect(avoidReservedSlug('team-handbook')).toBe('team-handbook')
    expect(normalizeCreateSlug('Admin', 'DocId123')).toBe('admin-document')
    expect(normalizeCreateSlug('!!!', 'MyFallback_Id')).toBe('myfallbackid')
    expect(normalizeCreateSlug('', '')).toBe('untitled')
    expect(resolveBaseSaveSlug('notifications', 'DocAbc123')).toBe('notifications-document')
    expect(resolveBaseSaveSlug(undefined, 'Doc_Mixed_Case')).toBe('docmixedcase')

    // Legacy document already at `/admin` MUST remain readable via `resolveDocumentBySlug`.
    const { prisma, docs } = createInMemorySlugPrisma([
      { documentId: DOC_A, slug: 'admin', ownerId: OWNER_ID }
    ])
    const legacy = await resolveDocumentBySlug(prisma, 'ADMIN', {
      documentId: true,
      slug: true
    })
    expect(legacy).toMatchObject({ row: { documentId: DOC_A, slug: 'admin' }, matchedAlias: false })

    // Strict creators reject reserved slugs with ConflictError (409).
    await expect(
      createDocument(prisma, { slug: 'settings', title: 'Settings' })
    ).rejects.toMatchObject({ statusCode: 409, message: 'This link name is reserved' })
    await expect(
      createDocumentWithContent(prisma, {
        slug: 'notifications',
        title: 'Notifications',
        content: {
          type: 'doc',
          content: [
            { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] }
          ]
        }
      })
    ).rejects.toMatchObject({ statusCode: 409, message: 'This link name is reserved' })

    // Auto-allocated draft creation suffixes reserved slugs and reports `renamed: true`.
    const draft = await ensureDraftDocumentMetadata(prisma, {
      documentId: 'draftReserved000001',
      slug: 'settings',
      ownerId: OWNER_ID
    })
    expect(draft).toEqual({ created: true, slug: 'settings-document', renamed: true })
    expect(docs.get('draftReserved000001')?.slug).toBe('settings-document')

    // updateDocument create-with-access-flags retries slug collisions OUTSIDE the tx (strict doc-access -> single doc-slug order).
    const { prisma: upPrisma, locks: upLocks } = createInMemorySlugPrisma(
      [{ documentId: DOC_A, slug: 'taken-doc', ownerId: OWNER_ID }],
      [{ slug: 'taken-alias', documentId: DOC_A }]
    )
    ;(upPrisma as any).documentMetadata.create = async (args: {
      data: Record<string, unknown>
    }) => ({
      id: 99,
      createdAt: new Date(),
      updatedAt: new Date(),
      generalAccess: 'edit',
      agentAccessPolicy: 'owner_only',
      disableViewerExport: false,
      allowVisitorCopy: true,
      isPrivate: false,
      readOnly: false,
      deletedAt: null,
      ...args.data
    })
    const created = await updateDocument(
      upPrisma,
      'newDocAccess0000001',
      { slug: 'taken-alias', title: 'Taken', isPrivate: false },
      OWNER_ID,
      OWNER_ID
    )
    expect(created.slug).toMatch(/^taken-alias-/)
    expect(upLocks).toEqual([
      'doc-access:newDocAccess0000001',
      'doc-slug:taken-alias',
      'doc-access:newDocAccess0000001',
      `doc-slug:${created.slug}`
    ])
  })
})
