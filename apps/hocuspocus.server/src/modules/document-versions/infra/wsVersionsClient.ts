import type { Logger } from 'pino'

import {
  createCollabPeerTransport,
  envelopeError,
  internalHop,
  isPreConnectError,
  isRoomNotLoadedResponse,
  type PeerStep,
  REQUIRE_LOADED_HEADER
} from '../../../lib/internalHop'
import { isRecord } from '../../../lib/isRecord'
import type { RedisClient } from '../../../types'
import { DOCUMENT_BUSY_CODE, type RoomRegistryReader } from '../../document-content/types'
import type { WsCheckpointOutcome, WsRevertOutcome } from '../types'
import { BACKUP_FAILED_CODE, DRAFT_DOCUMENT_CODE, VERSION_OP_TIMEOUT_MS } from '../types'

export interface WsVersionsClientDeps {
  baseUrl: string
  serviceRoleKey: string | null
  logger: Logger
  /** Shared Redis client for multi-replica room-owner routing. */
  redis?: RedisClient | null
  /** Explicit peer origin allowlist for non-DNS multi-replica topologies. */
  allowedPeerUrls?: readonly string[]
  /** Injectable room-owner reader (shares one DNS allowlist cache across REST clients). */
  roomRegistry?: RoomRegistryReader
}

export interface CheckpointHopRequest {
  documentId: string
  name: string
  requestId?: string
}

export interface RestoreHopRequest {
  documentId: string
  version: number
  requestId?: string
}

export interface WsVersionsClient {
  checkpoint: (request: CheckpointHopRequest) => Promise<WsCheckpointOutcome>
  restore: (request: RestoreHopRequest) => Promise<WsRevertOutcome>
}

const envelopeNumber = (body: unknown, key: string): number | null => {
  if (!isRecord(body) || !isRecord(body.data)) return null
  const value = body.data[key]
  return typeof value === 'number' ? value : null
}

const reqMeta = (meta: Record<string, unknown>, requestId?: string): Record<string, unknown> =>
  requestId ? { ...meta, requestId } : meta

type VersionHopOutcome = { status: 'unreachable' } | { status: 'upstream-unauthorized' }

/** REST → WS hop for the two ops that need the live Y.Doc. Reads are Prisma-only. */
export const createWsVersionsClient = (deps: WsVersionsClientDeps): WsVersionsClient => {
  const { baseKey, routeToOwner } = createCollabPeerTransport(deps)

  const hopVersionOp = <T>(params: {
    label: 'checkpoint' | 'restore'
    documentId: string
    path: string[]
    body: unknown
    requestId?: string
    mapStatus: (hop: {
      status: number
      body: unknown
      message?: string
      code?: string
    }) => T | undefined
  }): Promise<T | VersionHopOutcome> =>
    routeToOwner<T | VersionHopOutcome>(
      params.documentId,
      async (targetUrl, requireLoaded): Promise<PeerStep<T | VersionHopOutcome>> => {
        const hop = await internalHop({
          baseUrl: targetUrl,
          path: params.path,
          body: params.body,
          serviceRoleKey: deps.serviceRoleKey,
          requestId: params.requestId,
          headers: requireLoaded ? { [REQUIRE_LOADED_HEADER]: '1' } : undefined,
          timeoutMs: VERSION_OP_TIMEOUT_MS
        })

        if (!hop.ok) {
          if (requireLoaded && isPreConnectError(hop.error)) {
            deps.logger.warn(
              reqMeta(
                { err: hop.error, documentId: params.documentId, url: hop.url },
                params.requestId
              ),
              'Registered room owner unreachable before connect; cleaning stale entry'
            )
            return { kind: 'evict', outcome: { status: 'unreachable' }, dead: true }
          }
          deps.logger.error(
            reqMeta(
              { err: hop.error, documentId: params.documentId, url: hop.url },
              params.requestId
            ),
            `Internal ${params.label} unreachable`
          )
          return { kind: 'done', outcome: { status: 'unreachable' } }
        }

        if (requireLoaded && isRoomNotLoadedResponse(hop)) {
          return { kind: 'evict', outcome: { status: 'unreachable' }, dead: false }
        }

        const { message, code } = envelopeError(hop.body)
        const mapped = params.mapStatus({ status: hop.status, body: hop.body, message, code })
        if (mapped) return { kind: 'done', outcome: mapped }

        if (hop.status === 401 || hop.status === 403) {
          deps.logger.error(
            reqMeta({ documentId: params.documentId, status: hop.status }, params.requestId),
            `Internal ${params.label} rejected our service-role bearer`
          )
          return { kind: 'done', outcome: { status: 'upstream-unauthorized' } }
        }

        deps.logger.error(
          reqMeta({ documentId: params.documentId, status: hop.status, message }, params.requestId),
          `Unexpected status from the internal ${params.label} endpoint`
        )
        return { kind: 'done', outcome: { status: 'unreachable' } }
      },
      {
        skipFallbackIf: ({ deadOrigins }) => deadOrigins.has(baseKey),
        finalize: (fallback) => fallback ?? { status: 'unreachable' }
      }
    )

  const checkpoint = (request: CheckpointHopRequest): Promise<WsCheckpointOutcome> =>
    hopVersionOp<WsCheckpointOutcome>({
      label: 'checkpoint',
      documentId: request.documentId,
      path: ['internal', 'documents', request.documentId, 'versions'],
      body: { name: request.name },
      requestId: request.requestId,
      mapStatus: ({ status }) => {
        switch (status) {
          case 200:
            return { status: 'checkpointed' }
          case 404:
            return { status: 'not-found' }
          // A checkpoint has no content to reject, so its only 422 is the draft guard.
          case 422:
            return { status: 'draft-document' }
          case 500:
            return { status: 'persist-failed' }
          default:
            return undefined
        }
      }
    })

  const restore = (request: RestoreHopRequest): Promise<WsRevertOutcome> =>
    hopVersionOp<WsRevertOutcome>({
      label: 'restore',
      documentId: request.documentId,
      path: [
        'internal',
        'documents',
        request.documentId,
        'versions',
        String(request.version),
        'restore'
      ],
      body: {},
      requestId: request.requestId,
      mapStatus: ({ status, body, message, code }) => {
        // Nothing was restored. Any other 503 stays on the default arm.
        if (status === 503 && code === DOCUMENT_BUSY_CODE) return { status: 'busy' }
        switch (status) {
          case 200:
            return {
              status: 'reverted',
              restoredFrom: envelopeNumber(body, 'restoredFrom') ?? request.version,
              backupVersion: envelopeNumber(body, 'backupVersion')
            }
          case 404:
            return { status: 'not-found' }
          case 422:
            return code === DRAFT_DOCUMENT_CODE
              ? { status: 'draft-document' }
              : { status: 'invalid-content', detail: message ?? 'invalid content' }
          // The document is untouched when the backup failed, so it must not inherit
          // persist-failed's "may already be visible to collaborators" wording.
          case 500:
            return code === BACKUP_FAILED_CODE
              ? { status: 'backup-failed' }
              : { status: 'persist-failed' }
          default:
            return undefined
        }
      }
    })

  return { checkpoint, restore }
}
