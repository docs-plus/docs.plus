import type { HistoryPaginationState, HistorySessionState } from '@stores'
import type { ClientAuthorBinding, HistoryAnchor, HistoryItem, HistoryProfileMap } from '@types'

import type { HistoryListWireResponse } from '../historyStatelessWire'

export function mergeHistoryProfiles(
  existing: HistoryProfileMap,
  incoming: HistoryProfileMap | undefined
): HistoryProfileMap {
  if (!incoming || Object.keys(incoming).length === 0) return existing
  return { ...existing, ...incoming }
}

export type MergedHistoryListReply =
  | { kind: 'ignore' }
  | {
      kind: 'older'
      list: HistoryItem[]
      profiles: HistoryProfileMap
      pagination: HistoryPaginationState
    }
  | {
      kind: 'head'
      list: HistoryItem[]
      profiles: HistoryProfileMap
      clientAuthors: ClientAuthorBinding[]
      pagination: HistoryPaginationState
      anchor: HistoryAnchor | null
    }

export function mergeHistoryListReply(
  state: Pick<HistorySessionState, 'list' | 'profiles' | 'pagination' | 'anchor'>,
  raw: HistoryListWireResponse,
  since?: string
): MergedHistoryListReply {
  if (!Array.isArray(raw) && raw.beforeVersion != null) {
    if (raw.beforeVersion !== state.pagination.nextBefore) return { kind: 'ignore' }
    const existingVersions = new Set(state.list.map((row) => row.version))
    const page = raw.versions ?? []
    return {
      kind: 'older',
      list: [...state.list, ...page.filter((item) => !existingVersions.has(item.version))],
      profiles: mergeHistoryProfiles(state.profiles, raw.profiles),
      pagination: {
        hasMore: Boolean(raw.hasMore),
        nextBefore: raw.nextBefore ?? null,
        pendingOlderBefore: null
      }
    }
  }

  if (Array.isArray(raw)) {
    return {
      kind: 'head',
      list: raw,
      profiles: state.profiles,
      clientAuthors: [],
      pagination: { hasMore: false, nextBefore: null, pendingOlderBefore: null },
      anchor: state.anchor
    }
  }

  const page = raw.versions ?? []
  const current = state.list
  const pageVersions = new Set(page.map((item) => item.version))
  const nextAnchor = since != null && raw.anchor ? { since, item: raw.anchor } : state.anchor
  const pageTail =
    raw.nextBefore ?? (page.length > 0 ? Math.min(...page.map((item) => item.version)) : 0)
  const reachesHead = current[0] != null && pageTail <= current[0].version
  const kept =
    page.length === 0 || !reachesHead
      ? []
      : current.filter((row) => row.version < pageTail && !pageVersions.has(row.version))

  const hasKept = kept.length > 0
  return {
    kind: 'head',
    list: hasKept ? [...page, ...kept] : page,
    profiles: mergeHistoryProfiles(state.profiles, raw.profiles),
    clientAuthors: raw.clientAuthors ?? [],
    pagination: hasKept
      ? state.pagination
      : {
          hasMore: Boolean(raw.hasMore),
          nextBefore: raw.nextBefore ?? null,
          pendingOlderBefore: null
        },
    anchor: nextAnchor
  }
}
