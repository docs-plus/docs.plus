import { useLocationHash } from '@hooks/useLocationHash'
import {
  consumeHistoryDismissEntry,
  historyDismissMarkerIsLive,
  whenHistoryDismissSettles
} from '@services/historyDismiss'
import { isValidSectionTocId } from '@services/sectionChanges'
import type { HistoryItem } from '@types'
import { splitHashRoute } from '@utils/splitHashRoute'
import Router from 'next/router'
import { useMemo } from 'react'

import { formatVersionDate } from './helpers'

const HISTORY_ROUTE = 'history'
const VERSION_QUERY = 'version'
const COMPARE_QUERY = 'compare'
const SINCE_QUERY = 'since'
const SECTION_QUERY = 'section'
const COMPARE_SINCE_VALUE = 'since'

const ISO_DATE_PREFIX = /^\d{4}-\d{2}-\d{2}T/
const POSITIVE_INT_PATTERN = /^[1-9]\d*$/

function parseIsoSince(raw: string | null): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!ISO_DATE_PREFIX.test(trimmed)) return null
  return Number.isFinite(Date.parse(trimmed)) ? trimmed : null
}

function parseSectionParam(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim()
  if (!trimmed) return null
  return isValidSectionTocId(trimmed) ? trimmed : null
}

function buildHistoryHash(params: { version?: number | null; section?: string | null }): string {
  const query = new URLSearchParams()
  const validSection = parseSectionParam(params.section)
  if (validSection) query.set(SECTION_QUERY, validSection)
  if (params.version != null) query.set(VERSION_QUERY, String(params.version))
  const qs = query.toString()
  return qs ? `${HISTORY_ROUTE}?${qs}` : HISTORY_ROUTE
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
  /** Valid section `toc-id` from `section=<tocId>`, else null. */
  section: string | null
}

const NOT_HISTORY_HASH: ParsedHistoryHash = {
  isHistory: false,
  version: null,
  versionQueryInvalid: false,
  compareSince: false,
  since: null,
  section: null
}

export function parseHistoryHash(hash: string): ParsedHistoryHash {
  const { route, search } = splitHashRoute(hash)
  if (route !== HISTORY_ROUTE) return NOT_HISTORY_HASH

  const params = new URLSearchParams(search)
  const compareSince = params.get(COMPARE_QUERY) === COMPARE_SINCE_VALUE
  const since = compareSince ? parseIsoSince(params.get(SINCE_QUERY)) : null
  const section = parseSectionParam(params.get(SECTION_QUERY))

  let version: number | null = null
  let versionQueryInvalid = false
  if (params.has(VERSION_QUERY)) {
    const raw = params.get(VERSION_QUERY)
    const parsed = raw ? Number(raw) : Number.NaN
    if (Number.isFinite(parsed)) version = parsed
    else versionQueryInvalid = true
  }

  return { isHistory: true, version, versionQueryInvalid, compareSince, since, section }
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
export function buildHistoryShareUrl(
  version: number,
  options?: { section?: string | null }
): string {
  const url = new URL(window.location.href)
  url.searchParams.set(VERSION_QUERY, String(version))
  const rawSection =
    options && 'section' in options
      ? options.section
      : parseHistoryHash(window.location.hash).section
  url.hash = buildHistoryHash({ version, section: rawSection })
  return url.href
}

/**
 * Reads the target version from `#history?version=<n>`, falling back to a valid
 * positive-integer `?version=<n>` search param while `adoptVersionQuery()` is still
 * awaiting `Router.replace`.
 */
export function readEffectiveHistoryVersion(
  hash: string,
  search: string = typeof window !== 'undefined' ? window.location.search : '',
  parsedHash?: ParsedHistoryHash
): number | null {
  const parsed = parsedHash ?? parseHistoryHash(hash)
  if (!parsed.isHistory) return null
  if (parsed.version != null) return parsed.version
  if (parsed.versionQueryInvalid) return null
  const rawSearchVersion = new URLSearchParams(search).get(VERSION_QUERY)
  if (rawSearchVersion && POSITIVE_INT_PATTERN.test(rawSearchVersion)) {
    return Number(rawSearchVersion)
  }
  return null
}

/**
 * Pure. For an address with `?version=<n>`: the same address without that query, opened
 * at History version n (preserving any valid `section=` already in the `#history` hash).
 * Null when the query is absent.
 */
export function versionQueryArrival(href: string): string | null {
  const url = new URL(href)
  const raw = url.searchParams.get(VERSION_QUERY)
  if (raw === null) return null
  url.searchParams.delete(VERSION_QUERY)
  if (POSITIVE_INT_PATTERN.test(raw)) {
    const existingSection = parseHistoryHash(url.hash).section
    url.hash = buildHistoryHash({ version: Number(raw), section: existingSection })
  }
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
  else {
    // Next reopens `as` when a later pop lands here, so it must name the new address.
    const state = window.history.state
    window.history.replaceState(state?.__N ? { ...state, as: url } : state, '', url)
  }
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

let asyncVersionWriteToken = 0

function replaceLocationHash(targetHash: string): void {
  const { pathname, search, hash } = window.location
  if (targetHash !== '' && hash === targetHash) return
  updateAppUrl('replace', `${pathname}${search}${targetHash}`)
}

export function replaceHistoryHashVersion(
  version: number | null,
  options?: { preserveSection?: boolean; section?: string | null }
): void {
  asyncVersionWriteToken += 1
  if (version == null) {
    replaceLocationHash('')
    return
  }
  let section: string | null = null
  if (options && 'section' in options) {
    section = parseSectionParam(options.section)
  } else if (options?.preserveSection !== false) {
    section = parseHistoryHash(window.location.hash).section
  }
  replaceLocationHash(`#${buildHistoryHash({ version, section })}`)
}

/**
 * Mobile drawer/sheet variant (#639): consumes any live `useHistoryDismiss` marker (or awaits
 * an in-flight pop) before rewriting the History hash so Safari's async `history.back()` never
 * clobbers the newly selected version or active section scope.
 */
export async function replaceHistoryHashVersionAsync(
  version: number | null,
  options?: {
    preserveSection?: boolean
    section?: string | null
    shouldCommit?: () => boolean
  }
): Promise<void> {
  const token = ++asyncVersionWriteToken
  await (historyDismissMarkerIsLive() ? consumeHistoryDismissEntry() : whenHistoryDismissSettles())
  if (token !== asyncVersionWriteToken) return
  if (version != null && !parseHistoryHash(window.location.hash).isHistory) return
  if (options?.shouldCommit && !options.shouldCommit()) return
  replaceHistoryHashVersion(version, options)
}

export function replaceHistoryHashSection(section: string | null): void {
  asyncVersionWriteToken += 1
  const parsed = parseHistoryHash(window.location.hash)
  if (!parsed.isHistory) return
  replaceLocationHash(`#${buildHistoryHash({ version: parsed.version, section })}`)
}

export function clearHistoryHash(): void {
  replaceHistoryHashVersion(null)
}

export function normalizeToPlainHistoryHash(options?: { stripSection?: boolean }): void {
  asyncVersionWriteToken += 1
  const parsed = parseHistoryHash(window.location.hash)
  if (!parsed.isHistory) return
  const keptSection = options?.stripSection ? null : parsed.section
  replaceLocationHash(`#${buildHistoryHash({ section: keptSection })}`)
}

export function resolveHistoryListTargetVersion(
  list: readonly HistoryItem[],
  hash: string,
  search?: string
): { targetVersion: number; invalidDeepLink: boolean } | null {
  const head = list[0]
  if (!head) return null
  const parsed = parseHistoryHash(hash)
  if (!parsed.isHistory) return { targetVersion: head.version, invalidDeepLink: false }
  if (parsed.versionQueryInvalid) return { targetVersion: head.version, invalidDeepLink: true }
  const effectiveVersion = readEffectiveHistoryVersion(hash, search, parsed)
  if (effectiveVersion == null) return { targetVersion: head.version, invalidDeepLink: false }
  return list.some((item) => item.version === effectiveVersion)
    ? { targetVersion: effectiveVersion, invalidDeepLink: false }
    : { targetVersion: head.version, invalidDeepLink: true }
}

/** Tooltip and `aria-label`. Uses the same clock the list shows. The URL still carries the id. */
export function copyVersionLinkTitle(createdAt: string): string {
  const { date, time } = formatVersionDate(createdAt)
  return `Copy link to the version from ${date} at ${time}`
}
