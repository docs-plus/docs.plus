import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'

import {
  bulkDeleteStale,
  DRY_RUN_IMPACT_CONCURRENCY,
  VIEW_STATS_CHUNK_CONCURRENCY,
  VIEW_STATS_CHUNK_SIZE
} from '../../src/api/services/adminStaleDocuments.service'
import * as documentPurgeService from '../../src/api/services/documentPurge.service'
import { config } from '../../src/config/env'
import type { PrismaClient } from '../../src/generated/prisma/client'

const SLUG = 'old-pad'

// One candidate that would score 100 with zero views, so a swallowed read
// failure would carry it into the purge.
const oldCandidate = {
  id: 1,
  slug: SLUG,
  documentId: 'DOC-1',
  title: 'Old pad',
  ownerId: null,
  isPrivate: false,
  readOnly: false,
  createdAt: new Date('2025-01-01'),
  updatedAt: new Date('2025-01-01'),
  versionCount: 1,
  headBytes: 1024,
  totalVersionBytes: 1024n
}

const prisma = {
  documentMetadata: {
    findMany: async () => [oldCandidate]
  }
} as unknown as PrismaClient

const supabaseConfig = config.supabase as { url: string }
const originalUrl = supabaseConfig.url

let purgeSpy: ReturnType<typeof spyOn>

beforeEach(() => {
  purgeSpy = spyOn(documentPurgeService, 'purgeDocumentFootprint').mockResolvedValue({
    purged: 1
  })
})

afterEach(() => purgeSpy.mockRestore())

describe('bulkDeleteStale when the view-stats read fails', () => {
  afterEach(() => {
    supabaseConfig.url = originalUrl
  })

  test('rejects on a 500 and purges nothing', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ message: 'boom' }), { status: 500 })
    )
    try {
      await expect(bulkDeleteStale(prisma, [SLUG], false)).rejects.toThrow('status 500')
      expect(purgeSpy).not.toHaveBeenCalled()
    } finally {
      fetchSpy.mockRestore()
    }
  })

  test('rejects when the Supabase URL is unset and purges nothing', async () => {
    supabaseConfig.url = ''
    await expect(bulkDeleteStale(prisma, [SLUG], false)).rejects.toThrow('not set')
    expect(purgeSpy).not.toHaveBeenCalled()
  })
})

describe('bulkDeleteStale safety guards', () => {
  test('refuses pads younger than the 7-day hard floor even with zero views', async () => {
    const freshPad = {
      ...oldCandidate,
      slug: 'brand-new-pad',
      documentId: 'DOC-FRESH',
      createdAt: new Date(),
      updatedAt: new Date()
    }
    const freshPrisma = {
      documentMetadata: {
        findMany: async () => [freshPad]
      }
    } as unknown as PrismaClient

    const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify([]), { status: 200 })
    )
    try {
      const result = await bulkDeleteStale(freshPrisma, [freshPad.slug], false)
      expect(purgeSpy).not.toHaveBeenCalled()
      expect(result.failedDocuments).toEqual([
        { slug: freshPad.slug, error: 'Document is not currently stale' }
      ])
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

// Exceeds one RPC chunk so the viewed pad sits in the second chunk.
describe('bulkDeleteStale over more ids than one read carries', () => {
  const totalCount = VIEW_STATS_CHUNK_SIZE + 50
  const candidates = Array.from({ length: totalCount }, (_, i) => ({
    ...oldCandidate,
    id: i + 1,
    slug: `pad-${i}`,
    documentId: `DOC-${i}`
  }))
  const VIEWED = candidates[VIEW_STATS_CHUNK_SIZE + 10]
  const manyPrisma = {
    documentMetadata: {
      findMany: async () => candidates
    }
  } as unknown as PrismaClient

  test('reads in POST RPC chunks and keeps the viewed pad from the second chunk', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (
      _url: string,
      init?: RequestInit
    ) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { p_slugs: string[] }
      expect(parsed.p_slugs.length).toBeLessThanOrEqual(VIEW_STATS_CHUNK_SIZE)
      const rows = parsed.p_slugs.includes(VIEWED.documentId.toLowerCase())
        ? [{ document_slug: VIEWED.documentId.toLowerCase(), views_7d: 5, views_30d: 10 }]
        : []
      return new Response(JSON.stringify(rows), { status: 200 })
    }) as unknown as typeof fetch)
    try {
      const result = await bulkDeleteStale(manyPrisma, [VIEWED.slug], false)
      expect(fetchSpy).toHaveBeenCalledTimes(2)
      expect(purgeSpy).not.toHaveBeenCalled()
      expect(result.failedDocuments).toEqual([
        { slug: VIEWED.slug, error: 'Document is not currently stale' }
      ])
    } finally {
      fetchSpy.mockRestore()
    }
  })

  test('rejects when only the second chunk fails and purges nothing', async () => {
    let call = 0
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
      (async () =>
        new Response('[]', { status: ++call === 2 ? 502 : 200 })) as unknown as typeof fetch
    )
    try {
      await expect(bulkDeleteStale(manyPrisma, [candidates[0].slug], false)).rejects.toThrow(
        'status 502'
      )
      expect(purgeSpy).not.toHaveBeenCalled()
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe('bulkDeleteStale bounded concurrency and fail-closed abort', () => {
  // 6 chunks (> VIEW_STATS_CHUNK_CONCURRENCY of 4) so concurrency cap and early abort are observable.
  const chunkCount = VIEW_STATS_CHUNK_CONCURRENCY + 2
  const manyChunkCandidates = Array.from(
    { length: VIEW_STATS_CHUNK_SIZE * (chunkCount - 1) + 10 },
    (_, i) => ({
      ...oldCandidate,
      id: i + 1,
      slug: `chunk-pad-${i}`,
      documentId: `CHUNK-DOC-${i}`
    })
  )
  const manyChunksPrisma = {
    documentMetadata: {
      findMany: async () => manyChunkCandidates
    }
  } as unknown as PrismaClient

  test('bounds view-stats RPC fan-out to VIEW_STATS_CHUNK_CONCURRENCY (4)', async () => {
    let active = 0
    let peak = 0
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async () => {
      active++
      peak = Math.max(peak, active)
      await Bun.sleep(10)
      active--
      return new Response('[]', { status: 200 })
    }) as unknown as typeof fetch)

    try {
      const result = await bulkDeleteStale(manyChunksPrisma, [manyChunkCandidates[0].slug], false)
      expect(fetchSpy).toHaveBeenCalledTimes(chunkCount)
      expect(peak).toBeGreaterThan(1)
      expect(peak).toBeLessThanOrEqual(VIEW_STATS_CHUNK_CONCURRENCY)
      expect(result.deleted).toBe(1)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  test('aborts remaining view-stats chunks on first failure and purges nothing', async () => {
    let dispatched = 0
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async () => {
      const current = ++dispatched
      if (current === 2) {
        return new Response('[]', { status: 503 })
      }
      await Bun.sleep(15)
      return new Response('[]', { status: 200 })
    }) as unknown as typeof fetch)

    try {
      await expect(
        bulkDeleteStale(manyChunksPrisma, [manyChunkCandidates[0].slug], false)
      ).rejects.toThrow('status 503')
      expect(purgeSpy).not.toHaveBeenCalled()
      // Only the first concurrent wave (<= 4 chunks) should start; chunks 5-6 must not fire.
      expect(dispatched).toBeLessThanOrEqual(VIEW_STATS_CHUNK_CONCURRENCY)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  const dryRunCount = DRY_RUN_IMPACT_CONCURRENCY * 2 + 2
  const dryRunCandidates = Array.from({ length: dryRunCount }, (_, i) => ({
    ...oldCandidate,
    id: i + 1,
    slug: `dry-pad-${i}`,
    documentId: `DRY-DOC-${i}`
  }))
  const dryRunPrisma = {
    documentMetadata: {
      findMany: async () => dryRunCandidates
    }
  } as unknown as PrismaClient

  test('bounds dryRun chat-impact RPC fan-out to DRY_RUN_IMPACT_CONCURRENCY (5) and preserves order', async () => {
    let activeImpact = 0
    let peakImpact = 0
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (
      input: RequestInfo | URL,
      init?: RequestInit
    ) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('get_document_view_stats_batch')) {
        return new Response('[]', { status: 200 })
      }
      if (url.includes('get_document_chat_deletion_impact')) {
        activeImpact++
        peakImpact = Math.max(peakImpact, activeImpact)
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { p_document_id: string }
        const index = Number(parsed.p_document_id.replace('DRY-DOC-', ''))
        await Bun.sleep(10)
        activeImpact--
        return new Response(
          JSON.stringify({
            channels: 1,
            messages: index,
            members: 2,
            mediaBytes: 0,
            mediaObjects: 0
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }) as unknown as typeof fetch)

    try {
      const result = await bulkDeleteStale(
        dryRunPrisma,
        dryRunCandidates.map((c) => c.slug),
        true
      )
      expect(result.dryRun).toBe(true)
      expect(purgeSpy).not.toHaveBeenCalled()
      expect(peakImpact).toBeGreaterThan(1)
      expect(peakImpact).toBeLessThanOrEqual(DRY_RUN_IMPACT_CONCURRENCY)
      expect('impact' in result && result.impact.map((item) => item.slug)).toEqual(
        dryRunCandidates.map((c) => c.slug)
      )
      expect('impact' in result && result.impact.map((item) => item.messages)).toEqual(
        dryRunCandidates.map((_, i) => i)
      )
    } finally {
      fetchSpy.mockRestore()
    }
  })

  test('aborts remaining dryRun chat-impact calls and rejects when one RPC fails', async () => {
    let impactDispatched = 0
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (
      input: RequestInfo | URL
    ) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('get_document_view_stats_batch')) {
        return new Response('[]', { status: 200 })
      }
      if (url.includes('get_document_chat_deletion_impact')) {
        const current = ++impactDispatched
        if (current === 2) {
          return new Response(JSON.stringify({ message: 'rpc timeout' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' }
          })
        }
        await Bun.sleep(15)
        return new Response(
          JSON.stringify({
            channels: 0,
            messages: 0,
            members: 0,
            mediaBytes: 0,
            mediaObjects: 0
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }) as unknown as typeof fetch)

    try {
      await expect(
        bulkDeleteStale(
          dryRunPrisma,
          dryRunCandidates.map((c) => c.slug),
          true
        )
      ).rejects.toThrow('rpc timeout')
      expect(purgeSpy).not.toHaveBeenCalled()
      expect(impactDispatched).toBeLessThanOrEqual(DRY_RUN_IMPACT_CONCURRENCY)
    } finally {
      fetchSpy.mockRestore()
    }
  })
})
