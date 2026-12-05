import { useLocationHash } from '@hooks/useLocationHash'
import type { HistoryItem } from '@types'
import { splitHashRoute } from '@utils/splitHashRoute'
import Router from 'next/router'
import { useMemo } from 'react'

import { formatVersionDate } from './helpers'

const HISTORY_ROUTE = 'history'
const VERSION_QUERY = 'version'
const COMPARE_QUERY = 'compare'
const SINCE_QUERY = 'since'
const COMPARE_SINCE_VALUE = 'since'

const ISO_DATE_PREFIX = /^\d{4}-\d{2}-\d{2}T/

function parseIsoSince(raw: string | null): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!ISO_DATE_PREFIX.test(trimmed)) return null
  return Number.isFinite(Date.parse(trimmed)) ? trimmed : null
}

export type ParsedHistoryHash = {
  isHistory: boolean
  /** Valid version from hash, or null if absent / invalid query. */
  version: number | null
  /** `version` query present but not a finite number. */
  versionQueryInvalid: boolean
  /** True for `#history?compare=since` deep links from email, push, or bell. */
  compareSince: boolean
  /** Valid ISO instant from optional `since=<iso>` beside `compare=since`, else null. */
  since: string | null
}

export function parseHistoryHash(hash: string): ParsedHistoryHash {
  const { route, search } = splitHashRoute(hash)
  if (route !== HISTORY_ROUTE) {
    return {
      isHistory: false,
      version: null,
      versionQueryInvalid: false,
      compareSince: false,
      since: null
    }
  }
  const params = new URLSearchParams(search)
  const compareSince = params.get(COMPARE_QUERY) === COMPARE_SINCE_VALUE
  const since = compareSince ? parseIsoSince(params.get(SINCE_QUERY)) : null

  if (!params.has(VERSION_QUERY)) {
    return {
      isHistory: true,
      version: null,
      versionQueryInvalid: false,
      compareSince,
      since
    }
  }
  const v = params.get(VERSION_QUERY)
  if (v === null || v === '') {
    return {
      isHistory: true,
      version: null,
      versionQueryInvalid: true,
      compareSince,
      since
    }
  }
  const n = Number(v)
  if (!Number.isFinite(n)) {
    return {
      isHistory: true,
      version: null,
      versionQueryInvalid: true,
      compareSince,
      since
    }
  }
  return {
    isHistory: true,
    version: n,
    versionQueryInvalid: false,
    compareSince,
    since
  }
}

/**
 * An in-app link writes `#history` on a live page, so the listener matters as much as
 * the first read. The subscription is shared with the overlay-hash reader.
 */
export function useHistoryHash(): ParsedHistoryHash {
  const hash = useLocationHash()
  return useMemo(() => parseHistoryHash(hash), [hash])
}

/**
 * The hash opens History in the app. The `?version=` copy is the part a server sees, so a
 * shared link can unfurl that version's card (#668). The app strips it on arrival.
 */
export function buildHistoryShareUrl(version: number): string {
  const url = new URL(window.location.href)
  url.searchParams.set(VERSION_QUERY, String(version))
  url.hash = `${HISTORY_ROUTE}?${VERSION_QUERY}=${version}`
  return url.href
}

/**
 * Pure. For an address with `?version=<n>`: the same address without that query, opened
 * at History version n. Null when the query is absent or not a positive integer.
 */
export function versionQueryArrival(href: string): string | null {
  const url = new URL(href)
  const raw = url.searchParams.get(VERSION_QUERY)
  if (raw === null) return null
  url.searchParams.delete(VERSION_QUERY)
  if (/^[1-9]\d*$/.test(raw)) url.hash = `${HISTORY_ROUTE}?${VERSION_QUERY}=${raw}`
  return `${url.pathname}${url.search}${url.hash}`
}

/**
 * Takes `?version=` off the address on arrival, in place. The Router writes it, so its own
 * state drops the query too, and a later Back or address write never brings it back.
 */
export async function adoptVersionQuery(): Promise<void> {
  const to = versionQueryArrival(window.location.href)
  if (!to) return
  const oldURL = window.location.href
  await Router.replace(to, undefined, { shallow: true })
  notifyHashChange(oldURL)
}

/** `pushState` / `replaceState` never fire `hashchange`, so every hash reader would miss the write. */
export function notifyHashChange(oldURL: string): void {
  const newURL = window.location.href
  if (oldURL === newURL) return
  try {
    window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL }))
  } catch {
    window.dispatchEvent(new Event('hashchange'))
  }
}

function updateAppUrl(method: 'push' | 'replace', url: string): void {
  const oldURL = window.location.href
  // A replace rewrites THIS entry, so its router state must survive. Next reads
  // `e.state` on popstate, and a null there makes Back rewrite the address bar
  // instead of routing. A push mints a new entry, and copying the state onto it
  // would give two entries one index, so that arm keeps null.
  if (method === 'push') window.history.pushState(null, '', url)
  else window.history.replaceState(window.history.state, '', url)
  notifyHashChange(oldURL)
}

/** In-app navigation that must wake hash listeners (e.g. editor link → `#history`). */
export function pushAppUrlThenNotifyHashChange(pathWithSearchAndHash: string): void {
  updateAppUrl('push', pathWithSearchAndHash)
}

/** Rewrites this entry, keeps its router state, and wakes hash listeners. */
export function replaceAppUrlThenNotifyHashChange(pathWithSearchAndHash: string): void {
  updateAppUrl('replace', pathWithSearchAndHash)
}

export function replaceHistoryHashVersion(version: number | null): void {
  const { pathname, search } = window.location
  const url =
    version == null
      ? `${pathname}${search}`
      : `${pathname}${search}#${HISTORY_ROUTE}?${VERSION_QUERY}=${version}`
  updateAppUrl('replace', url)
}

export function clearHistoryHash(): void {
  replaceHistoryHashVersion(null)
}

export function normalizeToPlainHistoryHash(): void {
  const p = parseHistoryHash(window.location.hash)
  if (!p.isHistory) return
  if (p.version == null && !p.versionQueryInvalid && !p.compareSince && p.since == null) return
  const { pathname, search } = window.location
  updateAppUrl('replace', `${pathname}${search}#${HISTORY_ROUTE}`)
}

export function pickHistoryListItem(
  list: readonly HistoryItem[],
  version: number | null
): HistoryItem | null {
  if (!list.length) return null
  if (version != null) {
    const match = list.find((item) => item.version === version)
    if (match) return match
  }
  return list[0] ?? null
}

export function resolveHistoryListTargetVersion(
  list: readonly HistoryItem[],
  hash: string
): { targetVersion: number; invalidDeepLink: boolean } | null {
  const head = list[0]
  if (!head) {
    return null
  }
  const parsed = parseHistoryHash(hash)
  if (!parsed.isHistory) {
    return { targetVersion: head.version, invalidDeepLink: false }
  }
  if (parsed.versionQueryInvalid) {
    return { targetVersion: head.version, invalidDeepLink: true }
  }
  if (parsed.version == null) {
    return { targetVersion: head.version, invalidDeepLink: false }
  }
  if (!list.some((item) => item.version === parsed.version)) {
    return { targetVersion: head.version, invalidDeepLink: true }
  }
  return { targetVersion: parsed.version, invalidDeepLink: false }
}

/** Tooltip and `aria-label`. Uses the same clock the list shows. The URL still carries the id. */
export function copyVersionLinkTitle(createdAt: string): string {
  const { date, time } = formatVersionDate(createdAt)
  return `Copy link to the version from ${date} at ${time}`
}
