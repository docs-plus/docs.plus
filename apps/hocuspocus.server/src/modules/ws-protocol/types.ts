import type { AiAppProvenanceLabel } from '@docs.plus/app-trust'
import type { Logger } from 'pino'

import type { SupabaseUser, TokenVerifyOutcome } from '../../lib/auth'
import type { ClientAuthorBinding } from '../../lib/client-authors'
import type { EffectiveRole } from '../../lib/documentAccess'
import type { HistorySectionReader } from '../../lib/historySection'
import type { ProfileLite } from '../../lib/profiles'
import type { RevertCooldown } from '../../lib/revertCooldown'
import type { WsAccessDenyReason, WsDocumentAccessState } from '../../lib/wsAccess'
import type { VersionTrigger } from '../../types'
import type { RevertOutcome, RevertParams, VersionFailureReason } from '../document-versions/types'

/**
 * An old provider sends the whole room's awareness back in one frame on join,
 * about 500 B per person, so a big room must fit. A throw here closes the
 * document connection, so the budget sits well above any real frame.
 */
export const MAX_AWARENESS_FRAME_BYTES = 64 * 1024

/**
 * The relay arm mints one OutgoingMessage per connection, is reachable with no
 * credentials on any public room, and so is bounded by room size times burst
 * rate. The only client traffic here is `docTitle`, a few hundred bytes.
 */
export const MAX_STATELESS_RELAY_BYTES = 64 * 1024

/**
 * The relay has no authz, so a client-chosen envelope is a client-chosen server
 * event. The webapp follows `type:'private'` into a hard redirect, and reads
 * `msg` before any type. Every real server event broadcasts directly, not here.
 */
export const RELAYABLE_STATELESS_TYPES: ReadonlySet<string> = new Set(['docTitle'])

/** The stateless `msg` the pad sends when its tab is shown or hidden (owned by occupancy). */
export const READING_MSG = 'reading'

export const HISTORY_FAILED = 'history_failed'
export const SECTION_TYPE = 'history.section'
export const REVERT_TYPE = 'history.revert'
export const LIST_TYPE = 'history.list'
export const WATCH_TYPE = 'history.watch'

/**
 * `history.list` reads one 50-row page, and the same unauthenticated frame can be
 * looped. Keyed per connection, not per document, so one visitor cannot refuse another.
 */
export const LIST_COOLDOWN_MS = 250

/** Per-connection `history.watch` sliding window and count/byte caps. */
export const WATCH_WINDOW_MS = 10_000
export const WATCH_MAX = 8
/** Just below three base64 frames of the largest stored head (5.4 MB raw). */
export const WATCH_MAX_BYTES = 20 * 1024 * 1024

/** Per-connection cooldown strictly for `mode: 'section-timeline'` (never throttles other modes). */
export const SECTION_TIMELINE_COOLDOWN_SIGNED_IN_MS = 500
export const SECTION_TIMELINE_COOLDOWN_ANON_MS = 1_500

export type WsAuthRejectionReason =
  'invalid-document-id' | 'invalid-token' | 'connected-app' | WsAccessDenyReason

export type StatelessRelayDropReason = 'type-not-allowed' | 'oversized' | 'broadcast-frame'

export type RelayVerdict =
  | { relay: true; body: string; bytes: number }
  | { relay: false; reason: 'type-not-allowed' }
  | { relay: false; reason: 'oversized'; bytes: number }

/** Metadata rows for the version sidebar (no Yjs payload). */
export interface HistoryVersionMeta {
  version: number
  commitMessage: string | null
  trigger: VersionTrigger | null
  triggeredBy: string | null
  /** Verified OAuth app brand for MCP saves, server-masked relative to the viewer. */
  viaApp?: AiAppProvenanceLabel | null
  contributors: string[]
  createdAt: Date
}

/** Raw snapshot row returned by the read port before base64 encoding. */
export interface HistorySnapshotRow {
  data: Buffer | Uint8Array
  version: number
  commitMessage: string | null
  createdAt: Date
}

/** Full row for editor hydration (base64 Yjs). */
export interface HistorySnapshot {
  data: string
  version: number
  commitMessage: string | null
  createdAt: Date
}

/** Sidebar list. Rows carry no bytes; every version loads through watch. */
export interface HistoryListResult {
  versions: HistoryVersionMeta[]
  hasMore: boolean
  beforeVersion?: number
  /** Pass this as the next `beforeVersion`. */
  nextBefore?: number
  /**
   * First page with `since` only. The Anchor for `since`, else the oldest row.
   * It is not added to `versions`, but it can repeat a row that `versions` holds.
   */
  anchor?: HistoryVersionMeta
  /**
   * Uid -> profile side table rather than a profile per row. A handful of
   * authors repeat across the page.
   */
  profiles: Record<string, ProfileLite>
  /** Per-document, not per-version (`@@id([documentId, clientId])`), so it ships once beside `profiles`. */
  clientAuthors: ClientAuthorBinding[]
}

/** `error` stays the bare literal every client already branches on; `reason` is additive. */
export interface HistoryFailure {
  error: typeof HISTORY_FAILED
  reason?: VersionFailureReason
}

export interface HistoryResponseEcho {
  since?: string
  version?: number
  beforeVersion?: number
}

export interface WsHistoryReadPort {
  listVersions(params: {
    documentId: string
    beforeVersion?: number
    since?: string
    /** Signed-in viewer id for server-side `viaApp` masking (absent/null for guests/anonymous). */
    viewerUserId?: string | null
  }): Promise<HistoryListResult>
  readVersionSnapshot(params: {
    documentId: string
    version: number
  }): Promise<HistorySnapshotRow | null>
}

export interface WsRoomStatePort {
  isRoomSealed(document: object): boolean
  isConnectionEvicted(connection: object): boolean
}

export interface WsRoomProtocolMetrics {
  wsAuthRejectionsTotal: { inc: (labels: { reason: WsAuthRejectionReason }) => void }
  wsMessagesTotal: { inc: (labels: { type: 'stateless' }) => void }
  wsAwarenessFramesDroppedTotal: { inc: () => void }
  statelessRelayDroppedTotal: { inc: (labels: { reason: StatelessRelayDropReason }) => void }
}

export type WsRoomProtocolLogger = Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>

export interface WsAuthenticatePayload {
  token: string
  documentName: string
  connectionConfig: { readOnly: boolean }
}

export interface WsAuthContext {
  user: SupabaseUser | null
  slug: string
  documentId: string
  deviceType: string
  tokenExp: number | undefined
  effectiveRole: EffectiveRole
  arrivedAt: number
}

export interface WsBeforeHandleMessagePayload {
  update: Uint8Array
  documentName: string
  socketId: string
}

export interface WsStatelessConnection {
  readOnly: boolean
  sendStateless: (payload: string) => void
  context?: {
    user?: { sub?: unknown; is_anonymous?: unknown } | null
    effectiveRole?: EffectiveRole
    occupancy?: { arrivedAt?: unknown } | null
    arrivedAt?: unknown
  } | null
}

export interface WsStatelessDocument {
  name?: string
  broadcastStateless: (payload: string) => void
}

export interface WsStatelessPayload {
  payload: string
  connection: WsStatelessConnection
  document: WsStatelessDocument
}

export interface WsRoomProtocolPorts {
  isProduction: boolean
  sectionChangeLineEnabled: boolean
  verifyToken: (accessToken: string) => Promise<TokenVerifyOutcome>
  loadDocumentAccess: (documentId: string, userId: string | null) => Promise<WsDocumentAccessState>
  roomState: WsRoomStatePort
  historyRead: WsHistoryReadPort
  sectionReader: Pick<HistorySectionReader, 'handle'>
  revertCooldown: RevertCooldown
  revertVersion: (
    documentId: string,
    targetVersion: number,
    params: RevertParams
  ) => Promise<RevertOutcome>
  metrics: WsRoomProtocolMetrics
  logger: WsRoomProtocolLogger
  captureUnknown: (error: unknown) => void
  now?: () => number
}

export interface WsRoomProtocol {
  onAuthenticate(payload: WsAuthenticatePayload): Promise<WsAuthContext>
  beforeHandleMessage(payload: WsBeforeHandleMessagePayload): Promise<void>
  onStateless(payload: WsStatelessPayload): Promise<void>
}

export interface WatchSpend {
  times: number[]
  charges: { at: number; bytes: number }[]
}

export interface WatchBudget {
  overCountBudget(connection: object, now: number): boolean
  admitBytes(connection: object, now: number, rawByteLength: number): boolean
}

export interface ConnectionCooldown {
  coolingDown(connection: object, cooldownMs: number, now?: number): boolean
}

export interface SectionTimelineCooldown {
  coolingDown(connection: object, isSignedIn: boolean, now?: number): boolean
}

export interface BeforeHandleMessageDeps {
  metrics: Pick<
    WsRoomProtocolMetrics,
    'wsAwarenessFramesDroppedTotal' | 'statelessRelayDroppedTotal'
  >
  logger: Pick<WsRoomProtocolLogger, 'warn'>
}

export interface HistorySectionStatelessPayload {
  msg?: unknown
  type?: unknown
  mode?: unknown
  documentId?: unknown
  tocId?: unknown
  beforeVersion?: unknown
  since?: unknown
}

export interface HistorySectionErrorEcho {
  documentId?: string
  mode?: string
  tocId?: string
  beforeVersion?: number
  since?: string
}

export interface DispatchHistorySectionParams {
  payload: HistorySectionStatelessPayload
  connection: WsStatelessConnection
  document: Pick<WsStatelessDocument, 'name'>
  reader: Pick<HistorySectionReader, 'handle'>
  sectionChangeLineEnabled: boolean
  timelineCooldown: SectionTimelineCooldown
  isRoomSealed: (document: object) => boolean
  isConnectionEvicted: (connection: object) => boolean
  logger?: Pick<Logger, 'warn'>
  now?: () => number
}

export interface HistoryStatelessDeps {
  ports: Pick<
    WsRoomProtocolPorts,
    'roomState' | 'historyRead' | 'revertCooldown' | 'revertVersion' | 'logger' | 'captureUnknown'
  >
  watchBudget: WatchBudget
  listCooldown: ConnectionCooldown
  now: () => number
}
