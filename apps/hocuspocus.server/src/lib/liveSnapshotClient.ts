import type { Logger } from 'pino'

import { config } from '../config/env'
import type { RoomRegistryReader } from '../modules/document-content/types'
import type { RedisClient } from '../types'
import { createCollabPeerTransport, internalHop, isPreConnectError } from './internalHop'
import { isRecord } from './isRecord'
import { largeDecodeGate } from './largeDecodeGate'
import { logger as rootLogger } from './logger'
import { stripSnapshotMetadata } from './snapshotMetadata'

const DEFAULT_LIVE_SNAPSHOT_TIMEOUT_MS = 5_000

export type ReadLiveSnapshot = (
  documentId: string,
  requestId?: string
) => Promise<Uint8Array | null>

export interface LiveSnapshotClientDeps {
  baseUrl: string
  serviceRoleKey: string | null
  logger: Logger
  redis?: RedisClient | null
  allowedPeerUrls?: readonly string[]
  roomRegistry?: RoomRegistryReader
  timeoutMs?: number
}

export interface LiveSnapshotClient {
  readLiveSnapshot: ReadLiveSnapshot
}

type HopOutcome =
  | { status: 'hit'; bytes: Uint8Array }
  | { status: 'not-loaded' }
  | { status: 'pre-connect-failed' }
  | { status: 'error' }

const stripOnRestSide = async (bytes: Uint8Array): Promise<Uint8Array> => {
  const gated = await largeDecodeGate.runSync({ bytes: bytes.byteLength, route: 'duplicate' }, () =>
    stripSnapshotMetadata(bytes)
  )
  return gated.ok ? gated.value : bytes
}

/**
 * Reads live Yjs bytes for a loaded room from the WS process.
 * Fails open to `null` on cold rooms or transport errors so callers fall back to Postgres.
 */
export const createLiveSnapshotClient = (deps: LiveSnapshotClientDeps): LiveSnapshotClient => {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_LIVE_SNAPSHOT_TIMEOUT_MS
  const { baseKey, routeToOwner } = createCollabPeerTransport(deps)

  const readFromTarget = async (
    targetUrl: string,
    documentId: string,
    isRegisteredPeer: boolean,
    requestId?: string
  ): Promise<HopOutcome> => {
    const hop = await internalHop({
      baseUrl: targetUrl,
      path: ['internal', 'documents', documentId, 'snapshot', 'live'],
      body: {},
      serviceRoleKey: deps.serviceRoleKey,
      requestId,
      timeoutMs
    })

    if (!hop.ok) {
      if (isRegisteredPeer && isPreConnectError(hop.error)) {
        deps.logger.warn(
          { err: hop.error, documentId, url: hop.url, ...(requestId ? { requestId } : {}) },
          'Registered room owner unreachable for live snapshot; cleaning stale entry'
        )
        return { status: 'pre-connect-failed' }
      }
      deps.logger.warn(
        { err: hop.error, documentId, url: hop.url, ...(requestId ? { requestId } : {}) },
        'Live snapshot hop failed; falling back to stored snapshot'
      )
      return { status: 'error' }
    }

    if (hop.status !== 200 || !isRecord(hop.body) || !isRecord(hop.body.data)) {
      deps.logger.warn(
        { documentId, status: hop.status, ...(requestId ? { requestId } : {}) },
        'Unexpected live snapshot response; falling back to stored snapshot'
      )
      return { status: 'error' }
    }

    const encoded = hop.body.data.snapshotBase64
    if (encoded === null || encoded === '') return { status: 'not-loaded' }
    if (typeof encoded !== 'string') return { status: 'error' }

    const decoded = Buffer.from(encoded, 'base64')
    if (decoded.byteLength === 0) return { status: 'not-loaded' }

    try {
      return { status: 'hit', bytes: await stripOnRestSide(decoded) }
    } catch (err) {
      deps.logger.warn(
        { err, documentId, ...(requestId ? { requestId } : {}) },
        'Live snapshot strip failed; falling back to stored snapshot'
      )
      return { status: 'error' }
    }
  }

  const readLiveSnapshot: ReadLiveSnapshot = async (documentId, requestId) => {
    if (!deps.serviceRoleKey) return null

    return routeToOwner<Uint8Array | null>(
      documentId,
      async (targetUrl, isPeer) => {
        const result = await readFromTarget(targetUrl, documentId, isPeer, requestId)
        if (result.status === 'hit') return { kind: 'done', outcome: result.bytes }
        if (result.status === 'not-loaded') return { kind: 'evict', outcome: null, dead: false }
        if (result.status === 'pre-connect-failed') {
          return { kind: 'evict', outcome: null, dead: true }
        }
        return { kind: 'preserve', outcome: null }
      },
      {
        skipFallbackIf: ({ triedOrigins }) => triedOrigins.has(baseKey),
        finalize: (fallback) => fallback
      }
    )
  }

  return { readLiveSnapshot }
}

let sharedRegistry: RoomRegistryReader | undefined
let defaultClient: LiveSnapshotClient | null = null

/** Shares the REST process's single `roomRegistry` (and its DNS allowlist cache) with `readLiveSnapshot`. */
export const configureDefaultLiveSnapshotRegistry = (
  roomRegistry: RoomRegistryReader | undefined
): void => {
  sharedRegistry = roomRegistry
  defaultClient = null
}

const getDefaultClient = (): LiveSnapshotClient => {
  if (!defaultClient) {
    defaultClient = createLiveSnapshotClient({
      baseUrl: config.hocuspocus.internalUrl,
      serviceRoleKey: config.supabase.serviceRoleKey ?? null,
      roomRegistry: sharedRegistry,
      logger: rootLogger.child({ module: 'live-snapshot-client' })
    })
  }
  return defaultClient
}

/** Default REST-process helper to fetch live Yjs bytes for an open room. */
export const readLiveSnapshot: ReadLiveSnapshot = (documentId, requestId) =>
  getDefaultClient().readLiveSnapshot(documentId, requestId)
