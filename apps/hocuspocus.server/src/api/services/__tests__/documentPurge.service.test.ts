import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import type { SupabaseClient } from '@supabase/supabase-js'

import type { PrismaClient } from '../../../generated/prisma/client'
import { deriveDocumentId, INITIAL_EPOCH } from '../../../lib/documentId'
import * as padLinkCards from '../../../lib/padLinkCards'
import { purgeDocumentFootprint } from '../documentPurge.service'
import * as mediaService from '../media.service'

interface StoredDoc {
  documentId: string
  slug: string
  ownerId: string | null
  deletedAt: Date | null
}

const createHarness = (
  initial: StoredDoc | null,
  options?: { restoreBeforeDelete?: boolean; aliases?: string[] }
) => {
  let row: StoredDoc | null = initial ? { ...initial } : null
  let aliasRows = (options?.aliases ?? []).map((slug) => ({ slug }))
  const calls = {
    findUnique: 0,
    rpc: [] as Array<{ fn: string; params: unknown }>,
    publishedEvents: [] as unknown[],
    deleteWhere: [] as unknown[],
    tombstoneUpserts: [] as unknown[],
    epochUpserts: [] as unknown[]
  }

  const matchesWhere = (doc: StoredDoc, where: Record<string, unknown>): boolean => {
    if (where.documentId !== undefined && doc.documentId !== where.documentId) return false
    if (where.ownerId !== undefined && doc.ownerId !== where.ownerId) return false
    const deletedAtFilter = where.deletedAt as { not?: null; lt?: Date } | undefined
    if (deletedAtFilter) {
      if (deletedAtFilter.not === null && doc.deletedAt === null) return false
      if (deletedAtFilter.lt && (!doc.deletedAt || doc.deletedAt >= deletedAtFilter.lt)) {
        return false
      }
    }
    return true
  }

  const tx = {
    documentSlugAlias: {
      findMany: async () => [...aliasRows]
    },
    documentMetadata: {
      deleteMany: async (args: { where: Record<string, unknown> }) => {
        calls.deleteWhere.push(args.where)
        if (options?.restoreBeforeDelete && row) {
          row = { ...row, deletedAt: null }
        }
        if (row && matchesWhere(row, args.where)) {
          row = null
          // Simulate ON DELETE CASCADE on DocumentSlugAlias.
          aliasRows = []
          return { count: 1 }
        }
        return { count: 0 }
      }
    },
    documentPurgeTombstone: {
      upsert: async (args: unknown) => {
        calls.tombstoneUpserts.push(args)
      }
    },
    documentSlugEpoch: {
      findUnique: async () => null,
      upsert: async (args: unknown) => {
        calls.epochUpserts.push(args)
      }
    }
  }

  const prisma = {
    documentMetadata: {
      findUnique: async () => {
        calls.findUnique += 1
        return row ? { ownerId: row.ownerId, deletedAt: row.deletedAt, slug: row.slug } : null
      }
    },
    $transaction: async <T>(fn: (client: typeof tx) => Promise<T>): Promise<T> => fn(tx)
  } as unknown as PrismaClient

  const supabase = {
    rpc: async (fn: string, params: unknown) => {
      calls.rpc.push({ fn, params })
      return { error: null }
    }
  } as unknown as SupabaseClient

  const publishAccessEvent = async (event: unknown) => {
    calls.publishedEvents.push(event)
  }

  return { prisma, supabase, publishAccessEvent, calls, getRow: () => row }
}

let deleteMediaSpy: ReturnType<typeof spyOn>

beforeEach(() => {
  deleteMediaSpy = spyOn(mediaService, 'deleteDocumentMedia').mockResolvedValue(undefined)
})

afterEach(() => {
  deleteMediaSpy.mockRestore()
})

describe('purgeDocumentFootprint', () => {
  const SLUG = 'my-pad'
  const DERIVED_ID = deriveDocumentId(SLUG, INITIAL_EPOCH)

  test('trashedByOwner rejects empty ownerId before touching Prisma or Supabase', async () => {
    const { prisma, supabase, publishAccessEvent, calls } = createHarness({
      documentId: DERIVED_ID,
      slug: SLUG,
      ownerId: 'owner-1',
      deletedAt: new Date('2026-01-01T00:00:00Z')
    })

    const result = await purgeDocumentFootprint(prisma, supabase, {
      documentId: DERIVED_ID,
      slug: SLUG,
      scope: { trashedByOwner: '   ' },
      publishAccessEvent
    })

    expect(result).toEqual({ purged: 0 })
    expect(calls.findUnique).toBe(0)
    expect(calls.rpc).toHaveLength(0)
    expect(deleteMediaSpy).not.toHaveBeenCalled()
    expect(calls.deleteWhere).toHaveLength(0)
  })

  test('trashedByOwner refuses a live document or wrong owner pre-RPC with zero side effects', async () => {
    for (const doc of [
      { documentId: DERIVED_ID, slug: SLUG, ownerId: 'owner-1', deletedAt: null },
      {
        documentId: DERIVED_ID,
        slug: SLUG,
        ownerId: 'owner-2',
        deletedAt: new Date('2026-01-01T00:00:00Z')
      }
    ]) {
      const { prisma, supabase, publishAccessEvent, calls } = createHarness(doc)
      const result = await purgeDocumentFootprint(prisma, supabase, {
        documentId: DERIVED_ID,
        slug: SLUG,
        scope: { trashedByOwner: 'owner-1' },
        publishAccessEvent
      })

      expect(result).toEqual({ purged: 0 })
      expect(calls.findUnique).toBe(1)
      expect(calls.rpc).toHaveLength(0)
      expect(deleteMediaSpy).not.toHaveBeenCalled()
      expect(calls.publishedEvents).toHaveLength(0)
      expect(calls.deleteWhere).toHaveLength(0)
    }
  })

  test('trashedByOwner closes the concurrent Restore TOCTOU race atomically inside deleteMany', async () => {
    const { prisma, supabase, publishAccessEvent, calls, getRow } = createHarness(
      {
        documentId: DERIVED_ID,
        slug: SLUG,
        ownerId: 'owner-1',
        deletedAt: new Date('2026-01-01T00:00:00Z')
      },
      { restoreBeforeDelete: true }
    )

    const result = await purgeDocumentFootprint(prisma, supabase, {
      documentId: DERIVED_ID,
      slug: SLUG,
      scope: { trashedByOwner: 'owner-1' },
      publishAccessEvent
    })

    expect(result).toEqual({ purged: 0 })
    expect(calls.deleteWhere).toEqual([
      { documentId: DERIVED_ID, ownerId: 'owner-1', deletedAt: { not: null } }
    ])
    // Restored row survives and neither tombstone nor slug epoch is mutated.
    expect(getRow()?.deletedAt).toBeNull()
    expect(calls.tombstoneUpserts).toHaveLength(0)
    expect(calls.epochUpserts).toHaveLength(0)
  })

  test('trashedByOwner purges a matching trashed row, writes tombstone, and bumps epoch', async () => {
    const { prisma, supabase, publishAccessEvent, calls, getRow } = createHarness({
      documentId: DERIVED_ID,
      slug: SLUG,
      ownerId: 'owner-1',
      deletedAt: new Date('2026-01-01T00:00:00Z')
    })

    const result = await purgeDocumentFootprint(prisma, supabase, {
      documentId: DERIVED_ID,
      slug: SLUG,
      scope: { trashedByOwner: 'owner-1' },
      publishAccessEvent
    })

    expect(result).toEqual({ purged: 1 })
    expect(getRow()).toBeNull()
    expect(calls.rpc).toHaveLength(1)
    expect(deleteMediaSpy).toHaveBeenCalledWith(DERIVED_ID)
    expect(calls.deleteWhere).toEqual([
      { documentId: DERIVED_ID, ownerId: 'owner-1', deletedAt: { not: null } }
    ])
    expect(calls.tombstoneUpserts).toHaveLength(1)
    expect(calls.epochUpserts).toHaveLength(1)
  })

  test('retention enforces cutoff both pre-RPC and inside tx.documentMetadata.deleteMany', async () => {
    const cutoff = new Date('2026-02-01T00:00:00Z')

    // Tombstone newer than cutoff -> refused pre-RPC.
    const recent = createHarness({
      documentId: DERIVED_ID,
      slug: SLUG,
      ownerId: 'owner-1',
      deletedAt: new Date('2026-02-15T00:00:00Z')
    })
    const refused = await purgeDocumentFootprint(recent.prisma, recent.supabase, {
      documentId: DERIVED_ID,
      slug: SLUG,
      scope: { retention: cutoff },
      publishAccessEvent: recent.publishAccessEvent
    })
    expect(refused).toEqual({ purged: 0 })
    expect(recent.calls.rpc).toHaveLength(0)

    // Tombstone older than cutoff -> deletes with atomic retention predicate.
    const expired = createHarness({
      documentId: DERIVED_ID,
      slug: SLUG,
      ownerId: 'owner-1',
      deletedAt: new Date('2026-01-15T00:00:00Z')
    })
    const purged = await purgeDocumentFootprint(expired.prisma, expired.supabase, {
      documentId: DERIVED_ID,
      slug: SLUG,
      scope: { retention: cutoff },
      publishAccessEvent: expired.publishAccessEvent
    })
    expect(purged).toEqual({ purged: 1 })
    expect(expired.calls.deleteWhere).toEqual([
      { documentId: DERIVED_ID, deletedAt: { not: null, lt: cutoff } }
    ])
  })

  test('livePermanent deletes a live row without a deletedAt predicate', async () => {
    const { prisma, supabase, publishAccessEvent, calls, getRow } = createHarness({
      documentId: DERIVED_ID,
      slug: SLUG,
      ownerId: 'owner-1',
      deletedAt: null
    })

    const result = await purgeDocumentFootprint(prisma, supabase, {
      documentId: DERIVED_ID,
      slug: SLUG,
      scope: { livePermanent: true },
      publishAccessEvent
    })

    expect(result).toEqual({ purged: 1 })
    expect(getRow()).toBeNull()
    expect(calls.findUnique).toBe(0)
    expect(calls.deleteWhere).toEqual([{ documentId: DERIVED_ID }])
    expect(calls.tombstoneUpserts).toHaveLength(1)
    expect(calls.epochUpserts).toHaveLength(1)
  })

  test('reads DocumentSlugAlias rows pre-cascade, bumps original derived slug epoch, and forgets all alias link cards (#619)', async () => {
    const forgetSpy = spyOn(padLinkCards, 'forgetPadCards').mockResolvedValue(undefined)
    try {
      const originalSlug = 'original-derived-name'
      const renamedSlug = 'renamed-handbook'
      const derivedId = deriveDocumentId(originalSlug, INITIAL_EPOCH)

      const { prisma, supabase, publishAccessEvent, calls } = createHarness(
        {
          documentId: derivedId,
          slug: renamedSlug,
          ownerId: 'owner-1',
          deletedAt: new Date('2026-01-01T00:00:00Z')
        },
        { aliases: [originalSlug, 'middle-name'] }
      )

      const result = await purgeDocumentFootprint(prisma, supabase, {
        documentId: derivedId,
        slug: renamedSlug,
        scope: { trashedByOwner: 'owner-1' },
        publishAccessEvent
      })

      expect(result).toEqual({ purged: 1 })
      expect(calls.epochUpserts).toEqual([
        {
          where: { slug: originalSlug },
          create: { slug: originalSlug, epoch: INITIAL_EPOCH + 1 },
          update: { epoch: { increment: 1 } }
        }
      ])
      expect(forgetSpy.mock.calls.map(([s]) => s)).toEqual([
        renamedSlug,
        originalSlug,
        'middle-name'
      ])
    } finally {
      forgetSpy.mockRestore()
    }
  })
})
