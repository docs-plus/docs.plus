import type { Document } from '@hocuspocus/server'
import { describe, expect, test } from 'bun:test'

import {
  createSectionChangeCache,
  sectionChangeCache,
  sectionChangeCacheKey,
  sectionTimelineCache,
  sectionTimelineCacheKey
} from '../../lib/historySection'
import { handleDocumentChannelMessage } from '../redis-subscriber.extension'

describe('redis-subscriber handleDocumentChannelMessage', () => {
  test('evicts sectionChangeCache on doc:{id}:saved BEFORE checking if the room is loaded', () => {
    const cache = createSectionChangeCache()
    cache.set(sectionChangeCacheKey('unloaded-doc', 1, 2), 'unloaded-doc', ['sec-1'])
    cache.set(sectionChangeCacheKey('other-doc', 1, 2), 'other-doc', ['sec-2'])

    // Unloaded room: instance.documents does NOT contain 'unloaded-doc'.
    const instance = { documents: new Map<string, Document>() }
    handleDocumentChannelMessage(
      instance,
      'doc:unloaded-doc:saved',
      JSON.stringify({ documentId: 'unloaded-doc', version: 3, timestamp: Date.now() }),
      cache
    )

    expect(cache.get(sectionChangeCacheKey('unloaded-doc', 1, 2))).toBeUndefined()
    expect(cache.get(sectionChangeCacheKey('other-doc', 1, 2))).toEqual(['sec-2'])
  })

  test('evicts cache AND broadcasts save confirmation to local connections when room is loaded', () => {
    const cache = createSectionChangeCache()
    cache.set(sectionChangeCacheKey('loaded-doc', 1, 2), 'loaded-doc', ['sec-1'])

    const sent: string[] = []
    const fakeDoc = {
      getConnections: () => [{ sendStateless: (payload: string) => sent.push(payload) }]
    } as unknown as Document
    const instance = { documents: new Map<string, Document>([['loaded-doc', fakeDoc]]) }

    handleDocumentChannelMessage(
      instance,
      'doc:loaded-doc:saved',
      JSON.stringify({ documentId: 'loaded-doc', version: 3, timestamp: 12345 }),
      cache
    )

    expect(cache.get(sectionChangeCacheKey('loaded-doc', 1, 2))).toBeUndefined()
    expect(sent).toHaveLength(1)
    expect(JSON.parse(sent[0]!)).toEqual({
      msg: 'document:saved',
      documentId: 'loaded-doc',
      version: 3,
      timestamp: 12345
    })
  })

  test('default evictor clears BOTH sectionChangeCache and sectionTimelineCache on doc:{id}:saved', () => {
    sectionChangeCache.clear()
    sectionTimelineCache.clear()
    try {
      sectionChangeCache.set(sectionChangeCacheKey('dual-doc', 1, 2), 'dual-doc', ['h1'])
      sectionTimelineCache.set(
        sectionTimelineCacheKey('dual-doc', 2, undefined, 'h1'),
        'dual-doc',
        2,
        {
          baseReply: {
            mode: 'section-timeline',
            tocId: 'h1',
            headVersion: 2,
            entries: [],
            hasMoreOlder: false,
            nextBeforeVersion: null,
            coverage: 'complete',
            oldestTrackedVersion: 1,
            profiles: {}
          },
          formVersion: '1:colwidth,keyId,toc-id',
          headPrint: 'p2',
          anchorWindow: null,
          windowComplete: true
        }
      )
      sectionTimelineCache.set(
        sectionTimelineCacheKey('other-doc', 2, undefined, 'h1'),
        'other-doc',
        2,
        {
          baseReply: {
            mode: 'section-timeline',
            tocId: 'h1',
            headVersion: 2,
            entries: [],
            hasMoreOlder: false,
            nextBeforeVersion: null,
            coverage: 'complete',
            oldestTrackedVersion: 1,
            profiles: {}
          },
          formVersion: '1:colwidth,keyId,toc-id',
          headPrint: 'p2',
          anchorWindow: null,
          windowComplete: true
        }
      )

      const instance = { documents: new Map<string, Document>() }
      handleDocumentChannelMessage(
        instance,
        'doc:dual-doc:saved',
        JSON.stringify({ documentId: 'dual-doc', version: 3, timestamp: Date.now() })
      )

      expect(sectionChangeCache.get(sectionChangeCacheKey('dual-doc', 1, 2))).toBeUndefined()
      expect(sectionTimelineCache.getLatest('dual-doc', undefined, 'h1')).toBeUndefined()
      expect(sectionTimelineCache.getLatest('other-doc', undefined, 'h1')).toBeDefined()
    } finally {
      sectionChangeCache.clear()
      sectionTimelineCache.clear()
    }
  })
})
