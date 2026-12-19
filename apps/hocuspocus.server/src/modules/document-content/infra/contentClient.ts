import type { JSONContent } from '@tiptap/core'
import type { Logger } from 'pino'

import type { PrismaClient } from '../../../generated/prisma/client'
import {
  createCollabPeerTransport,
  envelopeError,
  internalHop,
  isPreConnectError,
  isRoomNotLoadedResponse,
  REQUIRE_LOADED_HEADER
} from '../../../lib/internalHop'
import { isRecord } from '../../../lib/isRecord'
import { largeDecodeGate } from '../../../lib/largeDecodeGate'
import type { RedisClient } from '../../../types'
import { emptyContent, readContent } from '../domain/readContent'
import type { ApplyRequest, ContentReadOutcome, RoomRegistryReader, WsApplyOutcome } from '../types'
import { DOCUMENT_BUSY_CODE, NOT_CONFIRMED_CODE, WS_APPLY_TIMEOUT_MS } from '../types'
import { findHeadRow } from './contentStore'

export { isPreConnectError }

export interface ContentClient {
  apply: (request: ApplyRequest) => Promise<WsApplyOutcome>
  read: (documentId: string, requestId?: string) => Promise<ContentReadOutcome>
}

export interface ContentClientDeps {
  baseUrl: string
  serviceRoleKey: string | null
  prisma: PrismaClient
  logger: Logger
  /** Shared Redis client for multi-replica room-owner routing (#816). */
  redis?: RedisClient | null
  /** Explicit peer origin allowlist for non-DNS multi-replica topologies. */
  allowedPeerUrls?: readonly string[]
  /** Injectable room-owner reader (defaults to Redis-backed reader when `redis` is passed). */
  roomRegistry?: RoomRegistryReader
}

const dataField = (body: unknown): Record<string, unknown> | undefined =>
  isRecord(body) && isRecord(body.data) ? body.data : undefined

const reqMeta = (meta: Record<string, unknown>, requestId?: string): Record<string, unknown> =>
  requestId ? { ...meta, requestId } : meta

/** REST → WS hop. Transport and envelope failures both collapse to `unreachable` (503). */
export const createContentClient = (deps: ContentClientDeps): ContentClient => {
  const { baseKey, routeToOwner } = createCollabPeerTransport(deps)

  const applyToTarget = async (
    targetUrl: string,
    documentId: string,
    body: Record<string, unknown>,
    requestId: string | undefined,
    requireLoaded: boolean
  ): Promise<
    WsApplyOutcome | { status: 'peer-not-loaded' } | { status: 'peer-pre-connect-failed' }
  > => {
    const hop = await internalHop({
      baseUrl: targetUrl,
      path: ['internal', 'documents', documentId, 'content'],
      body,
      serviceRoleKey: deps.serviceRoleKey,
      requestId,
      headers: requireLoaded ? { [REQUIRE_LOADED_HEADER]: '1' } : undefined,
      timeoutMs: WS_APPLY_TIMEOUT_MS
    })

    if (!hop.ok) {
      if (requireLoaded && isPreConnectError(hop.error)) {
        deps.logger.warn(
          reqMeta({ err: hop.error, documentId, url: hop.url }, requestId),
          'Registered room owner unreachable before connect; cleaning stale entry'
        )
        return { status: 'peer-pre-connect-failed' }
      }
      deps.logger.error(
        reqMeta({ err: hop.error, documentId, url: hop.url }, requestId),
        'Internal content apply unreachable'
      )
      return { status: 'unreachable' }
    }

    if (requireLoaded && isRoomNotLoadedResponse(hop)) {
      return { status: 'peer-not-loaded' }
    }

    const { message, code } = envelopeError(hop.body)
    switch (hop.status) {
      case 200: {
        const data = dataField(hop.body)
        return {
          status: 'applied',
          ...(typeof data?.version === 'number' ? { version: data.version } : {}),
          ...(typeof data?.rev === 'string' ? { rev: data.rev } : {})
        }
      }
      case 404:
        return { status: 'not-found' }
      case 409:
        return { status: 'conflict', detail: message ?? 'conflict' }
      case 413:
        return {
          status: 'invalid-content',
          detail: message ?? 'content exceeds the size limit'
        }
      case 422:
        return {
          status: 'invalid-content',
          detail: message ?? 'invalid content'
        }
      case 500:
        return { status: 'persist-failed' }
      case 503: {
        if (code === DOCUMENT_BUSY_CODE) return { status: 'busy' }
        if (code === NOT_CONFIRMED_CODE) return { status: 'not-confirmed' }
        return { status: 'unreachable' }
      }
      case 400:
        deps.logger.warn(
          reqMeta({ documentId, message }, requestId),
          'Internal content apply refused the request shape'
        )
        return { status: 'rejected' }
      case 401:
      case 403:
        deps.logger.error(
          reqMeta({ documentId, status: hop.status }, requestId),
          'Internal content apply rejected our service-role bearer'
        )
        return { status: 'upstream-unauthorized' }
      default:
        deps.logger.error(
          reqMeta({ documentId, status: hop.status, message }, requestId),
          'Unexpected status from the internal content apply endpoint'
        )
        return { status: 'unreachable' }
    }
  }

  // JSON drops the undefined fields, so the body carries only what the mode set.
  const apply: ContentClient['apply'] = ({ documentId, requestId, ...body }) =>
    routeToOwner<WsApplyOutcome>(
      documentId,
      async (targetUrl, isPeer) => {
        const result = await applyToTarget(targetUrl, documentId, body, requestId, isPeer)
        if (result.status === 'peer-not-loaded') {
          return { kind: 'evict', outcome: { status: 'unreachable' }, dead: false }
        }
        if (result.status === 'peer-pre-connect-failed') {
          return { kind: 'evict', outcome: { status: 'unreachable' }, dead: true }
        }
        return { kind: 'done', outcome: result }
      },
      {
        skipFallbackIf: ({ deadOrigins }) => deadOrigins.has(baseKey),
        finalize: (fallback) => fallback ?? { status: 'unreachable' }
      }
    )

  // The read shares the apply's hop budget. No read has been timed, so it has no number of its own.
  const readLiveFrom = async (
    targetUrl: string,
    documentId: string,
    isRegisteredPeer: boolean,
    requestId?: string
  ): Promise<
    ContentReadOutcome | { status: 'not-loaded' } | { status: 'peer-pre-connect-failed' }
  > => {
    const hop = await internalHop({
      baseUrl: targetUrl,
      path: ['internal', 'documents', documentId, 'content', 'live'],
      body: {},
      serviceRoleKey: deps.serviceRoleKey,
      requestId,
      timeoutMs: WS_APPLY_TIMEOUT_MS
    })

    if (!hop.ok && isRegisteredPeer && isPreConnectError(hop.error)) {
      deps.logger.warn(
        reqMeta({ err: hop.error, documentId, url: hop.url }, requestId),
        'Registered room owner unreachable before connect; cleaning stale entry'
      )
      return { status: 'peer-pre-connect-failed' }
    }

    if (hop.ok && hop.status === 404) return { status: 'not-found' }
    const data = hop.ok && hop.status === 200 ? dataField(hop.body) : undefined
    if (data && isRecord(data.content))
      return { status: 'ok', content: data.content as JSONContent }
    if (data && data.content === null) return { status: 'not-loaded' }

    deps.logger.error(
      reqMeta(
        hop.ok
          ? { documentId, status: hop.status, message: envelopeError(hop.body).message }
          : { err: hop.error, documentId, url: hop.url },
        requestId
      ),
      'Internal live read failed'
    )
    return { status: 'unavailable' }
  }

  const readLive = (
    documentId: string,
    requestId?: string
  ): Promise<ContentReadOutcome | { status: 'not-loaded' }> =>
    routeToOwner<ContentReadOutcome | { status: 'not-loaded' }>(
      documentId,
      async (targetUrl, isPeer) => {
        const outcome = await readLiveFrom(targetUrl, documentId, isPeer, requestId)
        if (outcome.status === 'ok' || outcome.status === 'not-found') {
          return { kind: 'done', outcome }
        }
        if (outcome.status === 'not-loaded') {
          return { kind: 'evict', outcome, dead: false }
        }
        if (outcome.status === 'peer-pre-connect-failed') {
          return { kind: 'evict', outcome: { status: 'unavailable' }, dead: true }
        }
        return { kind: 'preserve', outcome }
      },
      {
        skipFallbackIf: ({ triedOrigins }) => triedOrigins.has(baseKey),
        finalize: (fallback, preserved, last) => {
          if (fallback) {
            if (fallback.status === 'ok' || fallback.status === 'not-found') return fallback
            return preserved ?? fallback
          }
          return preserved ?? last ?? { status: 'unavailable' }
        }
      }
    )

  // A loaded room answers from the collab process. A cold one is decoded here,
  // so a read never blocks the collab event loop.
  const read: ContentClient['read'] = async (documentId, requestId) => {
    const live = await readLive(documentId, requestId)
    if (live.status !== 'not-loaded') return live
    const head = await findHeadRow(deps.prisma, documentId)
    if (!head) return { status: 'ok', content: emptyContent('json') as JSONContent }
    const gated = await largeDecodeGate.runSync(
      { bytes: head.data.byteLength, route: 'mcp-cold-read' },
      () => readContent(head.data, 'json')
    )
    if (!gated.ok) return { status: 'unavailable' }
    const decoded = gated.value
    if (decoded.ok) return { status: 'ok', content: decoded.content as JSONContent }
    deps.logger.error(
      reqMeta({ err: decoded.error, documentId, version: head.version }, requestId),
      'Snapshot decode failed'
    )
    return { status: 'unavailable' }
  }

  return { apply, read }
}
