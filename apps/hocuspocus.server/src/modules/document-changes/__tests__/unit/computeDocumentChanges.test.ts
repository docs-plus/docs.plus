import { describe, expect, test } from 'bun:test'
import { TiptapTransformer } from '@hocuspocus/transformer'
import type { Logger } from 'pino'
import * as Y from 'yjs'

import type { PrismaClient } from '../../../../generated/prisma/client'
import { createLargeDecodeGate } from '../../../../lib/largeDecodeGate'
import { migrationExtensions } from '../../../../lib/migration-extensions'
import { cachedInBatch } from '../../../../lib/pgmqConsumer'
import { createComputeDocumentChanges } from '../../domain/computeDocumentChanges'
import type { ComputeOutcome } from '../../types'
import { doc, heading, para, text } from '../fixtures'

const silentLogger = { info: () => {}, warn: () => {}, debug: () => {} } as unknown as Logger

const snapshot = (document: ReturnType<typeof doc>): Uint8Array =>
  Y.encodeStateAsUpdate(TiptapTransformer.toYdoc(document, 'default', migrationExtensions))

const T0 = new Date('2026-12-01T10:00:00.000Z')
const at = (minutes: number): Date => new Date(T0.getTime() + minutes * 60_000)

interface FakeRow {
  id: number
  version: number
  createdAt: Date
  data: Uint8Array
  trigger?: string | null
  triggeredBy?: string | null
}

function makeFakePrisma(
  rows: FakeRow[]
): Pick<PrismaClient, 'documentMetadata' | 'documents' | '$queryRaw'> {
  return {
    documentMetadata: {
      findUnique: async () => ({ deletedAt: null })
    },
    documents: {
      findFirst: async (args: {
        where: { createdAt?: { lte: Date } }
        orderBy?: Array<{ createdAt?: 'asc' | 'desc'; version?: 'asc' | 'desc' }>
      }) => {
        const bound = args.where.createdAt?.lte
        const filtered = bound ? rows.filter((r) => r.createdAt <= bound) : [...rows]
        const asc = args.orderBy?.[0]?.createdAt === 'asc'
        const [row] = filtered.sort((a, b) =>
          asc
            ? a.createdAt.getTime() - b.createdAt.getTime() || a.version - b.version
            : b.createdAt.getTime() - a.createdAt.getTime() || b.version - a.version
        )
        return row ? { id: row.id, version: row.version, createdAt: row.createdAt } : null
      },
      findMany: async (args: { where: { id: { in: number[] } } }) =>
        rows.filter((r) => args.where.id.in.includes(r.id)).map((r) => ({ id: r.id, data: r.data }))
    },
    $queryRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
      const afterVersion = Number(values[1])
      const toVersion = Number(values[2])
      const inWindow = rows.filter((r) => r.version > afterVersion && r.version <= toVersion)
      return [
        {
          versions: inWindow.length,
          triggers: [...new Set(inWindow.map((r) => r.trigger).filter(Boolean))],
          userIds: [...new Set(inWindow.map((r) => r.triggeredBy).filter(Boolean))]
        }
      ]
    }
  } as unknown as Pick<PrismaClient, 'documentMetadata' | 'documents' | '$queryRaw'>
}

const emptyCompute = createComputeDocumentChanges({
  prisma: makeFakePrisma([]),
  logger: silentLogger,
  getOwnerProfiles: async () => []
})

const baseRequest = {
  documentId: 'abcdefghij123456789',
  since: new Date(0),
  until: new Date(),
  scope: 'summary' as const
}

const summaryOf = async () => {
  const outcome = await emptyCompute(baseRequest)
  if (!outcome.ok) throw new Error(`expected a result, got ${outcome.reason}`)
  return outcome.result.summary
}

describe('createComputeDocumentChanges', () => {
  test('gives each call its own summary arrays', () => {
    return summaryOf().then(async (first) => {
      first.triggers.push('poisoned')
      first.contributors.push({
        id: 'leaked',
        avatar_url: null,
        avatar_updated_at: null,
        full_name: null,
        display_name: null
      })
      const second = await summaryOf()
      expect(second.triggers).toEqual([])
      expect(second.contributors).toEqual([])
    })
  })

  test('does not acquire decodeGate on same-anchor or identical-bytes exits', async () => {
    const outcomes: string[] = []
    const gate = createLargeDecodeGate({
      thresholdBytes: 1,
      defaultWaitMs: 0,
      onOutcome: (_route, outcome) => outcomes.push(outcome)
    })

    const bytes = snapshot(doc(heading(1, 'Title', 't1'), para(text('body'))))
    const compute = createComputeDocumentChanges({
      prisma: makeFakePrisma([
        { id: 1, version: 1, createdAt: at(0), data: bytes },
        {
          id: 2,
          version: 2,
          createdAt: at(20),
          data: Uint8Array.from(bytes),
          trigger: 'checkpoint'
        }
      ]),
      logger: silentLogger,
      getOwnerProfiles: async () => [],
      decodeGate: gate
    })

    // same-anchor
    const sameAnchor = await compute({
      documentId: 'doc-1',
      since: at(1),
      until: at(5),
      scope: 'summary'
    })
    expect(sameAnchor.ok).toBe(true)
    expect(outcomes).toEqual([])

    // identical-bytes
    const identicalBytes = await compute({
      documentId: 'doc-1',
      since: at(0),
      until: at(30),
      scope: 'summary'
    })
    expect(identicalBytes.ok).toBe(true)
    expect(outcomes).toEqual([])
  })

  test('never holds decodeGate across DB or getOwnerProfiles HTTP I/O, and gates strictly synchronous decode+diff', async () => {
    const events: string[] = []
    const gate = createLargeDecodeGate({
      thresholdBytes: 1,
      defaultWaitMs: 0,
      onOutcome: (_route, outcome) => events.push(`gate:${outcome}`)
    })

    const v1 = snapshot(doc(heading(1, 'Title', 't1'), para(text('before'))))
    const v2 = snapshot(doc(heading(1, 'Title', 't1'), para(text('after'))))
    const compute = createComputeDocumentChanges({
      prisma: makeFakePrisma([
        { id: 1, version: 1, createdAt: at(0), data: v1 },
        { id: 2, version: 2, createdAt: at(20), data: v2, triggeredBy: 'user-1' }
      ]),
      logger: silentLogger,
      getOwnerProfiles: async (ids) => {
        // Prove the gate is FREE while profile HTTP runs (a probe acquires immediately).
        const probe = await gate.runSync(
          { bytes: 1, route: 'content-read', waitMs: 0 },
          () => 'free'
        )
        expect(probe).toEqual({ ok: true, value: 'free' })
        events.push('profiles')
        return ids.map((id) => ({
          id,
          avatar_url: null,
          avatar_updated_at: null,
          full_name: null,
          display_name: id
        }))
      },
      decodeGate: gate
    })

    const outcome = await compute({
      documentId: 'doc-1',
      since: at(0),
      until: at(30),
      scope: 'summary'
    })
    expect(outcome.ok).toBe(true)
    // Probe ran during profiles (gate:run #1), then compute acquired gate strictly after I/O (gate:run #2).
    expect(events).toEqual(['gate:run', 'profiles', 'gate:run'])
  })

  test('cachedInBatch with shouldCache does not poison sibling recipients on busy outcome', async () => {
    const batchCache = new Map<string, unknown>()
    let calls = 0
    const load = async (): Promise<ComputeOutcome> => {
      calls += 1
      if (calls === 1) return { ok: false, reason: 'busy' }
      return { ok: false, reason: 'not-found' }
    }
    const shouldCache = (o: ComputeOutcome) => o.ok || o.reason !== 'busy'

    const first = await cachedInBatch(batchCache, 'changes:doc-1', load, shouldCache)
    expect(first).toEqual({ ok: false, reason: 'busy' })
    expect(batchCache.has('changes:doc-1')).toBe(false)

    // Sibling recipient retries instead of receiving the cached `'busy'` refusal.
    const second = await cachedInBatch(batchCache, 'changes:doc-1', load, shouldCache)
    expect(second).toEqual({ ok: false, reason: 'not-found' })
    expect(calls).toBe(2)

    // Non-busy outcome stays cached for a third recipient.
    const third = await cachedInBatch(batchCache, 'changes:doc-1', load, shouldCache)
    expect(third).toEqual({ ok: false, reason: 'not-found' })
    expect(calls).toBe(2)
  })

  test('fallbackOnPrunedBaseline diffs from oldest surviving version when version > 1, but keeps version 1 all-added', async () => {
    const v3 = snapshot(doc(heading(1, 'Title', 't1'), para(text('alpha'))))
    const v4 = snapshot(doc(heading(1, 'Title', 't1'), para(text('beta'))))

    const prunedCompute = createComputeDocumentChanges({
      prisma: makeFakePrisma([
        { id: 3, version: 3, createdAt: at(10), data: v3 },
        { id: 4, version: 4, createdAt: at(20), data: v4 }
      ]),
      logger: silentLogger,
      getOwnerProfiles: async () => [],
      fallbackOnPrunedBaseline: true
    })

    // Pruned baseline (oldest is version 3) diffs v3 -> v4 instead of marking whole doc added.
    const diffed = await prunedCompute({
      documentId: 'doc-1',
      since: at(0),
      until: at(30),
      scope: 'headings'
    })
    expect(diffed.ok).toBe(true)
    if (diffed.ok) {
      expect(diffed.result.baseline?.version).toBe(3)
      expect(diffed.result.summary.sectionsAdded).toBe(0)
      expect(diffed.result.summary.sectionsModified).toBe(1)
    }

    // Single surviving pruned row equal to head returns same-anchor (changed: false).
    const same = await prunedCompute({
      documentId: 'doc-1',
      since: at(0),
      until: at(15),
      scope: 'summary'
    })
    expect(same.ok).toBe(true)
    if (same.ok) expect(same.result.changed).toBe(false)

    // Brand-new document starting at version 1 still reads as all-added.
    const brandNewCompute = createComputeDocumentChanges({
      prisma: makeFakePrisma([{ id: 1, version: 1, createdAt: at(10), data: v3 }]),
      logger: silentLogger,
      getOwnerProfiles: async () => [],
      fallbackOnPrunedBaseline: true
    })
    const brandNew = await brandNewCompute({
      documentId: 'doc-1',
      since: at(0),
      until: at(20),
      scope: 'headings'
    })
    expect(brandNew.ok).toBe(true)
    if (brandNew.ok) {
      expect(brandNew.result.baseline).toBeNull()
      expect(brandNew.result.summary.sectionsAdded).toBe(1)
    }

    // `until` before the first row always returns no-head even with fallbackOnPrunedBaseline.
    const noHead = await prunedCompute({
      documentId: 'doc-1',
      since: at(0),
      until: at(5),
      scope: 'summary'
    })
    expect(noHead.ok).toBe(true)
    if (noHead.ok) expect(noHead.result.head).toBeNull()
  })
})
