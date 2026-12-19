import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Hocuspocus } from '@hocuspocus/server'
import * as Y from 'yjs'

import { createLiveSnapshotClient } from '../liveSnapshotClient'
import { createLiveSnapshotApp } from '../liveSnapshotRoute'

const SERVICE_KEY = 'test-service-role-secret'

const silentLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {}
} as never

interface FakeRoom extends Y.Doc {
  isLoading: boolean
}

const makeRoom = (opts: {
  text?: string
  isLoading?: boolean
  isDraft?: boolean
  commitMessage?: string
}): FakeRoom => {
  const doc = new Y.Doc() as FakeRoom
  doc.isLoading = opts.isLoading ?? false
  if (opts.text) doc.getText('content').insert(0, opts.text)
  if (opts.isDraft !== undefined) doc.getMap('metadata').set('isDraft', opts.isDraft)
  if (opts.commitMessage) doc.getMap('metadata').set('commitMessage', opts.commitMessage)
  return doc
}

describe('live Yjs snapshot endpoint and client', () => {
  const documents = new Map<string, FakeRoom>()
  const fakeHocuspocus = { documents } as unknown as Hocuspocus
  let server: ReturnType<typeof Bun.serve>
  let baseUrl: string

  beforeAll(() => {
    const app = createLiveSnapshotApp({
      hocuspocus: fakeHocuspocus,
      verifyServiceRole: (header) => header === `Bearer ${SERVICE_KEY}`,
      logger: silentLogger
    })
    server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: app.fetch
    })
    baseUrl = `http://127.0.0.1:${server.port}`
  })

  afterAll(async () => {
    await server.stop(true)
  })

  test('rejects missing or wrong service-role bearer with 401', async () => {
    const res = await fetch(`${baseUrl}/internal/documents/doc-1/snapshot/live`, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong-key' }
    })
    expect(res.status).toBe(401)
  })

  test('returns null when room is unloaded, loading, or still a draft', async () => {
    documents.clear()
    documents.set('loading-doc', makeRoom({ text: 'pending', isLoading: true }))
    documents.set('draft-doc', makeRoom({ text: 'draft', isDraft: true }))

    const client = createLiveSnapshotClient({
      baseUrl,
      serviceRoleKey: SERVICE_KEY,
      logger: silentLogger
    })

    expect(await client.readLiveSnapshot('missing-doc')).toBeNull()
    expect(await client.readLiveSnapshot('loading-doc')).toBeNull()
    expect(await client.readLiveSnapshot('draft-doc')).toBeNull()
  })

  test('returns stripped live Yjs bytes containing unsaved room edits', async () => {
    documents.clear()
    documents.set(
      'open-doc',
      makeRoom({ text: 'unsaved open edits', isDraft: false, commitMessage: 'transient' })
    )

    const client = createLiveSnapshotClient({
      baseUrl,
      serviceRoleKey: SERVICE_KEY,
      logger: silentLogger
    })

    const bytes = await client.readLiveSnapshot('open-doc', 'req-123')
    expect(bytes).not.toBeNull()

    const decoded = new Y.Doc()
    Y.applyUpdate(decoded, bytes!)
    expect(decoded.getText('content').toString()).toBe('unsaved open edits')
    expect(decoded.getMap('metadata').get('isDraft')).toBeUndefined()
    expect(decoded.getMap('metadata').get('commitMessage')).toBeUndefined()
  })

  test('evicts stale roomRegistry owner and falls back to baseUrl, or returns null when unreachable', async () => {
    documents.clear()
    documents.set('routed-doc', makeRoom({ text: 'live on fallback', isDraft: false }))

    const evicted: Array<{ documentId: string; peerUrl: string }> = []
    const deadPort = Bun.serve({ port: 0, fetch: () => new Response('') })
    const deadUrl = `http://127.0.0.1:${deadPort.port}`
    await deadPort.stop(true)

    const client = createLiveSnapshotClient({
      baseUrl,
      serviceRoleKey: SERVICE_KEY,
      logger: silentLogger,
      roomRegistry: {
        lookupOwners: async () => [deadUrl],
        removeOwner: async (documentId, peerUrl) => {
          evicted.push({ documentId, peerUrl })
        }
      }
    })

    const bytes = await client.readLiveSnapshot('routed-doc')
    expect(bytes).not.toBeNull()
    const decoded = new Y.Doc()
    Y.applyUpdate(decoded, bytes!)
    expect(decoded.getText('content').toString()).toBe('live on fallback')
    expect(evicted).toEqual([{ documentId: 'routed-doc', peerUrl: deadUrl }])

    const unreachableClient = createLiveSnapshotClient({
      baseUrl: deadUrl,
      serviceRoleKey: SERVICE_KEY,
      logger: silentLogger,
      timeoutMs: 1_000
    })
    expect(await unreachableClient.readLiveSnapshot('routed-doc')).toBeNull()
  })
})
