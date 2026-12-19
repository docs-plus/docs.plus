import type { Logger } from 'pino'

import { createRoomRegistryReader } from '../modules/document-content/infra/roomRegistry'
import type { RoomRegistryReader } from '../modules/document-content/types'
import type { RedisClient } from '../types'
import { parseBareHttpOrigin } from './httpOrigin'
import { isRecord } from './isRecord'

/**
 * Sent on routed mutations to a registered room owner. A replica that no longer
 * holds the room refuses with 412 `ROOM_NOT_LOADED` before calling
 * `openDirectConnection`, avoiding a cold duplicate `Y.Doc` load.
 */
export const REQUIRE_LOADED_HEADER = 'x-require-loaded'
export const ROOM_NOT_LOADED_CODE = 'ROOM_NOT_LOADED'

// Only unambiguous pre-connect failures are safe to fail over on a non-idempotent write.
// Timeouts, aborts, and mid-response socket resets may have already mutated the doc.
const PRE_CONNECT_ERROR_CODES = new Set([
  'ConnectionRefused',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
  'FailedToOpenSocket'
])

/** True only when `fetch()` failed before establishing a TCP connection to the peer. */
export const isPreConnectError = (error: unknown): boolean => {
  if (!isRecord(error)) return false
  if (typeof error.code === 'string' && PRE_CONNECT_ERROR_CODES.has(error.code)) return true
  if (error.cause && error.cause !== error) return isPreConnectError(error.cause)
  return false
}

/** Extracts `{ message, code }` from a house error envelope, or `{}` on any other payload. */
export const envelopeError = (body: unknown): { message?: string; code?: string } => {
  if (!isRecord(body) || !isRecord(body.error)) return {}
  const { message, code } = body.error
  return {
    message: typeof message === 'string' ? message : undefined,
    code: typeof code === 'string' ? code : undefined
  }
}

/** True when a peer refused an `x-require-loaded: 1` write because the room is no longer loaded. */
export const isRoomNotLoadedResponse = (hop: { status: number; body: unknown }): boolean =>
  hop.status === 412 && envelopeError(hop.body).code === ROOM_NOT_LOADED_CODE

const originKey = (url: string): string => {
  const parsed = parseBareHttpOrigin(url)
  return parsed ? `${parsed.protocol}//${parsed.host}:${parsed.port}` : url.replace(/\/+$/, '')
}

export interface InternalHopRequest {
  baseUrl: string
  /** Path segments, encoded here so no caller can forget to escape an id. */
  path: string[]
  body: unknown
  serviceRoleKey: string | null
  requestId?: string
  /** Extra internal control headers (e.g. `x-require-loaded`). Cannot override auth or content-type. */
  headers?: Record<string, string>
  timeoutMs: number
}

/**
 * `ok` is a completed round trip at any status, not a successful operation —
 * every hop maps status to its own outcome vocabulary.
 */
export type InternalHopResult =
  { ok: true; status: number; body: unknown } | { ok: false; url: string; error: unknown }

/**
 * POST JSON from the REST process to the WS process's internal listener.
 * Transport hygiene only: bearer, timeout, request-id forwarding and an
 * always-drained body. Status mapping and logging stay with the caller, which
 * knows what a 404 or a 422 means for its own operation.
 */
export const internalHop = async (request: InternalHopRequest): Promise<InternalHopResult> => {
  const base = request.baseUrl.replace(/\/+$/, '')
  const url = `${base}/${request.path.map(encodeURIComponent).join('/')}`

  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      // Never follow redirects on internal hops so the service-role bearer cannot leave the target origin.
      redirect: 'manual',
      headers: {
        ...request.headers,
        'Content-Type': 'application/json',
        Authorization: `Bearer ${request.serviceRoleKey ?? ''}`,
        ...(request.requestId ? { 'x-request-id': request.requestId } : {})
      },
      body: JSON.stringify(request.body),
      signal: AbortSignal.timeout(request.timeoutMs)
    })
  } catch (error) {
    return { ok: false, url, error }
  }

  // Drain before branching, always: a bodyLimit 413 is not JSON, and an
  // unconsumed body holds the keep-alive socket out of the pool under a storm.
  const raw = await response.text().catch(() => '')
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    body = undefined
  }

  return { ok: true, status: response.status, body }
}

export type PeerStep<T> =
  | { kind: 'done'; outcome: T }
  | { kind: 'evict'; outcome: T; dead: boolean }
  | { kind: 'preserve'; outcome: T }

export interface CollabPeerTransportDeps {
  baseUrl: string
  logger: Logger
  /** Optional shared Redis client for multi-replica room-owner routing. */
  redis?: RedisClient | null
  /** Optional explicit peer allowlist for non-DNS multi-replica topologies. */
  allowedPeerUrls?: readonly string[]
  /** Injectable room-owner reader (shares one DNS allowlist cache across REST clients). */
  roomRegistry?: RoomRegistryReader
}

export interface CollabPeerTransport {
  readonly baseKey: string
  routeToOwner: <T>(
    documentId: string,
    tryTarget: (targetUrl: string, isRegisteredPeer: boolean) => Promise<PeerStep<T>>,
    options: {
      skipFallbackIf: (state: { deadOrigins: Set<string>; triedOrigins: Set<string> }) => boolean
      finalize: (fallback: T | null, preserved: T | null, last: T | null) => T
    }
  ) => Promise<T>
}

/**
 * Multi-replica owner-routed transport shared by `contentClient`, `wsVersionsClient`,
 * and `liveSnapshotClient`: looks up Redis room owners, evicts stale/unreachable
 * peers, and falls back to `baseUrl` under each caller's read-vs-mutation policy.
 */
export const createCollabPeerTransport = (deps: CollabPeerTransportDeps): CollabPeerTransport => {
  const baseKey = originKey(deps.baseUrl)
  const roomRegistry: RoomRegistryReader | null =
    deps.roomRegistry ??
    (deps.redis
      ? createRoomRegistryReader({
          redis: deps.redis,
          baseUrl: deps.baseUrl,
          allowedPeerUrls: deps.allowedPeerUrls,
          logger: deps.logger
        })
      : null)

  const forgetStaleOwner = (documentId: string, peerUrl: string): void => {
    if (!roomRegistry) return
    void roomRegistry.removeOwner(documentId, peerUrl).catch(() => {})
  }

  const routeToOwner: CollabPeerTransport['routeToOwner'] = async (
    documentId,
    tryTarget,
    options
  ) => {
    const owners = roomRegistry ? await roomRegistry.lookupOwners(documentId) : []
    const deadOrigins = new Set<string>()
    const triedOrigins = new Set<string>()
    let preserved: Awaited<ReturnType<typeof tryTarget>>['outcome'] | null = null
    let lastOutcome: Awaited<ReturnType<typeof tryTarget>>['outcome'] | null = null

    for (const peerUrl of owners) {
      const key = originKey(peerUrl)
      triedOrigins.add(key)
      const step = await tryTarget(peerUrl, true)
      if (step.kind === 'done') return step.outcome
      if (step.kind === 'evict') {
        forgetStaleOwner(documentId, peerUrl)
        if (step.dead) deadOrigins.add(key)
      } else {
        preserved ??= step.outcome
      }
      lastOutcome = step.outcome
    }

    if (options.skipFallbackIf({ deadOrigins, triedOrigins })) {
      return options.finalize(null, preserved, lastOutcome)
    }
    const fallback = await tryTarget(deps.baseUrl, false)
    return options.finalize(fallback.outcome, preserved, lastOutcome)
  }

  return { baseKey, routeToOwner }
}
