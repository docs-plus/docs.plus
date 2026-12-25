import { useSyncExternalStore } from 'react'

import type { SlashItem, SlashSession, SlashSessionSyncInput } from './types'

/** Unmatched characters past the last matching prefix before silently exiting `/`. */
const SLASH_UNMATCHED_DISMISS_CHARS = 3

export const SLASH_SWATCH_COLUMNS = 5

// One active session at a time. The desktop listbox and the phone sheet read the same state,
// so the plugin key handler and a pointer/touch tap both move and pick through here.
let session: SlashSession | null = null
let lastQuery: string | null = null
let lastMatchedQueryLength = 0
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

const firstSelectable = (items: SlashItem[]): number =>
  items.findIndex((item) => !item.disabledReason)

/** The picked row follows its id, so a re-synced list never moves it to another command. */
function keepSelection(items: SlashItem[]): number {
  if (!session) return firstSelectable(items)
  const pickedId = session.items[session.selectedIndex]?.id
  const at = items.findIndex((item) => item.id === pickedId && !item.disabledReason)
  if (at >= 0) return at
  const clamped = Math.min(Math.max(session.selectedIndex, 0), items.length - 1)
  return items[clamped] && !items[clamped].disabledReason ? clamped : firstSelectable(items)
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

  const sameQuery = session !== null && query === lastQuery
  const openedId = sameQuery ? session?.opened?.id : undefined
  const opened = items.find((item) => item.id === openedId) ?? null
  const visible = opened?.swatches ?? items
  lastQuery = query
  session = {
    query,
    items: visible,
    listItems: items,
    opened,
    selectedIndex: sameQuery ? keepSelection(visible) : firstSelectable(visible),
    context,
    pick
  }
  emit()
}

export function clearSlashSession(): void {
  lastQuery = null
  lastMatchedQueryLength = 0
  if (session === null) return
  session = null
  emit()
}

/** False when no row can be picked, so the key keeps its normal meaning. */
export function moveSlashSelection(delta: number): boolean {
  if (!session || session.selectedIndex < 0) return false
  const count = session.items.length
  const next = session.selectedIndex + delta
  // The list wraps. A swatch grid stops at its edges, so a row step keeps its column.
  if (session.opened && (next < 0 || next >= count)) return true
  session = { ...session, selectedIndex: (next + count) % count }
  emit()
  return true
}

export function selectSlashIndex(index: number): void {
  const item = session?.items[index]
  if (!session || !item || item.disabledReason || index === session.selectedIndex) return
  session = { ...session, selectedIndex: index }
  emit()
}

function openSlashSwatches(index = session?.selectedIndex ?? -1): boolean {
  const item = session?.items[index]
  if (!session || !item?.swatches) return false
  session = { ...session, opened: item, items: item.swatches, selectedIndex: 0 }
  emit()
  return true
}

export function closeSlashSwatches(): boolean {
  if (!session?.opened) return false
  const { listItems, opened } = session
  const selectedIndex = listItems.findIndex((item) => item.id === opened.id)
  session = { ...session, opened: null, items: listItems, selectedIndex }
  emit()
  return true
}

export function pickSlashIndex(index: number): boolean {
  const item = session?.items[index]
  if (!session || !item || item.disabledReason) return false
  if (item.swatches) return openSlashSwatches(index)
  session.pick(item)
  return true
}

/** False when nothing can be picked, so Enter keeps its normal meaning. */
export function pickSlashSelection(): boolean {
  return session ? pickSlashIndex(session.selectedIndex) : false
}

/** The menu's keys. Escape belongs to the Suggestion plugin. */
export function handleSlashKey(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey'>
): boolean {
  if (!session) return false
  // A modified key keeps its editor meaning, such as a line break or a longer selection.
  if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false
  const step = session.opened ? SLASH_SWATCH_COLUMNS : 1

  switch (event.key) {
    case 'ArrowDown':
      return moveSlashSelection(step)
    case 'ArrowUp':
      return moveSlashSelection(-step)
    case 'Enter':
      return pickSlashSelection()
    case 'Tab':
      return session.query ? pickSlashSelection() : false
    case 'ArrowRight':
      return session.opened ? moveSlashSelection(1) : openSlashSwatches()
    case 'ArrowLeft':
      if (!session.opened) return false
      return session.selectedIndex === 0 ? closeSlashSwatches() : moveSlashSelection(-1)
    default:
      return false
  }
}

export const useSlashSession = (): SlashSession | null =>
  useSyncExternalStore(
    subscribe,
    () => session,
    () => null
  )
