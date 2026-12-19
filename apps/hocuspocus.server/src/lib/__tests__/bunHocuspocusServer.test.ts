import { describe, expect, test } from 'bun:test'
import { Hocuspocus } from '@hocuspocus/server'

import {
  BUN_OVERSIZE_CLOSE_REASON,
  createBunWebSocketAdapter,
  createWsHealthHandler,
  normalizeBunCloseCode,
  startBunHocuspocusServer,
  WS_BACKPRESSURE_CLOSE_CODE,
  WS_BACKPRESSURE_CLOSE_REASON,
  WS_OVERSIZE_CLOSE_CODE
} from '../bunHocuspocusServer'

describe('normalizeBunCloseCode', () => {
  test('maps Bun 1006 + oversize reason to RFC 6455 1009 and leaves all other closes untouched', () => {
    expect(normalizeBunCloseCode(1006, BUN_OVERSIZE_CLOSE_REASON)).toBe(WS_OVERSIZE_CLOSE_CODE)
    expect(normalizeBunCloseCode(1006, '')).toBe(1006)
    expect(normalizeBunCloseCode(1000, '')).toBe(1000)
    expect(normalizeBunCloseCode(1008, 'Sync byte budget exceeded')).toBe(1008)
  })
})

describe('createBunWebSocketAdapter', () => {
  test('closes once with 1001 and notifies onBackpressureDrop when ws.send returns 0', () => {
    const closes: Array<{ code?: number; reason?: string }> = []
    let drops = 0
    const adapter = createBunWebSocketAdapter(
      {
        readyState: WebSocket.OPEN,
        send: () => 0,
        close: (code, reason) => closes.push({ code, reason })
      },
      { onBackpressureDrop: () => (drops += 1) }
    )

    // Back-to-back dropped frames must only log/count/close once.
    adapter.send(new Uint8Array([1, 2, 3]))
    adapter.send(new Uint8Array([4, 5, 6]))

    expect(drops).toBe(1)
    expect(closes).toEqual([
      { code: WS_BACKPRESSURE_CLOSE_CODE, reason: WS_BACKPRESSURE_CLOSE_REASON }
    ])
  })

  test('does not trigger backpressure drop on queued (-1), sent (>0), or closed sockets', () => {
    const closes: Array<{ code?: number; reason?: string }> = []
    let drops = 0
    const returns = [-1, 42]
    let readyState: number = WebSocket.OPEN

    const adapter = createBunWebSocketAdapter(
      {
        get readyState() {
          return readyState
        },
        send: () => returns.shift() ?? 0,
        close: (code, reason) => closes.push({ code, reason })
      },
      { onBackpressureDrop: () => (drops += 1) }
    )

    adapter.send(new Uint8Array([1]))
    adapter.send(new Uint8Array([2]))
    readyState = WebSocket.CLOSED
    adapter.send(new Uint8Array([3]))

    expect(drops).toBe(0)
    expect(closes).toEqual([])
  })
})

describe('startBunHocuspocusServer', () => {
  test('serves health endpoints, handles draining 503, and normalizes oversize frame closes to 1009', async () => {
    let draining = false
    let dbHealthy = true
    let dbChecks = 0
    const serverCloses: Array<{ code: number; reason: string }> = []

    const hocuspocus = new Hocuspocus({ quiet: true })
    const wsServer = startBunHocuspocusServer({
      hocuspocus,
      port: 0,
      maxPayloadLength: 1024,
      healthHandler: createWsHealthHandler({
        hocuspocus,
        redisWired: false,
        isDraining: () => draining,
        checkDatabaseHealth: async () => {
          dbChecks += 1
          return dbHealthy
        }
      }),
      onClose: (code, reason) => serverCloses.push({ code, reason })
    })

    try {
      const base = `http://127.0.0.1:${wsServer.port}`

      const root = await fetch(`${base}/`)
      expect(root.status).toBe(200)
      expect(await root.text()).toBe('Welcome to Hocuspocus!')

      const health = await fetch(`${base}/health`)
      expect(health.status).toBe(200)
      expect(((await health.json()) as { status: string }).status).toBe('ok')

      const readyOk = await fetch(`${base}/health/ready`)
      expect(readyOk.status).toBe(200)
      expect(dbChecks).toBe(1)

      dbHealthy = false
      const readyDown = await fetch(`${base}/health/ready`)
      expect(readyDown.status).toBe(503)
      expect(dbChecks).toBe(2)

      draining = true
      const drainReady = await fetch(`${base}/health/ready`)
      expect(drainReady.status).toBe(503)
      expect(await drainReady.json()).toEqual({ status: 'draining' })
      // Draining must short-circuit before querying Postgres.
      expect(dbChecks).toBe(2)

      // Oversize frame (> 1024 B) closes client with 1009 and server onClose sees normalized 1009.
      const clientCloseCode = await new Promise<number>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${wsServer.port}`)
        const timer = setTimeout(() => reject(new Error('oversize close timed out')), 3_000)
        ws.onopen = () => ws.send(new Uint8Array(4096))
        ws.onclose = (event) => {
          clearTimeout(timer)
          resolve(event.code)
        }
      })

      expect(clientCloseCode).toBe(WS_OVERSIZE_CLOSE_CODE)
      const waitDeadline = Date.now() + 1_000
      while (serverCloses.length === 0 && Date.now() < waitDeadline) await Bun.sleep(10)
      expect(serverCloses[0]?.code).toBe(WS_OVERSIZE_CLOSE_CODE)
    } finally {
      wsServer.stopAccepting()
      await hocuspocus.destroy()
      await wsServer.closeAll()
    }
  })
})
