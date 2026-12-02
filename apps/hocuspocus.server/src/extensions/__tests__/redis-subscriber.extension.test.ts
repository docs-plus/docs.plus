import { describe, expect, test } from 'bun:test'

import { createSectionChangeCache, sectionChangeCacheKey } from '../../lib/sectionChangeCache'
import { handleDocumentChannelMessage } from '../redis-subscriber.extension'

describe('redis-subscriber handleDocumentChannelMessage', () => {
  test('evicts sectionChangeCache on doc:{id}:saved BEFORE checking if the room is loaded', () => {
    const cache = createSectionChangeCache()
    cache.set(sectionChangeCacheKey('unloaded-doc', 1, 2), 'unloaded-doc', ['sec-1'])
    cache.set(sectionChangeCacheKey('other-doc', 1, 2), 'other-doc', ['sec-2'])

    // Unloaded room: instance.documents does NOT contain 'unloaded-doc'.
    const instance = { documents: new Map<string, any>() }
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
    }
    const instance = { documents: new Map([['loaded-doc', fakeDoc]]) }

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
})
