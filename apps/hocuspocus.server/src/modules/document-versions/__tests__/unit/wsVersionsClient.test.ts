import { afterAll, describe, expect, test } from 'bun:test'
import type { Logger } from 'pino'

import { REQUIRE_LOADED_HEADER, ROOM_NOT_LOADED_CODE } from '../../../../lib/internalHop'
import { createWsVersionsClient } from '../../infra/wsVersionsClient'

const silentLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
  child: () => silentLogger
} as unknown as Logger

const servers: Array<ReturnType<typeof Bun.serve>> = []
const startPeer = (handler: (req: Request) => Response | Promise<Response>) => {
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: handler })
  servers.push(server)
  return server
}

afterAll(() => {
  for (const server of servers) server.stop(true)
})

const SERVICE_KEY = 'versions-peer-key'

describe('wsVersionsClient multi-replica routing', () => {
  test('routes checkpoint and restore to the registered room owner with x-require-loaded: 1', async () => {
    const fallbackHits: string[] = []
    const ownerHeaders: Array<string | null> = []

    const fallback = startPeer((req) => {
      fallbackHits.push(new URL(req.url).pathname)
      return Response.json({ success: true, data: { documentId: 'doc-1', name: 'wrong' } })
    })

    const owner = startPeer((req) => {
      ownerHeaders.push(req.headers.get(REQUIRE_LOADED_HEADER))
      const path = new URL(req.url).pathname
      if (path.endsWith('/restore')) {
        return Response.json({
          success: true,
          data: { documentId: 'doc-1', restoredFrom: 2, backupVersion: 5 }
        })
      }
      return Response.json({ success: true, data: { documentId: 'doc-1', name: 'Cut 1' } })
    })

    const client = createWsVersionsClient({
      baseUrl: `http://127.0.0.1:${fallback.port}`,
      serviceRoleKey: SERVICE_KEY,
      logger: silentLogger,
      roomRegistry: {
        lookupOwners: async () => [`http://127.0.0.1:${owner.port}`],
        removeOwner: async () => {}
      }
    })

    expect(await client.checkpoint({ documentId: 'doc-1', name: 'Cut 1' })).toEqual({
      status: 'checkpointed'
    })
    expect(await client.restore({ documentId: 'doc-1', version: 2 })).toEqual({
      status: 'reverted',
      restoredFrom: 2,
      backupVersion: 5
    })
    expect(ownerHeaders).toEqual(['1', '1'])
    expect(fallbackHits).toEqual([])
  })

  test('evicts dead and 412 ROOM_NOT_LOADED owners and fails over to live owner or fallback without x-require-loaded', async () => {
    const evicted: Array<{ documentId: string; peerUrl: string }> = []
    const fallbackHeaders: Array<string | null> = []

    const stale = startPeer(() =>
      Response.json(
        { success: false, error: { code: ROOM_NOT_LOADED_CODE, message: 'not loaded' } },
        { status: 412 }
      )
    )
    const fallback = startPeer((req) => {
      fallbackHeaders.push(req.headers.get(REQUIRE_LOADED_HEADER))
      return Response.json({
        success: true,
        data: { documentId: 'doc-2', restoredFrom: 1, backupVersion: 4 }
      })
    })

    // Bind and stop immediately to guarantee a closed port (pre-connect ECONNREFUSED).
    const closed = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('ok') })
    const deadUrl = `http://127.0.0.1:${closed.port}`
    closed.stop(true)
    const staleUrl = `http://127.0.0.1:${stale.port}`

    const client = createWsVersionsClient({
      baseUrl: `http://127.0.0.1:${fallback.port}`,
      serviceRoleKey: SERVICE_KEY,
      logger: silentLogger,
      roomRegistry: {
        lookupOwners: async () => [deadUrl, staleUrl],
        removeOwner: async (documentId, peerUrl) => {
          evicted.push({ documentId, peerUrl })
        }
      }
    })

    const outcome = await client.restore({ documentId: 'doc-2', version: 1 })
    expect(outcome).toEqual({ status: 'reverted', restoredFrom: 1, backupVersion: 4 })
    expect(evicted).toEqual([
      { documentId: 'doc-2', peerUrl: deadUrl },
      { documentId: 'doc-2', peerUrl: staleUrl }
    ])
    expect(fallbackHeaders).toEqual([null])
  })

  test('never fails over to fallback after a post-connect 500 or socket error on a registered owner', async () => {
    let fallbackCalls = 0
    const evicted: string[] = []

    const failingOwner = startPeer(() =>
      Response.json(
        { success: false, error: { code: 'INTERNAL_SERVER_ERROR', message: 'persist failed' } },
        { status: 500 }
      )
    )
    const fallback = startPeer(() => {
      fallbackCalls += 1
      return Response.json({ success: true, data: { documentId: 'doc-3', name: 'double' } })
    })

    const client = createWsVersionsClient({
      baseUrl: `http://127.0.0.1:${fallback.port}`,
      serviceRoleKey: SERVICE_KEY,
      logger: silentLogger,
      roomRegistry: {
        lookupOwners: async () => [`http://127.0.0.1:${failingOwner.port}`],
        removeOwner: async (_docId, peerUrl) => {
          evicted.push(peerUrl)
        }
      }
    })

    expect(await client.checkpoint({ documentId: 'doc-3', name: 'Once' })).toEqual({
      status: 'persist-failed'
    })
    expect(fallbackCalls).toBe(0)
    expect(evicted).toEqual([])
  })
})
