/**
 * @jest-environment node
 */
import { ProsemirrorTransformer } from '@hocuspocus/transformer'
import { resetHistoryOnSignOut } from '@stores'
import * as Y from 'yjs'

import {
  bindHistoryDecodeCache,
  cacheHistoryWatchItem,
  clearHistoryDecodeCache,
  createHistoryDecodeCache,
  decodeHistorySnapshot,
  estimateClientIdsBytes,
  estimateDecodedDocBytes,
  estimateWatchItemBytes,
  evictHistoryDecodeCacheEntry,
  getCachedHistoryWatchItem,
  getHistoryDecodeCacheStats
} from './historyDecodeCache'

function encodeParagraphDoc(paragraphs: string[], clientId = 42): string {
  const ydoc = new Y.Doc()
  ydoc.clientID = clientId
  const frag = ydoc.getXmlFragment('default')
  for (const text of paragraphs) {
    const p = new Y.XmlElement('paragraph')
    p.insert(0, [new Y.XmlText(text)])
    frag.insert(frag.length, [p])
  }
  const update = Y.encodeStateAsUpdate(ydoc)
  ydoc.destroy()
  return Buffer.from(update).toString('base64')
}

afterEach(() => {
  clearHistoryDecodeCache()
  bindHistoryDecodeCache(undefined)
})

describe('historyDecodeCache', () => {
  it('decodes doc, clientIds, and blockTypes in a single Yjs pass and serves cached hits with 0 re-decodes', () => {
    const transformSpy = jest.spyOn(ProsemirrorTransformer, 'fromYdoc')
    const cache = createHistoryDecodeCache()
    cache.bindDocument('doc-1')

    const payload = encodeParagraphDoc(['Hello world', 'Second block'], 777)

    // First decode (editor apply / Compare / Authors) runs Yjs decode + transform once.
    const first = cache.decode(1, payload)
    expect(first).not.toBeNull()
    expect(first?.blockTypes).toEqual(['paragraph', 'paragraph'])
    expect(first?.clientIds).toEqual([[777], [777]])
    expect(transformSpy).toHaveBeenCalledTimes(1)

    // Subsequent reads (Compare + Authors) return cached references with 0 extra decodes.
    const second = cache.decode(1, payload)
    const third = cache.decode(1, payload)
    expect(second?.doc).toBe(first?.doc)
    expect(second?.clientIds).toBe(first?.clientIds)
    expect(third?.blockTypes).toBe(first?.blockTypes)
    expect(transformSpy).toHaveBeenCalledTimes(1)

    transformSpy.mockRestore()
  })

  it('enforces strict byte accounting including estimateClientIdsBytes and skips oversized entries without evicting existing versions', () => {
    const v1Payload = encodeParagraphDoc(['alpha-v1'], 10)
    const v2Payload = encodeParagraphDoc(['beta-v2'], 20)
    const bigPayload = encodeParagraphDoc(['x'.repeat(2000), 'y'.repeat(2000)], 30)

    // Measure exact single-entry size including clientIds bytes.
    const probe = createHistoryDecodeCache()
    const probeV1 = probe.decode(1, v1Payload)!
    const v1Bytes =
      estimateDecodedDocBytes(probeV1.doc, v1Payload.length) +
      estimateClientIdsBytes(probeV1.clientIds)
    expect(estimateClientIdsBytes(probeV1.clientIds)).toBeGreaterThan(0)
    expect(probe.stats().bytes).toBe(v1Bytes)

    // Budget holds 1 small entry (v1Bytes) but not 2, and rejects bigPayload as oversized.
    const cap = v1Bytes + 64
    const cache = createHistoryDecodeCache({ maxBytes: cap })
    cache.bindDocument('doc-cap')

    const v1Decoded = cache.decode(1, v1Payload)
    expect(v1Decoded).not.toBeNull()
    expect(cache.stats().entries).toBe(1)
    expect(cache.stats().bytes).toBe(v1Bytes)

    // Decoding an oversized version returns decoded content uncached WITHOUT evicting v1.
    const transformSpy = jest.spyOn(ProsemirrorTransformer, 'fromYdoc')
    const huge = cache.decode(99, bigPayload)
    expect(huge).not.toBeNull()
    expect(cache.stats().entries).toBe(1)
    expect(cache.stats().bytes).toBe(v1Bytes)
    expect(transformSpy).toHaveBeenCalledTimes(1)

    // Confirm v1 is STILL cached (same object reference, 0 new decodes).
    const v1Hit = cache.decode(1, v1Payload)
    expect(v1Hit?.doc).toBe(v1Decoded?.doc)
    expect(transformSpy).toHaveBeenCalledTimes(1)

    // Decoding v2 fits within maxBytes by evicting oldest entry (v1).
    expect(cache.decode(2, v2Payload)).not.toBeNull()
    expect(cache.stats().entries).toBe(1)
    expect(cache.stats().bytes).toBeLessThanOrEqual(cap)
    expect(transformSpy).toHaveBeenCalledTimes(2)

    transformSpy.mockRestore()
  })

  it('retains cache on same-documentId bind and wipes on document switch, clear, and SIGNED_OUT', () => {
    const payload = encodeParagraphDoc(['persist check'], 55)

    bindHistoryDecodeCache('doc-a')
    expect(decodeHistorySnapshot(1, payload)).not.toBeNull()
    expect(getHistoryDecodeCacheStats().entries).toBe(1)

    bindHistoryDecodeCache('doc-a')
    expect(getHistoryDecodeCacheStats().entries).toBe(1)

    bindHistoryDecodeCache('doc-b')
    expect(getHistoryDecodeCacheStats().entries).toBe(0)
    expect(getHistoryDecodeCacheStats().bytes).toBe(0)

    expect(decodeHistorySnapshot(2, payload)).not.toBeNull()
    expect(getHistoryDecodeCacheStats().entries).toBe(1)

    // SIGNED_OUT hook wipes module decode cache cleanly.
    resetHistoryOnSignOut()
    expect(getHistoryDecodeCacheStats().entries).toBe(0)
    expect(getHistoryDecodeCacheStats().bytes).toBe(0)
  })

  it('bounds cached history.watch snapshots under the same LRU budget and evicts them on cap, doc switch, and SIGNED_OUT', () => {
    const v1Payload = encodeParagraphDoc(['watch-v1'], 11)
    const v2Payload = encodeParagraphDoc(['watch-v2'], 22)
    const v3Payload = encodeParagraphDoc(['watch-v3'], 33)

    const cache = createHistoryDecodeCache({ maxEntries: 2 })
    cache.bindDocument('doc-watch')

    cache.cacheWatchItem({
      version: 1,
      createdAt: '2026-12-01T10:01:00.000Z',
      commitMessage: 'First',
      data: v1Payload
    })
    expect(cache.decode(1, v1Payload)).not.toBeNull()
    expect(cache.getWatchItem(1)).toEqual({
      version: 1,
      createdAt: '2026-12-01T10:01:00.000Z',
      commitMessage: 'First',
      data: v1Payload
    })

    cache.cacheWatchItem({
      version: 2,
      createdAt: '2026-12-01T10:02:00.000Z',
      data: v2Payload
    })
    expect(cache.stats().entries).toBe(2)

    // Adding v3 evicts oldest entry (v1) atomically — both decoded and watch snapshot are gone.
    cache.cacheWatchItem({
      version: 3,
      createdAt: '2026-12-01T10:03:00.000Z',
      data: v3Payload
    })
    expect(cache.stats().entries).toBe(2)
    expect(cache.getWatchItem(1)).toBeNull()
    expect(cache.getWatchItem(2)?.version).toBe(2)
    expect(cache.getWatchItem(3)?.version).toBe(3)

    // Module singleton helpers clear on evict, doc switch, and SIGNED_OUT.
    bindHistoryDecodeCache('doc-module-a')
    cacheHistoryWatchItem({
      version: 10,
      createdAt: '2026-12-01T10:10:00.000Z',
      data: v1Payload
    })
    expect(getCachedHistoryWatchItem(10)?.version).toBe(10)

    evictHistoryDecodeCacheEntry(10)
    expect(getCachedHistoryWatchItem(10)).toBeNull()

    cacheHistoryWatchItem({
      version: 11,
      createdAt: '2026-12-01T10:11:00.000Z',
      data: v2Payload
    })
    bindHistoryDecodeCache('doc-module-b')
    expect(getCachedHistoryWatchItem(11)).toBeNull()

    cacheHistoryWatchItem({
      version: 12,
      createdAt: '2026-12-01T10:12:00.000Z',
      data: v3Payload
    })
    resetHistoryOnSignOut()
    expect(getCachedHistoryWatchItem(12)).toBeNull()
  })

  it('preserves an already-cached watchItem when a later decode() exceeds maxBytes', () => {
    const payload = encodeParagraphDoc(['paragraph-a', 'paragraph-b', 'paragraph-c'], 77)
    const item = {
      version: 9,
      createdAt: '2026-12-01T10:09:00.000Z',
      data: payload
    }

    const probe = createHistoryDecodeCache()
    const probed = probe.decode(9, payload)!
    const decodedBytes =
      estimateDecodedDocBytes(probed.doc, payload.length) + estimateClientIdsBytes(probed.clientIds)
    const watchItemBytes = estimateWatchItemBytes(item)

    // Pick a budget strictly between watchItemBytes and decodedBytes.
    expect(decodedBytes).toBeGreaterThan(watchItemBytes)
    const cap = watchItemBytes + Math.floor((decodedBytes - watchItemBytes) / 2)
    expect(cap).toBeGreaterThanOrEqual(watchItemBytes)
    expect(cap).toBeLessThan(decodedBytes)

    const cache = createHistoryDecodeCache({ maxBytes: cap })
    cache.bindDocument('doc-oversize-decode')
    cache.cacheWatchItem(item)
    expect(cache.getWatchItem(9)).toEqual(item)
    expect(cache.stats().bytes).toBe(watchItemBytes)

    // Oversized decode returns the decoded doc uncached WITHOUT destroying the cached watchItem.
    const decoded = cache.decode(9, payload)
    expect(decoded).not.toBeNull()
    expect(cache.getWatchItem(9)).toEqual(item)
    expect(cache.stats().entries).toBe(1)
    expect(cache.stats().bytes).toBe(watchItemBytes)
  })
})
