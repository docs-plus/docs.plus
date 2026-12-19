import type { Document } from '@hocuspocus/server'
import { describe, expect, spyOn, test } from 'bun:test'

import {
  ACCESS_CHANGED_CLOSE_CODE,
  ACCESS_CHANGED_CLOSE_REASON,
  ACCESS_REMOVED_CLOSE_CODE,
  ACCESS_REMOVED_CLOSE_REASON,
  documentAccessChannel,
  type DocumentAccessEvent,
  handleDocumentAccessEvent,
  isConnectionEvicted,
  isRoomSealed,
  publishDocumentAccessEvent,
  sendToLocalConnections
} from '../accessRealtime'
import { redisLogger } from '../logger'

type FakeConnection = {
  context: { user?: { sub?: string } | null }
  readOnly: boolean
  sent: Record<string, unknown>[]
  closed: number
  wsClosed: Array<{ code: number; reason: string }>
  sendStateless: (payload: string) => void
  close: () => void
  webSocket: { close: (code: number, reason: string) => void }
}

const makeConnection = (sub?: string, initialReadOnly = false): FakeConnection => {
  const conn: FakeConnection = {
    context: sub ? { user: { sub } } : {},
    readOnly: initialReadOnly,
    sent: [],
    closed: 0,
    wsClosed: [],
    sendStateless: (payload: string) => {
      conn.sent.push(JSON.parse(payload) as Record<string, unknown>)
    },
    close: () => {
      conn.closed += 1
    },
    webSocket: {
      close: (code: number, reason: string) => {
        conn.wsClosed.push({ code, reason })
      }
    }
  }
  return conn
}

const makeDocument = (connections: FakeConnection[]): Document =>
  ({ getConnections: () => connections }) as unknown as Document

const sampleEvent = (overrides: Partial<DocumentAccessEvent> = {}): DocumentAccessEvent => ({
  documentId: 'doc-access-1',
  ownerId: 'owner-1',
  timestamp: '2026-12-07T08:00:00.000Z',
  ...overrides
})

describe('publishDocumentAccessEvent', () => {
  test('returns delivered true after publishing JSON to the document access channel', async () => {
    const published: Array<{ channel: string; message: string }> = []
    const event = sampleEvent({ readOnly: true })

    const result = await publishDocumentAccessEvent(event, {
      publish: async (channel, message) => {
        published.push({ channel, message })
        return 1
      }
    })

    expect(result).toEqual({ delivered: true })
    expect(published).toEqual([
      { channel: documentAccessChannel('doc-access-1'), message: JSON.stringify(event) }
    ])
  })

  test('warns and returns delivered false when the Redis publisher is unavailable', async () => {
    const warnSpy = spyOn(redisLogger, 'warn').mockImplementation(() => {})
    try {
      const result = await publishDocumentAccessEvent(sampleEvent({ readOnly: true }), null)

      expect(result).toEqual({ delivered: false })
      expect(warnSpy).toHaveBeenCalledTimes(1)
    } finally {
      warnSpy.mockRestore()
    }
  })

  test('warns and returns delivered false when Redis publish rejects', async () => {
    const warnSpy = spyOn(redisLogger, 'warn').mockImplementation(() => {})
    try {
      const result = await publishDocumentAccessEvent(sampleEvent({ readOnly: true }), {
        publish: async () => {
          throw new Error('redis down')
        }
      })

      expect(result).toEqual({ delivered: false })
      expect(warnSpy).toHaveBeenCalledTimes(1)
    } finally {
      warnSpy.mockRestore()
    }
  })
})

describe('handleDocumentAccessEvent', () => {
  test('broadcasts readOnly frame and closes non-owner sockets with 4410 on readOnly lock and unlock', () => {
    const owner = makeConnection('owner-1', false)
    const peer = makeConnection('peer-2', false)
    const anon = makeConnection(undefined, false)
    const doc = makeDocument([owner, peer, anon])

    handleDocumentAccessEvent(doc, 'doc-access-1', sampleEvent({ readOnly: true }))

    expect(owner.sent).toEqual([{ type: 'readOnly', state: true }])
    expect(peer.sent).toEqual([{ type: 'readOnly', state: true }])
    expect(anon.sent).toEqual([{ type: 'readOnly', state: true }])
    expect(owner.readOnly).toBe(false)
    expect(owner.wsClosed).toEqual([])
    expect(peer.readOnly).toBe(true)
    expect(anon.readOnly).toBe(true)
    expect(peer.wsClosed).toEqual([
      { code: ACCESS_CHANGED_CLOSE_CODE, reason: ACCESS_CHANGED_CLOSE_REASON }
    ])
    expect(anon.wsClosed).toEqual([
      { code: ACCESS_CHANGED_CLOSE_CODE, reason: ACCESS_CHANGED_CLOSE_REASON }
    ])

    handleDocumentAccessEvent(doc, 'doc-access-1', sampleEvent({ readOnly: false }))

    expect(owner.wsClosed).toEqual([])
    expect(peer.readOnly).toBe(false)
    expect(anon.readOnly).toBe(false)
    expect(peer.wsClosed).toHaveLength(2)
    expect(peer.wsClosed[1]).toEqual({
      code: ACCESS_CHANGED_CLOSE_CODE,
      reason: ACCESS_CHANGED_CLOSE_REASON
    })
    expect(anon.wsClosed).toHaveLength(2)
  })

  test('evicts non-owner sockets via close while sparing keptUserIds when legacy isPrivate turns on', () => {
    const owner = makeConnection('owner-1', false)
    const kept = makeConnection('kept-1', false)
    const peer = makeConnection('peer-2', true)
    const doc = makeDocument([owner, kept, peer])

    handleDocumentAccessEvent(
      doc,
      'doc-access-1',
      sampleEvent({ isPrivate: true, readOnly: false, keptUserIds: ['kept-1'] })
    )

    expect(peer.sent).toEqual([
      { type: 'readOnly', state: false },
      { type: 'private', state: true, ownerId: 'owner-1' }
    ])
    expect(peer.wsClosed).toEqual([])
    expect(peer.closed).toBe(1)
    expect(kept.sent).toEqual([{ type: 'readOnly', state: false }])
    expect(kept.wsClosed).toEqual([])
    expect(kept.closed).toBe(0)
    expect(owner.wsClosed).toEqual([])
    expect(owner.closed).toBe(0)
  })

  test('evicts targeted users with accessRemoved frame and 4409 while sparing owner and others', () => {
    const owner = makeConnection('owner-1', false)
    const target = makeConnection('peer-2', false)
    const bystander = makeConnection('peer-3', false)
    const doc = makeDocument([owner, target, bystander])

    handleDocumentAccessEvent(
      doc,
      'doc-access-1',
      sampleEvent({ action: 'access-removed', userIds: ['owner-1', 'peer-2'] })
    )

    expect(target.sent).toEqual([{ type: 'accessRemoved' }])
    expect(target.readOnly).toBe(true)
    expect(target.wsClosed).toEqual([
      { code: ACCESS_REMOVED_CLOSE_CODE, reason: ACCESS_REMOVED_CLOSE_REASON }
    ])
    expect(owner.sent).toEqual([])
    expect(owner.wsClosed).toEqual([])
    expect(bystander.sent).toEqual([])
    expect(bystander.wsClosed).toEqual([])
  })

  test('closes only targeted users with 4410 on access-changed events', () => {
    const owner = makeConnection('owner-1', false)
    const target = makeConnection('peer-2', false)
    const bystander = makeConnection('peer-3', false)
    const doc = makeDocument([owner, target, bystander])

    handleDocumentAccessEvent(
      doc,
      'doc-access-1',
      sampleEvent({ action: 'access-changed', userIds: ['peer-2'], readOnly: true })
    )

    expect(target.readOnly).toBe(true)
    expect(target.wsClosed).toEqual([
      { code: ACCESS_CHANGED_CLOSE_CODE, reason: ACCESS_CHANGED_CLOSE_REASON }
    ])
    expect(owner.wsClosed).toEqual([])
    expect(bystander.wsClosed).toEqual([])
  })

  test('evicts unkept and anonymous sockets with 4409 and reconnects changed kept users with 4410 on invite-only', () => {
    const owner = makeConnection('owner-1', false)
    const keptChanged = makeConnection('kept-changed', false)
    const keptSame = makeConnection('kept-same', false)
    const removed = makeConnection('removed-1', false)
    const anon = makeConnection(undefined, false)
    const doc = makeDocument([owner, keptChanged, keptSame, removed, anon])

    handleDocumentAccessEvent(
      doc,
      'doc-access-1',
      sampleEvent({
        action: 'invite-only',
        generalAccess: 'invite',
        isPrivate: true,
        keptUserIds: ['kept-changed', 'kept-same'],
        changedUserIds: ['kept-changed']
      })
    )

    expect(owner.wsClosed).toEqual([])
    expect(keptSame.wsClosed).toEqual([])
    expect(keptSame.readOnly).toBe(false)
    expect(keptChanged.readOnly).toBe(true)
    expect(keptChanged.wsClosed).toEqual([
      { code: ACCESS_CHANGED_CLOSE_CODE, reason: ACCESS_CHANGED_CLOSE_REASON }
    ])
    expect(removed.sent).toEqual([{ type: 'accessRemoved' }])
    expect(removed.wsClosed).toEqual([
      { code: ACCESS_REMOVED_CLOSE_CODE, reason: ACCESS_REMOVED_CLOSE_REASON }
    ])
    expect(anon.sent).toEqual([{ type: 'accessRemoved' }])
    expect(anon.wsClosed).toEqual([
      { code: ACCESS_REMOVED_CLOSE_CODE, reason: ACCESS_REMOVED_CLOSE_REASON }
    ])
  })

  test('filters sendToLocalConnections by userIds when provided', () => {
    const u1 = makeConnection('u-1')
    const u2 = makeConnection('u-2')
    const doc = makeDocument([u1, u2])

    sendToLocalConnections(doc, { type: 'accessRemoved' }, ['u-2'])

    expect(u1.sent).toEqual([])
    expect(u2.sent).toEqual([{ type: 'accessRemoved' }])
  })

  test('broadcasts non-disconnecting stateless settings updates to local sockets (#832)', () => {
    const owner = makeConnection('owner-1', false)
    const viewer = makeConnection('viewer-2', true)
    const doc = makeDocument([owner, viewer])

    handleDocumentAccessEvent(
      doc,
      'doc-access-1',
      sampleEvent({
        action: 'settings-changed',
        agentAccessPolicy: 'read_only',
        disableViewerExport: true,
        allowVisitorCopy: false
      })
    )

    const expectedFrame = {
      type: 'settings',
      agentAccessPolicy: 'read_only',
      disableViewerExport: true,
      allowVisitorCopy: false
    }
    expect(owner.sent).toEqual([expectedFrame])
    expect(viewer.sent).toEqual([expectedFrame])
    expect(owner.wsClosed).toEqual([])
    expect(viewer.wsClosed).toEqual([])
  })

  test('stamps isConnectionEvicted synchronously before close runs while sparing kept sockets', () => {
    const owner = makeConnection('owner-1', false)
    const evicted = makeConnection('peer-2', false)
    let evictedInsideClose = false
    evicted.webSocket.close = (code, reason) => {
      evictedInsideClose = isConnectionEvicted(evicted)
      evicted.wsClosed.push({ code, reason })
    }
    const doc = makeDocument([owner, evicted])

    expect(isConnectionEvicted(owner)).toBe(false)
    expect(isConnectionEvicted(evicted)).toBe(false)

    handleDocumentAccessEvent(
      doc,
      'doc-access-1',
      sampleEvent({ action: 'access-removed', userIds: ['peer-2'] })
    )

    expect(evictedInsideClose).toBe(true)
    expect(isConnectionEvicted(evicted)).toBe(true)
    expect(isConnectionEvicted(owner)).toBe(false)

    // Purged delete stamps both sealed room and evicted connections before close().
    let deletedInsideClose = false
    owner.close = () => {
      deletedInsideClose = isConnectionEvicted(owner)
      owner.closed += 1
    }
    handleDocumentAccessEvent(doc, 'doc-access-1', sampleEvent({ deleted: true, purged: true }))
    expect(isRoomSealed(doc)).toBe(true)
    expect(deletedInsideClose).toBe(true)
    expect(isConnectionEvicted(owner)).toBe(true)
  })

  test('continues evicting and closing remaining sockets when an earlier socket throws in sendStateless or close', () => {
    // 1. access-removed: socket #1 throws in both sendStateless and webSocket.close; socket #2 still evicted.
    const throwingPeer = makeConnection('peer-1', false)
    throwingPeer.sendStateless = () => {
      throw new Error('socket already closed')
    }
    throwingPeer.webSocket.close = () => {
      throw new Error('close failed')
    }
    const survivorPeer = makeConnection('peer-2', false)
    const doc1 = makeDocument([throwingPeer, survivorPeer])

    handleDocumentAccessEvent(doc1, 'doc-access-1', sampleEvent({ action: 'access-removed' }))

    expect(isConnectionEvicted(throwingPeer)).toBe(true)
    expect(throwingPeer.readOnly).toBe(true)
    expect(isConnectionEvicted(survivorPeer)).toBe(true)
    expect(survivorPeer.readOnly).toBe(true)
    expect(survivorPeer.sent).toEqual([{ type: 'accessRemoved' }])
    expect(survivorPeer.wsClosed).toEqual([
      { code: ACCESS_REMOVED_CLOSE_CODE, reason: ACCESS_REMOVED_CLOSE_REASON }
    ])

    // 2. deleted: socket #1 throws in sendStateless and close; socket #2 still gets deleted frame and close.
    const deadOnDelete = makeConnection('owner-1', false)
    deadOnDelete.sendStateless = () => {
      throw new Error('write EPIPE')
    }
    deadOnDelete.close = () => {
      throw new Error('close threw')
    }
    const peerOnDelete = makeConnection('peer-3', false)
    const doc2 = makeDocument([deadOnDelete, peerOnDelete])

    handleDocumentAccessEvent(doc2, 'doc-access-1', sampleEvent({ deleted: true, purged: true }))

    expect(isConnectionEvicted(deadOnDelete)).toBe(true)
    expect(deadOnDelete.readOnly).toBe(true)
    expect(isConnectionEvicted(peerOnDelete)).toBe(true)
    expect(peerOnDelete.readOnly).toBe(true)
    expect(peerOnDelete.sent).toEqual([{ type: 'deleted', state: true }])
    expect(peerOnDelete.closed).toBe(1)

    // 3. legacy isPrivate: socket #1 throws in sendStateless; still stamped evicted and socket #2 closed.
    const deadOnPrivate = makeConnection('peer-4', false)
    deadOnPrivate.sendStateless = () => {
      throw new Error('broken pipe')
    }
    const peerOnPrivate = makeConnection('peer-5', false)
    const doc3 = makeDocument([deadOnPrivate, peerOnPrivate])

    handleDocumentAccessEvent(doc3, 'doc-access-1', sampleEvent({ isPrivate: true }))

    expect(isConnectionEvicted(deadOnPrivate)).toBe(true)
    expect(deadOnPrivate.readOnly).toBe(true)
    expect(deadOnPrivate.closed).toBe(1)
    expect(isConnectionEvicted(peerOnPrivate)).toBe(true)
    expect(peerOnPrivate.sent).toEqual([{ type: 'private', state: true, ownerId: 'owner-1' }])
    expect(peerOnPrivate.closed).toBe(1)
  })

  test('closes BOTH old and new owners with 4410 on ownership-transferred without setting readOnly (#834)', () => {
    const oldOwner = makeConnection('owner-old', false)
    const newOwner = makeConnection('owner-new', false)
    const bystander = makeConnection('peer-3', false)
    const anon = makeConnection(undefined, false)
    const doc = makeDocument([oldOwner, newOwner, bystander, anon])

    handleDocumentAccessEvent(
      doc,
      'doc-access-1',
      sampleEvent({
        action: 'ownership-transferred',
        ownerId: 'owner-new',
        userIds: ['owner-old', 'owner-new']
      })
    )

    expect(oldOwner.wsClosed).toEqual([
      { code: ACCESS_CHANGED_CLOSE_CODE, reason: ACCESS_CHANGED_CLOSE_REASON }
    ])
    expect(newOwner.wsClosed).toEqual([
      { code: ACCESS_CHANGED_CLOSE_CODE, reason: ACCESS_CHANGED_CLOSE_REASON }
    ])
    expect(oldOwner.readOnly).toBe(false)
    expect(newOwner.readOnly).toBe(false)
    expect(isConnectionEvicted(oldOwner)).toBe(true)
    expect(isConnectionEvicted(newOwner)).toBe(true)
    expect(bystander.wsClosed).toEqual([])
    expect(isConnectionEvicted(bystander)).toBe(false)
    expect(anon.wsClosed).toEqual([])
    expect(isConnectionEvicted(anon)).toBe(false)
  })
})
