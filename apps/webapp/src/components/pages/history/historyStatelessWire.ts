/**
 * Hocuspocus stateless: client `{ msg: 'history', type, documentId? }`; server unicast
 * `{ msg: 'history.response', type, response }`. Failures use `error: 'history_failed'`.
 * List and watch replies echo the request's `since`, `version` and `beforeVersion`.
 * List is one page of rows (legacy: plain array).
 */
import { isAiAppProvenanceLabel } from '@docs.plus/app-trust'
import { HISTORY_ERROR, HISTORY_RESPONSE, HISTORY_SECTION_MSG } from '@services/sectionChanges'
import type {
  ClientAuthorBinding,
  HistoryItem,
  HistoryProfile,
  HistoryProfileMap,
  VersionFailureReason,
  VersionTrigger
} from '@types'

import type {
  SectionSuggestedCompare,
  SectionTimelineChangeKind,
  SectionTimelineCoverage,
  SectionTimelineEntry
} from './types'

export { HISTORY_ERROR }
const HISTORY_CLIENT_MSG = 'history' as const
const HISTORY_SECTION_TYPE = HISTORY_SECTION_MSG
const HISTORY_SECTION_TIMELINE_MODE = 'section-timeline' as const
/** Worker broadcast after a version row lands: `{ msg, documentId, version, timestamp }`. */
export const HISTORY_SAVED_MSG = 'document:saved' as const
/** The server refuses a second list within 250 ms per connection, and a fast reply beats that. */
export const HISTORY_LIST_GAP_MS = 300
/** Server per-connection cooldowns for `section-timeline`: 500 ms signed-in, 1,500 ms anon. */
export const SECTION_TIMELINE_RETRY_SIGNED_IN_MS = 550
export const SECTION_TIMELINE_RETRY_ANON_MS = 1_550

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

export type HistorySectionTimelineSuccessPayload = {
  msg: typeof HISTORY_RESPONSE
  type: typeof HISTORY_SECTION_TYPE
  mode: typeof HISTORY_SECTION_TIMELINE_MODE
  error?: undefined
  documentId?: string
  tocId: string
  beforeVersion?: number
  since?: string
  headVersion: number | null
  entries: SectionTimelineEntry[]
  hasMoreOlder: boolean
  nextBeforeVersion: number | null
  coverage: SectionTimelineCoverage
  oldestTrackedVersion: number | null
  profiles: HistoryProfileMap
  suggestedCompare?: SectionSuggestedCompare
  degraded?: true
}

export type HistorySectionTimelineFailedPayload = {
  msg: typeof HISTORY_RESPONSE
  type: typeof HISTORY_SECTION_TYPE
  mode: typeof HISTORY_SECTION_TIMELINE_MODE
  error: typeof HISTORY_ERROR
  documentId?: string
  tocId?: string
  beforeVersion?: number
  since?: string
  reason?: VersionFailureReason
}

export type HistorySectionTimelinePayload =
  HistorySectionTimelineSuccessPayload | HistorySectionTimelineFailedPayload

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

const TIMELINE_CHANGE_KINDS: readonly SectionTimelineChangeKind[] = [
  'edited',
  'added',
  'removed',
  'gap'
]

const TIMELINE_COVERAGES: readonly SectionTimelineCoverage[] = [
  'complete',
  'partial-unprinted',
  'format-mismatch',
  'unprinted'
]

const VERSION_TRIGGERS: readonly VersionTrigger[] = [
  'websocket',
  'api',
  'mcp',
  'checkpoint',
  'revert',
  'revert-backup',
  'schema-migration'
]

const SUGGESTED_COMPARE_REASONS: readonly SectionSuggestedCompare['reason'][] = [
  'since-changed',
  'last-section-edit',
  'none'
]

function parseEnum<T extends string>(allowed: readonly T[], value: unknown): T | undefined {
  return typeof value === 'string' ? allowed.find((item) => item === value) : undefined
}

function sendStatelessJson(sender: HistoryStatelessSender, payload: Record<string, unknown>): void {
  sender.sendStateless(JSON.stringify(payload))
}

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
    const reason = parseEnum(FAILURE_REASONS, data.reason)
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
  sendStatelessJson(sender, {
    msg: HISTORY_CLIENT_MSG,
    type: 'history.list',
    documentId,
    ...(options?.beforeVersion != null ? { beforeVersion: options.beforeVersion } : {}),
    ...(options?.since ? { since: options.since } : {})
  })
}

export function sendHistoryWatchRequest(
  sender: HistoryStatelessSender,
  version: number,
  documentId: string | undefined
): void {
  sendStatelessJson(sender, {
    msg: HISTORY_CLIENT_MSG,
    type: 'history.watch',
    version,
    documentId
  })
}

export function sendHistoryRevertRequest(
  sender: HistoryStatelessSender,
  version: number,
  documentId: string | undefined
): void {
  sendStatelessJson(sender, {
    msg: HISTORY_CLIENT_MSG,
    type: 'history.revert',
    version,
    documentId
  })
}

function parseSectionTimelineEntry(raw: unknown): SectionTimelineEntry | null {
  if (!isRecord(raw)) return null
  if (typeof raw.version !== 'number' || typeof raw.createdAt !== 'string') return null
  if (raw.beforeVersion !== null && typeof raw.beforeVersion !== 'number') return null
  const changeKind = parseEnum(TIMELINE_CHANGE_KINDS, raw.changeKind)
  if (!changeKind) return null

  return {
    version: raw.version,
    beforeVersion: raw.beforeVersion,
    createdAt: raw.createdAt,
    commitMessage: typeof raw.commitMessage === 'string' ? raw.commitMessage : null,
    trigger: parseEnum(VERSION_TRIGGERS, raw.trigger) ?? null,
    viaApp: isAiAppProvenanceLabel(raw.viaApp) ? raw.viaApp : null,
    triggeredBy: typeof raw.triggeredBy === 'string' ? raw.triggeredBy : null,
    contributors: Array.isArray(raw.contributors)
      ? raw.contributors.filter((id): id is string => typeof id === 'string')
      : [],
    changeKind
  }
}

function parseSuggestedCompare(raw: unknown): SectionSuggestedCompare | undefined {
  if (!isRecord(raw)) return undefined
  const reason = parseEnum(SUGGESTED_COMPARE_REASONS, raw.reason)
  if (!reason) return undefined
  const baseVersion = typeof raw.baseVersion === 'number' ? raw.baseVersion : null
  const targetVersion = typeof raw.targetVersion === 'number' ? raw.targetVersion : null
  return {
    baseVersion,
    targetVersion,
    reason,
    ...(typeof raw.lastEditVersion === 'number' ? { lastEditVersion: raw.lastEditVersion } : {}),
    ...(typeof raw.lastEditAt === 'string' ? { lastEditAt: raw.lastEditAt } : {})
  }
}

export function parseHistorySectionTimelinePayload(
  data: Record<string, unknown>
): HistorySectionTimelinePayload | null {
  if (
    data.msg !== HISTORY_RESPONSE ||
    data.type !== HISTORY_SECTION_TYPE ||
    data.mode !== HISTORY_SECTION_TIMELINE_MODE
  ) {
    return null
  }

  if (data.error === HISTORY_ERROR) {
    const reason = parseEnum(FAILURE_REASONS, data.reason)
    return {
      msg: HISTORY_RESPONSE,
      type: HISTORY_SECTION_TYPE,
      mode: HISTORY_SECTION_TIMELINE_MODE,
      error: HISTORY_ERROR,
      ...(typeof data.documentId === 'string' ? { documentId: data.documentId } : {}),
      ...(typeof data.tocId === 'string' ? { tocId: data.tocId } : {}),
      ...(typeof data.beforeVersion === 'number' ? { beforeVersion: data.beforeVersion } : {}),
      ...(typeof data.since === 'string' ? { since: data.since } : {}),
      ...(reason ? { reason } : {})
    }
  }

  if (typeof data.tocId !== 'string') return null

  const entries: SectionTimelineEntry[] = []
  if (Array.isArray(data.entries)) {
    for (const rawEntry of data.entries) {
      const parsed = parseSectionTimelineEntry(rawEntry)
      if (parsed) entries.push(parsed)
    }
  }

  const coverage = parseEnum(TIMELINE_COVERAGES, data.coverage) ?? 'unprinted'
  const suggestedCompare = parseSuggestedCompare(data.suggestedCompare)

  return {
    msg: HISTORY_RESPONSE,
    type: HISTORY_SECTION_TYPE,
    mode: HISTORY_SECTION_TIMELINE_MODE,
    tocId: data.tocId,
    ...(typeof data.documentId === 'string' ? { documentId: data.documentId } : {}),
    ...(typeof data.beforeVersion === 'number' ? { beforeVersion: data.beforeVersion } : {}),
    ...(typeof data.since === 'string' ? { since: data.since } : {}),
    headVersion: typeof data.headVersion === 'number' ? data.headVersion : null,
    entries,
    hasMoreOlder: data.hasMoreOlder === true,
    nextBeforeVersion: typeof data.nextBeforeVersion === 'number' ? data.nextBeforeVersion : null,
    coverage,
    oldestTrackedVersion:
      typeof data.oldestTrackedVersion === 'number' ? data.oldestTrackedVersion : null,
    profiles: parseProfileMap(data.profiles) ?? {},
    ...(suggestedCompare ? { suggestedCompare } : {}),
    ...(data.degraded === true ? { degraded: true as const } : {})
  }
}

export function sendHistorySectionTimelineRequest(
  sender: HistoryStatelessSender,
  params: {
    documentId: string | undefined
    tocId: string
    since?: string | null
    beforeVersion?: number
  }
): void {
  sendStatelessJson(sender, {
    msg: HISTORY_SECTION_TYPE,
    mode: HISTORY_SECTION_TIMELINE_MODE,
    documentId: params.documentId,
    tocId: params.tocId,
    ...(params.since ? { since: params.since } : {}),
    ...(params.beforeVersion != null ? { beforeVersion: params.beforeVersion } : {})
  })
}
