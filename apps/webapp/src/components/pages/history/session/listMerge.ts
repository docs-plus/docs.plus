import { type HistoryPaginationState, type HistorySessionState } from '@stores'
import type { Editor } from '@tiptap/react'
import type { ClientAuthorBinding, HistoryAnchor, HistoryItem, HistoryProfileMap } from '@types'

import { decodeHistorySnapshot } from '../historyDecodeCache'
import type { HistoryListWireResponse } from '../historyStatelessWire'

export const HISTORY_DECODE_FAILED_MESSAGE =
  'Could not display this version. Try another revision or reload the page.'

export type ApplyResult = 'applied' | 'decode_failed' | 'no_editor'

export function applyDecodedToEditor(
  editor: Editor | null,
  item: Pick<HistoryItem, 'data' | 'version'>
): ApplyResult {
  const decoded = decodeHistorySnapshot(item.version, item.data)
  if (!decoded) return 'decode_failed'
  if (!editor || editor.isDestroyed) return 'no_editor'
  try {
    editor.commands.setContent(decoded.doc)
    return 'applied'
  } catch {
    return 'decode_failed'
  }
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

/** Pure O(N + M) list reply merger using `Set<number>` version deduplication. */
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
      profiles: { ...state.profiles, ...(raw.profiles ?? {}) },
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
      profiles: {},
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

  if (kept.length > 0) {
    return {
      kind: 'head',
      list: [...page, ...kept],
      profiles: { ...state.profiles, ...(raw.profiles ?? {}) },
      clientAuthors: raw.clientAuthors ?? [],
      pagination: state.pagination,
      anchor: nextAnchor
    }
  }

  return {
    kind: 'head',
    list: page,
    profiles: raw.profiles ?? {},
    clientAuthors: raw.clientAuthors ?? [],
    pagination: {
      hasMore: Boolean(raw.hasMore),
      nextBefore: raw.nextBefore ?? null,
      pendingOlderBefore: null
    },
    anchor: nextAnchor
  }
}
