/**
 * @jest-environment node
 */
import { ProsemirrorTransformer } from '@hocuspocus/transformer'
import { resetHistoryOnSignOut } from '@stores'
import * as Y from 'yjs'

import {
  bindHistoryDecodeCache,
  clearHistoryDecodeCache,
  createHistoryDecodeCache,
  decodeHistorySnapshot,
  estimateClientIdsBytes,
  estimateDecodedDocBytes,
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
})
