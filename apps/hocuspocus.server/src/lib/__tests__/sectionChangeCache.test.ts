import { describe, expect, test } from 'bun:test'
import { PREAMBLE_SECTION_KEY, SECTION_PRINT_VERSION } from '@docs.plus/doc-diff'

import { createSectionChangeCache, sectionChangeCacheKey } from '../sectionChangeCache'
import {
  computeDocumentSectionPrintsOutcome,
  diffSectionPrints,
  parseSectionPrints
} from '../sectionPrints'

describe('diffSectionPrints', () => {
  const prints = (s: Record<string, string>, v = SECTION_PRINT_VERSION) => ({ v, s })

  test('detects modified and added headings, skips Preamble, and suppresses re-keys', () => {
    const anchor = prints({
      [PREAMBLE_SECTION_KEY]: 'preamble-old',
      'sec-same': 'h-same',
      'sec-edited': 'h-old',
      'sec-old-key': 'h-rekeyed'
    })
    const head = prints({
      [PREAMBLE_SECTION_KEY]: 'preamble-new',
      'sec-same': 'h-same',
      'sec-edited': 'h-new',
      'sec-new-key': 'h-rekeyed',
      'sec-added': 'h-fresh'
    })

    expect(diffSectionPrints(anchor, head)).toEqual(['sec-edited', 'sec-added'])
  })

  test('returns null on form-version mismatch', () => {
    expect(diffSectionPrints(prints({ a: '1' }, '1:a'), prints({ a: '2' }, '2:a'))).toBeNull()
  })
})

describe('computeDocumentSectionPrintsOutcome and parseSectionPrints', () => {
  const sampleDoc = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Intro preamble' }] },
      {
        type: 'heading',
        attrs: { level: 1, 'toc-id': 'h1' },
        content: [{ type: 'text', text: 'Title' }]
      },
      { type: 'paragraph', content: [{ type: 'text', text: 'Body text' }] }
    ]
  }

  test('computes valid versioned prints including Preamble and enforces byte/section caps', () => {
    const computed = computeDocumentSectionPrintsOutcome(sampleDoc, 512)
    expect(computed.reason).toBeNull()
    expect(computed.prints).not.toBeNull()
    expect(computed.prints?.v).toBe(SECTION_PRINT_VERSION)
    expect(computed.prints?.s[PREAMBLE_SECTION_KEY]).toBeString()
    expect(computed.prints?.s.h1).toBeString()
    expect(parseSectionPrints(computed.prints)).toEqual(computed.prints)

    // Byte cap exceeded -> byte-cap (never throws).
    expect(computeDocumentSectionPrintsOutcome(sampleDoc, 999, { maxBytes: 500 })).toEqual({
      prints: null,
      reason: 'byte-cap'
    })
    // Section cap exceeded -> section-cap (never throws).
    expect(computeDocumentSectionPrintsOutcome(sampleDoc, 100, { maxSections: 1 })).toEqual({
      prints: null,
      reason: 'section-cap'
    })
    // Null json -> invalid-doc.
    expect(computeDocumentSectionPrintsOutcome(null, 100)).toEqual({
      prints: null,
      reason: 'invalid-doc'
    })
  })

  test('rejects malformed stored sectionPrints payloads', () => {
    expect(parseSectionPrints(null)).toBeNull()
    expect(parseSectionPrints({ v: '', s: {} })).toBeNull()
    expect(parseSectionPrints({ v: '1', s: { a: 123 } })).toBeNull()
  })
})

describe('createSectionChangeCache', () => {
  test('enforces LRU capacity and TTL expiry', () => {
    let clock = 1_000
    const cache = createSectionChangeCache({ maxEntries: 2, ttlMs: 60_000, now: () => clock })

    cache.set(sectionChangeCacheKey('doc-a', 1, 2), 'doc-a', ['t1'])
    cache.set(sectionChangeCacheKey('doc-b', 1, 2), 'doc-b', ['t2'])
    // Touch doc-a so doc-b becomes LRU.
    expect(cache.get(sectionChangeCacheKey('doc-a', 1, 2))).toEqual(['t1'])

    cache.set(sectionChangeCacheKey('doc-c', 1, 2), 'doc-c', ['t3'])
    expect(cache.size()).toBe(2)
    expect(cache.get(sectionChangeCacheKey('doc-b', 1, 2))).toBeUndefined()
    expect(cache.get(sectionChangeCacheKey('doc-a', 1, 2))).toEqual(['t1'])

    // Advance past 60 s TTL.
    clock += 60_001
    expect(cache.get(sectionChangeCacheKey('doc-a', 1, 2))).toBeUndefined()
  })

  test('coalesces concurrent misses via single-flight and does not cache null', async () => {
    const cache = createSectionChangeCache()
    const key = sectionChangeCacheKey('doc-a', 1, 5)
    let loads = 0
    let resolveLoad!: (value: string[] | null) => void

    const load = () => {
      loads += 1
      return new Promise<string[] | null>((resolve) => {
        resolveLoad = resolve
      })
    }

    const p1 = cache.getOrLoad(key, 'doc-a', load)
    const p2 = cache.getOrLoad(key, 'doc-a', load)
    resolveLoad(['h1', 'h2'])

    expect(await Promise.all([p1, p2])).toEqual([
      ['h1', 'h2'],
      ['h1', 'h2']
    ])
    expect(loads).toBe(1)
    expect(cache.get(key)).toEqual(['h1', 'h2'])

    // Null result is never cached.
    const nullKey = sectionChangeCacheKey('doc-null', 1, 2)
    expect(await cache.getOrLoad(nullKey, 'doc-null', async () => null)).toBeNull()
    expect(cache.get(nullKey)).toBeUndefined()
  })

  test('evictDocument drops all entries for one document and cancels in-flight cache writes', async () => {
    const cache = createSectionChangeCache()
    cache.set(sectionChangeCacheKey('doc-a', 1, 2), 'doc-a', ['h1'])
    cache.set(sectionChangeCacheKey('doc-a', 1, 3), 'doc-a', ['h1', 'h2'])
    cache.set(sectionChangeCacheKey('doc-b', 1, 2), 'doc-b', ['other'])

    let resolveFlight!: (value: string[]) => void
    const flightKey = sectionChangeCacheKey('doc-a', 2, 4)
    const inFlight = cache.getOrLoad(
      flightKey,
      'doc-a',
      () =>
        new Promise<string[]>((resolve) => {
          resolveFlight = resolve
        })
    )

    const removed = cache.evictDocument('doc-a')
    expect(removed).toBe(2)
    expect(cache.get(sectionChangeCacheKey('doc-a', 1, 2))).toBeUndefined()
    expect(cache.get(sectionChangeCacheKey('doc-b', 1, 2))).toEqual(['other'])

    // Flight settles after eviction -> caller still gets its result, but stale entry is not written to cache.
    resolveFlight(['stale'])
    expect(await inFlight).toEqual(['stale'])
    expect(cache.get(flightKey)).toBeUndefined()
  })
})
