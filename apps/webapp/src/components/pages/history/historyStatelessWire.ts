/**
 * Hocuspocus stateless: client `{ msg: 'history', type, documentId? }`; server unicast
 * `{ msg: 'history.response', type, response }`. Failures use `error: 'history_failed'`.
 * List and watch replies echo the request's `since`, `version` and `beforeVersion`.
 * List is one page of rows (legacy: plain array).
 */
import type {
  ClientAuthorBinding,
  HistoryItem,
  HistoryProfile,
  HistoryProfileMap,
  VersionFailureReason
} from '@types'

export const HISTORY_CLIENT_MSG = 'history' as const
export const HISTORY_RESPONSE = 'history.response' as const
export const HISTORY_ERROR = 'history_failed' as const
/** Worker broadcast after a version row lands: `{ msg, documentId, version, timestamp }`. */
export const HISTORY_SAVED_MSG = 'document:saved' as const
/** The server refuses a second list within 250 ms per connection, and a fast reply beats that. */
export const HISTORY_LIST_GAP_MS = 300

export type HistoryListWireResponse =
  | HistoryItem[]
  | {
      versions: HistoryItem[]
      hasMore?: boolean
      beforeVersion?: number
      nextBefore?: number
      anchor?: HistoryItem
      profiles?: HistoryProfileMap
      clientAuthors?: ClientAuthorBinding[]
    }

export type HistoryRevertWireResponse = {
  restoredFrom: number
  backupVersion: number
}

export type HistorySavedBroadcastPayload = {
  msg: typeof HISTORY_SAVED_MSG
  documentId?: string
  version?: number
}

export type HistoryFailedResponsePayload = {
  msg: typeof HISTORY_RESPONSE
  error: typeof HISTORY_ERROR
  type?: 'history.list' | 'history.watch' | 'history.revert'
  /** Present on the version ops; legacy list/watch failures carry the bare error only. */
  reason?: VersionFailureReason
  version?: number
  beforeVersion?: number
}

export type HistoryListResponsePayload = {
  msg: typeof HISTORY_RESPONSE
  type: 'history.list'
  error?: undefined
  response?: HistoryListWireResponse | null
  since?: string
  beforeVersion?: number
}

export type HistoryWatchResponsePayload = {
  msg: typeof HISTORY_RESPONSE
  type: 'history.watch'
  error?: undefined
  response?: HistoryItem | null
  version?: number
}

export type HistoryRevertResponsePayload = {
  msg: typeof HISTORY_RESPONSE
  type: 'history.revert'
  error?: undefined
  response?: HistoryRevertWireResponse | null
}

export type HistoryStatelessPayload =
  | HistorySavedBroadcastPayload
  | HistoryFailedResponsePayload
  | HistoryListResponsePayload
  | HistoryWatchResponsePayload
  | HistoryRevertResponsePayload

export type HistoryStatelessSender = {
  sendStateless: (payload: string) => void
}

const FAILURE_REASONS: readonly VersionFailureReason[] = [
  'unauthorized',
  'read-only',
  'not-found',
  'invalid-content',
  'persist-failed',
  'draft-document',
  'rate-limited'
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isHistoryOpType(
  value: unknown
): value is 'history.list' | 'history.watch' | 'history.revert' {
  return value === 'history.list' || value === 'history.watch' || value === 'history.revert'
}

function isHistoryItem(value: unknown): value is HistoryItem {
  return isRecord(value) && typeof value.version === 'number' && typeof value.createdAt === 'string'
}

function isClientAuthorBinding(value: unknown): value is ClientAuthorBinding {
  return (
    isRecord(value) &&
    typeof value.clientId === 'number' &&
    typeof value.userId === 'string' &&
    typeof value.isAnonymous === 'boolean'
  )
}

function isHistoryProfile(value: unknown): value is HistoryProfile {
  return isRecord(value) && typeof value.id === 'string'
}

function parseProfileMap(raw: unknown): HistoryProfileMap | undefined {
  if (!isRecord(raw)) return undefined
  const out: HistoryProfileMap = {}
  for (const [key, value] of Object.entries(raw)) {
    if (isHistoryProfile(value)) out[key] = value
  }
  return out
}

function isRevertWireResponse(value: unknown): value is HistoryRevertWireResponse {
  return (
    isRecord(value) &&
    typeof value.restoredFrom === 'number' &&
    typeof value.backupVersion === 'number'
  )
}

function parseListWireResponse(raw: unknown): HistoryListWireResponse | null | undefined {
  if (raw === undefined) return undefined
  if (raw === null) return null
  if (Array.isArray(raw)) return raw.filter(isHistoryItem)
  if (!isRecord(raw)) return null
  return {
    versions: Array.isArray(raw.versions) ? raw.versions.filter(isHistoryItem) : [],
    ...(typeof raw.hasMore === 'boolean' ? { hasMore: raw.hasMore } : {}),
    ...(typeof raw.beforeVersion === 'number' ? { beforeVersion: raw.beforeVersion } : {}),
    ...(typeof raw.nextBefore === 'number' ? { nextBefore: raw.nextBefore } : {}),
    ...(isHistoryItem(raw.anchor) ? { anchor: raw.anchor } : {}),
    ...(raw.profiles !== undefined ? { profiles: parseProfileMap(raw.profiles) } : {}),
    ...(Array.isArray(raw.clientAuthors)
      ? { clientAuthors: raw.clientAuthors.filter(isClientAuthorBinding) }
      : {})
  }
}

/** Validates an untyped stateless frame into a typed History wire payload, or null if unrelated. */
export function parseHistoryStatelessPayload(
  data: Record<string, unknown>
): HistoryStatelessPayload | null {
  if (data.msg === HISTORY_SAVED_MSG) {
    return {
      msg: HISTORY_SAVED_MSG,
      ...(typeof data.documentId === 'string' ? { documentId: data.documentId } : {}),
      ...(typeof data.version === 'number' ? { version: data.version } : {})
    }
  }

  if (data.msg !== HISTORY_RESPONSE) return null

  if (data.error === HISTORY_ERROR) {
    if (data.type != null && !isHistoryOpType(data.type)) return null
    const reason = FAILURE_REASONS.find((r) => r === data.reason)
    return {
      msg: HISTORY_RESPONSE,
      error: HISTORY_ERROR,
      ...(isHistoryOpType(data.type) ? { type: data.type } : {}),
      ...(reason ? { reason } : {}),
      ...(typeof data.version === 'number' ? { version: data.version } : {}),
      ...(typeof data.beforeVersion === 'number' ? { beforeVersion: data.beforeVersion } : {})
    }
  }

  if (data.type === 'history.list') {
    return {
      msg: HISTORY_RESPONSE,
      type: 'history.list',
      response: parseListWireResponse(data.response),
      ...(typeof data.since === 'string' ? { since: data.since } : {}),
      ...(typeof data.beforeVersion === 'number' ? { beforeVersion: data.beforeVersion } : {})
    }
  }

  if (data.type === 'history.watch') {
    return {
      msg: HISTORY_RESPONSE,
      type: 'history.watch',
      response:
        data.response === null ? null : isHistoryItem(data.response) ? data.response : undefined,
      ...(typeof data.version === 'number' ? { version: data.version } : {})
    }
  }

  if (data.type === 'history.revert') {
    return {
      msg: HISTORY_RESPONSE,
      type: 'history.revert',
      response: isRevertWireResponse(data.response) ? data.response : null
    }
  }

  return null
}

export function sendHistoryListRequest(
  sender: HistoryStatelessSender,
  documentId: string | undefined,
  options?: { beforeVersion?: number; since?: string | null }
): void {
  sender.sendStateless(
    JSON.stringify({
      msg: HISTORY_CLIENT_MSG,
      type: 'history.list',
      documentId,
      ...(options?.beforeVersion != null ? { beforeVersion: options.beforeVersion } : {}),
      ...(options?.since ? { since: options.since } : {})
    })
  )
}

export function sendHistoryWatchRequest(
  sender: HistoryStatelessSender,
  version: number,
  documentId: string | undefined
): void {
  sender.sendStateless(
    JSON.stringify({
      msg: HISTORY_CLIENT_MSG,
      type: 'history.watch',
      version,
      documentId
    })
  )
}

export function sendHistoryRevertRequest(
  sender: HistoryStatelessSender,
  version: number,
  documentId: string | undefined
): void {
  sender.sendStateless(
    JSON.stringify({
      msg: HISTORY_CLIENT_MSG,
      type: 'history.revert',
      version,
      documentId
    })
  )
}
