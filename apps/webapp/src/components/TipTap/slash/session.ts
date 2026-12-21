import { useSyncExternalStore } from 'react'

import type {
  SlashCategoryFilter,
  SlashGroup,
  SlashItem,
  SlashSession,
  SlashSessionSyncInput
} from './types'

/** Unmatched characters past the last matching prefix before silently exiting `/`. */
const SLASH_UNMATCHED_DISMISS_CHARS = 3

const SLASH_CATEGORY_GROUPS: Readonly<
  Record<Exclude<SlashCategoryFilter, 'all'>, readonly SlashGroup[]>
> = {
  table: ['table'],
  blocks: ['blocks', 'media'],
  inline: ['inline'],
  color: ['textColor'],
  highlight: ['highlight']
}

export function matchesSlashCategoryFilter(item: SlashItem, filter: SlashCategoryFilter): boolean {
  if (filter === 'all') return true
  return item.group !== undefined && SLASH_CATEGORY_GROUPS[filter].includes(item.group)
}

function applyCategoryFilter(
  unfilteredItems: SlashItem[],
  query: string,
  filter: SlashCategoryFilter
): SlashItem[] {
  if (filter === 'all' || query.trim().length > 0) return unfilteredItems
  return unfilteredItems.filter((item) => matchesSlashCategoryFilter(item, filter))
}

// One active session at a time. The desktop listbox and the phone sheet read the same state,
// so the plugin key handler and a pointer/touch tap both move and pick through here.
let session: SlashSession | null = null
let lastQuery: string | null = null
let lastMatchedQueryLength = 0
let activeCategoryFilter: SlashCategoryFilter = 'all'
const listeners = new Set<() => void>()

const emit = () => listeners.forEach((listener) => listener())

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Pure helper deciding when a non-matching `/` query should auto-dismiss silently so
 * typing prose paths (`/usr/bin`, `/config`) never traps the user in an empty popover.
 */
export function shouldAutoDismissSlashQuery(
  query: string,
  matchCount: number,
  lastMatchedLength: number = lastMatchedQueryLength
): boolean {
  if (query.includes('/')) return true
  if (matchCount > 0) return false
  return query.length - lastMatchedLength > SLASH_UNMATCHED_DISMISS_CHARS
}

export function getSlashSession(): SlashSession | null {
  return session
}

/**
 * Syncs the active slash session from a Suggestion update.
 * Preserves the current highlight when `query` is unchanged (e.g. a remote edit shifts the
 * range) and ignores the empty `loading` pass before `items()` resolves.
 */
export function syncSlashSession({
  query,
  items,
  pick,
  loading,
  context = null
}: SlashSessionSyncInput): void {
  if (loading) return
  if (items.length > 0) {
    lastMatchedQueryLength = query.length
  } else if (query.length < lastMatchedQueryLength) {
    lastMatchedQueryLength = query.length
  }

  // Reset mobile category filter on fresh open, non-empty query, or leaving table context.
  if (session === null || query.trim().length > 0) {
    activeCategoryFilter = 'all'
  } else if (activeCategoryFilter === 'table' && !context?.inTable) {
    activeCategoryFilter = 'all'
  }

  const visibleItems = applyCategoryFilter(items, query, activeCategoryFilter)
  const currentIndex = session?.selectedIndex ?? 0
  const selectedIndex = query === lastQuery ? Math.min(currentIndex, visibleItems.length - 1) : 0
  lastQuery = query
  session = {
    query,
    items: visibleItems,
    unfilteredItems: items,
    categoryFilter: activeCategoryFilter,
    selectedIndex: Math.max(0, selectedIndex),
    context,
    pick
  }
  emit()
}

/** Updates the active mobile category filter and clamps keyboard selection to visible items. */
export function setSlashCategoryFilter(filter: SlashCategoryFilter): void {
  if (!session) {
    activeCategoryFilter = filter
    return
  }
  const hasQuery = session.query.trim().length > 0
  const nextFilter: SlashCategoryFilter =
    hasQuery || (filter === 'table' && !session.context?.inTable) ? 'all' : filter
  if (nextFilter === session.categoryFilter) return

  activeCategoryFilter = nextFilter
  const visibleItems = applyCategoryFilter(session.unfilteredItems, session.query, nextFilter)
  session = {
    ...session,
    categoryFilter: nextFilter,
    items: visibleItems,
    selectedIndex: 0
  }
  emit()
}

export function clearSlashSession(): void {
  lastQuery = null
  lastMatchedQueryLength = 0
  activeCategoryFilter = 'all'
  if (session === null) return
  session = null
  emit()
}

export function moveSlashSelection(delta: number): boolean {
  if (!session || session.items.length === 0) return false
  const count = session.items.length
  session = { ...session, selectedIndex: (session.selectedIndex + delta + count) % count }
  emit()
  return true
}

export function selectSlashIndex(index: number): void {
  if (!session || index < 0 || index >= session.items.length || index === session.selectedIndex) {
    return
  }
  session = { ...session, selectedIndex: index }
  emit()
}

export function pickSlashIndex(index: number): boolean {
  const item = session?.items[index]
  if (!session || !item) return false
  session.pick(item)
  return true
}

/** False when nothing matches, so Enter keeps its normal meaning. */
export function pickSlashSelection(): boolean {
  return session ? pickSlashIndex(session.selectedIndex) : false
}

export const useSlashSession = (): SlashSession | null =>
  useSyncExternalStore(
    subscribe,
    () => session,
    () => null
  )
