import { useSyncExternalStore } from 'react'

import {
  DOCUMENTS_SCOPE_STORAGE_KEY,
  DOCUMENTS_SORT_STORAGE_KEY,
  type DocumentsScope
} from '../constants'
import { MERGED_DOCUMENTS_SORT } from '../documentsQueryKey'
import type { DocumentSortKey } from '../types'

type Option<T extends string> = { value: T; label: string }

// Sort labels map 1:1 to the backend `sort` enum; server-side only (client sort breaks Load more).
const SORT_OPTIONS: Option<DocumentSortKey>[] = [
  { value: 'updatedAt_desc', label: 'Last modified' },
  { value: 'lastOpenedAt_desc', label: 'Last opened' },
  { value: 'createdAt_desc', label: 'Date created' },
  { value: 'title_asc', label: 'Name (A→Z)' },
  { value: 'title_desc', label: 'Name (Z→A)' }
]

const LIST_SCOPE_OPTIONS: Option<DocumentsScope>[] = [
  { value: 'all', label: 'All documents' },
  { value: 'owned', label: 'Owned by me' },
  { value: 'shared', label: 'Shared with me' },
  { value: 'joined', label: 'Joined' }
]

// Last opened is owner-only, so shared and joined lists omit it.
const NON_OWNED_SORT_OPTIONS = SORT_OPTIONS.filter((o) => o.value !== 'lastOpenedAt_desc')

const DEFAULT_SCOPE: DocumentsScope = 'all'
const DEFAULT_SORT: DocumentSortKey = MERGED_DOCUMENTS_SORT

// sessionStorage fires no `storage` event in its own tab, so each write notifies these.
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

// Storage can throw (blocked site data, private mode, a full quota). This load's picks
// live here first, so a failed write still shows and a read never throws during render.
const picks = new Map<string, string>()

const storageGet = (key: string): string | null => {
  try {
    return window.sessionStorage.getItem(key)
  } catch {
    return null
  }
}

const readStored = <T extends string>(key: string, options: Option<T>[], fallback: T): T => {
  const stored = picks.get(key) ?? storageGet(key)
  return options.find((o) => o.value === stored)?.value ?? fallback
}

const writeStored = (key: string, value: string) => {
  picks.set(key, value)
  try {
    window.sessionStorage.setItem(key, value)
  } catch {
    // Not kept across a reload; the Map still holds it for this load.
  }
  listeners.forEach((listener) => listener())
}

const readScope = () => readStored(DOCUMENTS_SCOPE_STORAGE_KEY, LIST_SCOPE_OPTIONS, DEFAULT_SCOPE)
const readSort = () => readStored(DOCUMENTS_SORT_STORAGE_KEY, SORT_OPTIONS, DEFAULT_SORT)

/**
 * The Show and sort picks that Settings → Documents and the Home card share. Both read one
 * session key each, so both lists use one query key and a pick in one shows in the other.
 */
export function useDocumentsListPrefs() {
  const listScope = useSyncExternalStore(subscribe, readScope, () => DEFAULT_SCOPE)
  const storedSort = useSyncExternalStore(subscribe, readSort, () => DEFAULT_SORT)
  const hidesLastOpened = listScope === 'shared' || listScope === 'joined'

  return {
    listScope,
    // Keep the stored sort intact so it returns when leaving Shared with me or Joined.
    sortKey: hidesLastOpened && storedSort === 'lastOpenedAt_desc' ? DEFAULT_SORT : storedSort,
    scopeOptions: LIST_SCOPE_OPTIONS,
    sortOptions: hidesLastOpened ? NON_OWNED_SORT_OPTIONS : SORT_OPTIONS,
    setListScope: (value: DocumentsScope) => writeStored(DOCUMENTS_SCOPE_STORAGE_KEY, value),
    setSortKey: (value: DocumentSortKey) => writeStored(DOCUMENTS_SORT_STORAGE_KEY, value)
  }
}
