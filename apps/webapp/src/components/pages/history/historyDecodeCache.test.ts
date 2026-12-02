/**
 * @jest-environment node
 */
import {
  bindHistoryDecodeCache,
  clearHistoryDecodeCache,
  estimateDecodedDocBytes,
  getCachedProsemirrorFromHistoryYdoc,
  getHistoryDecodeCacheStats,
  HISTORY_DECODE_CACHE_MAX_BYTES
} from './historyDecodeCache'

jest.mock('./helpers', () => ({
  decodeHistoryYdoc: jest.fn(),
  tryGetProsemirrorFromHistoryYdoc: jest.fn((raw: string) => ({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: raw }] }]
  }))
}))

afterEach(() => {
  clearHistoryDecodeCache()
  bindHistoryDecodeCache(undefined)
})

describe('historyDecodeCache', () => {
  it('enforces the 16 MB byte cap by evicting oldest entries and skipping oversized docs', () => {
    bindHistoryDecodeCache('doc-cap')

    // Each 5M-char string -> ~10 MB estimated UTF-16 bytes; second entry (~20 MB > 16 MB) must evict first.
    const tenMbChars = 'a'.repeat(5 * 1024 * 1024)
    expect(estimateDecodedDocBytes({ text: tenMbChars })).toBeGreaterThan(9 * 1024 * 1024)

    getCachedProsemirrorFromHistoryYdoc(1, tenMbChars)
    const afterOne = getHistoryDecodeCacheStats()
    expect(afterOne.entries).toBe(1)
    expect(afterOne.bytes).toBeLessThanOrEqual(HISTORY_DECODE_CACHE_MAX_BYTES)

    getCachedProsemirrorFromHistoryYdoc(2, tenMbChars)
    const afterTwo = getHistoryDecodeCacheStats()
    expect(afterTwo.entries).toBe(1)
    expect(afterTwo.bytes).toBeLessThanOrEqual(HISTORY_DECODE_CACHE_MAX_BYTES)

    // A single entry exceeding 16 MB returns decoded content without being retained in cache.
    const hugeChars = 'b'.repeat(9 * 1024 * 1024)
    const decoded = getCachedProsemirrorFromHistoryYdoc(3, hugeChars)
    expect(decoded).not.toBeNull()
    expect(getHistoryDecodeCacheStats().bytes).toBeLessThanOrEqual(HISTORY_DECODE_CACHE_MAX_BYTES)
  })

  it('keeps cache on same-documentId bind and wipes on document switch or clearHistoryDecodeCache', () => {
    bindHistoryDecodeCache('doc-a')
    getCachedProsemirrorFromHistoryYdoc(1, 'hello')
    expect(getHistoryDecodeCacheStats().entries).toBe(1)

    bindHistoryDecodeCache('doc-a')
    expect(getHistoryDecodeCacheStats().entries).toBe(1)

    bindHistoryDecodeCache('doc-b')
    expect(getHistoryDecodeCacheStats().entries).toBe(0)

    getCachedProsemirrorFromHistoryYdoc(2, 'world')
    expect(getHistoryDecodeCacheStats().entries).toBe(1)
    clearHistoryDecodeCache()
    expect(getHistoryDecodeCacheStats().entries).toBe(0)
    expect(getHistoryDecodeCacheStats().bytes).toBe(0)
  })
})
