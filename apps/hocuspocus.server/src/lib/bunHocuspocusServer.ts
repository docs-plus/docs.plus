import type { Hocuspocus, WebSocketLike } from '@hocuspocus/server'
import type { Server, ServerWebSocket } from 'bun'

import { buildHealthReport, healthRoutes, redisSyncHealth } from './health'
import { checkDatabaseHealth as defaultCheckDatabaseHealth } from './prisma'

export const WS_BACKPRESSURE_CLOSE_CODE = 1001
export const WS_BACKPRESSURE_CLOSE_REASON = 'Backpressure limit exceeded'
export const WS_OVERSIZE_CLOSE_CODE = 1009
export const BUN_OVERSIZE_CLOSE_REASON = 'Received too big message'

// Bun's idle timeout pings silent sockets before Hocuspocus's 30 s timeout expires.
const DEFAULT_WS_IDLE_TIMEOUT_SECONDS = 20

const textEncoder = new TextEncoder()

type HocuspocusClientConnection = ReturnType<Hocuspocus['handleConnection']>

interface BunWsData {
  request: Request
  clientConnection?: HocuspocusClientConnection
}

type BunWsSendData = string | Bun.BufferSource

export interface BunWebSocketLikeTarget {
  readonly readyState: number
  send(data: BunWsSendData): number
  close(code?: number, reason?: string): void
}

export interface WsHealthHandlerOptions {
  hocuspocus: Hocuspocus
  redisWired: boolean
  isDraining: () => boolean
  checkDatabaseHealth?: () => Promise<boolean>
}

export interface StartBunHocuspocusServerOptions {
  hocuspocus: Hocuspocus
  port: number
  hostname?: string
  maxPayloadLength: number
  backpressureLimit?: number
  idleTimeout?: number
  healthHandler?: (req: Request) => Promise<Response | null>
  onClose?: (code: number, reason: string) => void
  onBackpressureDrop?: () => void
}

export interface BunHocuspocusServerHandle {
  server: Server<BunWsData>
  port: number
  maxPayloadLength: number
  /** Stops accepting new upgrades while keeping active sockets open for flush. */
  stopAccepting: () => void
  /** Closes all remaining sockets and releases the listening port. */
  closeAll: () => Promise<void>
}

/**
 * Bun sends 1009 to clients on maxPayloadLength breach but reports 1006 to the
 * server close handler with this reason. Normalize it so metrics count 1009.
 */
export const normalizeBunCloseCode = (code: number, reason: string): number =>
  code === 1006 && reason === BUN_OVERSIZE_CLOSE_REASON ? WS_OVERSIZE_CLOSE_CODE : code

/**
 * Handles the WS process health routes over Web Request/Response.
 * Bare Hocuspocus does not invoke onRequest, so Bun.serve calls this directly.
 */
export const createWsHealthHandler = ({
  hocuspocus,
  redisWired,
  isDraining,
  checkDatabaseHealth = defaultCheckDatabaseHealth
}: WsHealthHandlerOptions): ((req: Request) => Promise<Response | null>) => {
  return async (req: Request): Promise<Response | null> => {
    const pathname = new URL(req.url).pathname

    // Fail Traefik (/health) and container readiness (/health/ready) probes while draining (#709).
    if (isDraining() && (pathname === '/health' || pathname === '/health/ready')) {
      return Response.json({ status: 'draining' }, { status: 503 })
    }

    // Readiness gates on Postgres; Redis is reported but not gated because store() falls back.
    if (pathname === '/health/ready') {
      const dbHealthy = await checkDatabaseHealth()
      return Response.json(
        {
          status: dbHealthy ? 'ready' : 'not ready',
          services: {
            database: dbHealthy ? 'connected' : 'disconnected',
            redis: redisSyncHealth(redisWired)
          }
        },
        { status: dbHealthy ? 200 : 503 }
      )
    }

    const selectPayload = healthRoutes[pathname]
    if (selectPayload) {
      return Response.json(selectPayload(buildHealthReport(hocuspocus, redisWired)), {
        status: 200
      })
    }

    return null
  }
}

/**
 * Adapts Bun's ServerWebSocket to Hocuspocus's WebSocketLike interface.
 * Detects silent send() === 0 backpressure drops and closes the slow socket cleanly.
 */
export const createBunWebSocketAdapter = (
  ws: BunWebSocketLikeTarget,
  options: { onBackpressureDrop?: () => void } = {}
): WebSocketLike => {
  let backpressureClosed = false

  return {
    get readyState() {
      return ws.readyState
    },

    send(data) {
      if (data instanceof Blob) return
      if (ws.readyState !== WebSocket.OPEN) return
      let payload: BunWsSendData
      if (typeof data === 'string' || data instanceof ArrayBuffer) {
        payload = data
      } else if (ArrayBuffer.isView(data)) {
        payload =
          data.buffer instanceof ArrayBuffer
            ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            : Uint8Array.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
      } else {
        payload = Uint8Array.from(new Uint8Array(data))
      }
      const result = ws.send(payload)
      if (result === 0 && !backpressureClosed) {
        backpressureClosed = true
        options.onBackpressureDrop?.()
        ws.close(WS_BACKPRESSURE_CLOSE_CODE, WS_BACKPRESSURE_CLOSE_REASON)
      }
    },

    close(code, reason) {
      if (code === undefined) {
        ws.close()
        return
      }
      ws.close(code, reason)
    }
  }
}

/** Starts a Bun.serve WebSocket server wired directly to a bare Hocuspocus instance. */
export const startBunHocuspocusServer = ({
  hocuspocus,
  port,
  hostname,
  maxPayloadLength,
  backpressureLimit = maxPayloadLength,
  idleTimeout = DEFAULT_WS_IDLE_TIMEOUT_SECONDS,
  healthHandler,
  onClose,
  onBackpressureDrop
}: StartBunHocuspocusServerOptions): BunHocuspocusServerHandle => {
  let acceptingUpgrades = true

  const server = Bun.serve<BunWsData>({
    port,
    ...(hostname ? { hostname } : {}),

    async fetch(req, bunServer) {
      if (healthHandler) {
        const healthResponse = await healthHandler(req)
        if (healthResponse) return healthResponse
      }

      if (!acceptingUpgrades) {
        return new Response('Server is draining', { status: 503 })
      }

      if (bunServer.upgrade(req, { data: { request: req } })) {
        return undefined
      }

      return new Response('Welcome to Hocuspocus!', {
        status: 200,
        headers: { 'Content-Type': 'text/plain' }
      })
    },

    websocket: {
      maxPayloadLength,
      backpressureLimit,
      closeOnBackpressureLimit: false,
      sendPings: true,
      idleTimeout,

      open(ws: ServerWebSocket<BunWsData>) {
        const socketLike = createBunWebSocketAdapter(ws, { onBackpressureDrop })
        ws.data.clientConnection = hocuspocus.handleConnection(socketLike, ws.data.request)
      },

      message(ws: ServerWebSocket<BunWsData>, message: string | Buffer) {
        const bytes = typeof message === 'string' ? textEncoder.encode(message) : message
        ws.data.clientConnection?.handleMessage(bytes)
      },

      pong(ws: ServerWebSocket<BunWsData>) {
        ws.data.clientConnection?.touch()
      },

      close(ws: ServerWebSocket<BunWsData>, code: number, reason: string) {
        const effectiveCode = normalizeBunCloseCode(code, reason)
        onClose?.(effectiveCode, reason)
        ws.data.clientConnection?.handleClose({ code: effectiveCode, reason })
      }
    }
  })

  return {
    server,
    port: server.port ?? port,
    maxPayloadLength,
    stopAccepting() {
      acceptingUpgrades = false
      void server.stop(false)
    },
    async closeAll() {
      acceptingUpgrades = false
      await server.stop(true)
    }
  }
}
