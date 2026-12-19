// Keep zero Prisma/Redis imports: imported by redis-subscriber.extension.ts and hocuspocus.config.ts.

import type {
  CheckedBirthVerdict,
  RawHistorySectionTimelineReply,
  SectionTimelineAnchorRow
} from './historySectionTypes'

const SECTION_CHANGE_CACHE_MAX_ENTRIES = 500
const SECTION_CHANGE_CACHE_TTL_MS = 60_000
export const sectionChangeCacheKey = (documentId: string, anchor: number, head: number): string =>
  `${documentId}:${anchor}:${head}`

const SECTION_TIMELINE_CACHE_MAX_ENTRIES = 250
const SECTION_TIMELINE_CACHE_TTL_MS = 60_000
export const sectionTimelineCacheKey = (
  documentId: string,
  headVersion: number,
  beforeVersion: number | undefined,
  tocId: string
): string => `${documentId}:${headVersion}:${beforeVersion ?? 'head'}:${tocId}`

export interface SectionCacheEvictor {
  evictDocument: (documentId: string) => number
}

export interface SectionChangeCacheOptions {
  maxEntries?: number
  ttlMs?: number
  now?: () => number
}

interface BoundedTtlLru<V> {
  get: (key: string) => V | undefined
  set: (key: string, value: V, currentNow?: number) => number | undefined
  delete: (key: string) => boolean
  clear: () => void
  size: () => number
}

function createBoundedTtlLru<V>(options: {
  maxEntries: number
  ttlMs: number
  now: () => number
  onRemove?: (key: string, value: V) => void
}): BoundedTtlLru<V> {
  const { maxEntries, ttlMs, now, onRemove } = options
  const entries = new Map<string, { value: V; expiresAt: number }>()

  return {
    get(key) {
      const entry = entries.get(key)
      if (!entry) return undefined
      if (entry.expiresAt <= now()) {
        entries.delete(key)
        onRemove?.(key, entry.value)
        return undefined
      }
      entries.delete(key)
      entries.set(key, entry)
      return entry.value
    },
    set(key, value, currentNow = now()) {
      if (maxEntries <= 0) return undefined
      const existing = entries.get(key)
      if (existing) {
        entries.delete(key)
        onRemove?.(key, existing.value)
      }
      while (entries.size >= maxEntries) {
        const oldest = entries.entries().next().value
        if (oldest === undefined) break
        entries.delete(oldest[0])
        onRemove?.(oldest[0], oldest[1].value)
      }
      const expiresAt = currentNow + ttlMs
      entries.set(key, { value, expiresAt })
      return expiresAt
    },
    delete(key) {
      const existing = entries.get(key)
      if (!existing) return false
      entries.delete(key)
      onRemove?.(key, existing.value)
      return true
    },
    clear: () => entries.clear(),
    size: () => entries.size
  }
}

export interface SectionChangeCache extends SectionCacheEvictor {
  get: (key: string) => string[] | undefined
  set: (key: string, documentId: string, changedTocIds: readonly string[]) => void
  clear: () => void
  size: () => number
}

/** Bounded 500-entry 60 s Map LRU caching only `tocId[]` arrays (< 500 KB heap). */
export function createSectionChangeCache(options?: SectionChangeCacheOptions): SectionChangeCache {
  const docKeys = new Map<string, Set<string>>()
  const lru = createBoundedTtlLru<{
    readonly documentId: string
    readonly changedTocIds: readonly string[]
  }>({
    maxEntries: options?.maxEntries ?? SECTION_CHANGE_CACHE_MAX_ENTRIES,
    ttlMs: options?.ttlMs ?? SECTION_CHANGE_CACHE_TTL_MS,
    now: options?.now ?? Date.now,
    onRemove(key, entry) {
      const keys = docKeys.get(entry.documentId)
      if (!keys) return
      keys.delete(key)
      if (keys.size === 0) docKeys.delete(entry.documentId)
    }
  })

  return {
    get(key) {
      const entry = lru.get(key)
      return entry ? [...entry.changedTocIds] : undefined
    },
    set(key, documentId, changedTocIds) {
      if (lru.set(key, { documentId, changedTocIds: [...changedTocIds] }) === undefined) return
      let keys = docKeys.get(documentId)
      if (!keys) {
        keys = new Set()
        docKeys.set(documentId, keys)
      }
      keys.add(key)
    },
    evictDocument(documentId) {
      const keys = docKeys.get(documentId)
      if (!keys) return 0
      docKeys.delete(documentId)
      let removed = 0
      for (const key of keys) {
        if (lru.delete(key)) removed += 1
      }
      return removed
    },
    clear() {
      lru.clear()
      docKeys.clear()
    },
    size: () => lru.size()
  }
}

export interface CachedTimelinePage {
  /**
   * `since`- and viewer-independent reply payload (without `suggestedCompare`,
   * carrying raw unmasked `viaApp` strings so viewer masking runs strictly post-cache).
   */
  readonly baseReply: Omit<RawHistorySectionTimelineReply, 'suggestedCompare'>
  readonly formVersion: string | null
  readonly headPrint: string | null
  /** Lightweight anchor window for in-memory `since` resolution on page 1 cache hits. */
  readonly anchorWindow: readonly SectionTimelineAnchorRow[] | null
  readonly windowComplete: boolean
  /** Memoized single birth re-key verdict if already checked for this page. */
  readonly checkedBirth?: CheckedBirthVerdict | null
}

export interface TimelineReadToken {
  readonly documentId: string
  stale: boolean
}

export interface SectionTimelineCache extends SectionCacheEvictor {
  get: (key: string) => CachedTimelinePage | undefined
  getLatest: (
    documentId: string,
    beforeVersion: number | undefined,
    tocId: string
  ) => CachedTimelinePage | undefined
  beginRead: (documentId: string) => TimelineReadToken
  endRead: (token: TimelineReadToken) => void
  set: (
    key: string,
    documentId: string,
    headVersion: number,
    page: CachedTimelinePage,
    readToken?: TimelineReadToken
  ) => void
  clear: () => void
  size: () => number
  trackedDocCount: () => number
}

interface DocTimelineState {
  headVersion: number
  expiresAt: number
  keys: Set<string>
}

const cloneTimelinePage = (page: CachedTimelinePage): CachedTimelinePage => ({
  baseReply: {
    ...page.baseReply,
    entries: page.baseReply.entries.map((entry) => ({
      ...entry,
      contributors: [...entry.contributors]
    })),
    profiles: { ...page.baseReply.profiles }
  },
  formVersion: page.formVersion,
  headPrint: page.headPrint,
  anchorWindow: page.anchorWindow ? page.anchorWindow.map((row) => ({ ...row })) : null,
  windowComplete: page.windowComplete,
  checkedBirth: page.checkedBirth ? { ...page.checkedBirth } : null
})

export function createSectionTimelineCache(
  options?: SectionChangeCacheOptions
): SectionTimelineCache {
  const maxEntries = options?.maxEntries ?? SECTION_TIMELINE_CACHE_MAX_ENTRIES
  const ttlMs = options?.ttlMs ?? SECTION_TIMELINE_CACHE_TTL_MS
  const now = options?.now ?? Date.now
  const docState = new Map<string, DocTimelineState>()
  const activeReads = new Map<string, Set<TimelineReadToken>>()

  const lru = createBoundedTtlLru<{
    readonly documentId: string
    readonly page: CachedTimelinePage
  }>({
    maxEntries,
    ttlMs,
    now,
    onRemove(key, entry) {
      const state = docState.get(entry.documentId)
      if (!state) return
      state.keys.delete(key)
      if (state.keys.size === 0) docState.delete(entry.documentId)
    }
  })

  const purgeDoc = (documentId: string): number => {
    const state = docState.get(documentId)
    if (!state) return 0
    docState.delete(documentId)
    let removed = 0
    for (const key of state.keys) {
      if (lru.delete(key)) removed += 1
    }
    return removed
  }

  const get = (key: string): CachedTimelinePage | undefined => lru.get(key)?.page

  return {
    get,
    getLatest(documentId, beforeVersion, tocId) {
      const state = docState.get(documentId)
      if (!state) return undefined
      if (state.expiresAt <= now()) {
        purgeDoc(documentId)
        return undefined
      }
      return get(sectionTimelineCacheKey(documentId, state.headVersion, beforeVersion, tocId))
    },
    beginRead(documentId) {
      const token: TimelineReadToken = { documentId, stale: false }
      let tokens = activeReads.get(documentId)
      if (!tokens) {
        tokens = new Set()
        activeReads.set(documentId, tokens)
      }
      tokens.add(token)
      return token
    },
    endRead(token) {
      const tokens = activeReads.get(token.documentId)
      if (!tokens) return
      tokens.delete(token)
      if (tokens.size === 0) activeReads.delete(token.documentId)
    },
    set(key, documentId, headVersion, page, readToken) {
      if (maxEntries <= 0 || readToken?.stale) return
      const currentNow = now()
      const prevState = docState.get(documentId)
      if (prevState) {
        if (prevState.expiresAt <= currentNow || headVersion > prevState.headVersion) {
          purgeDoc(documentId)
        } else if (headVersion < prevState.headVersion) {
          return
        }
      }
      const expiresAt = lru.set(key, { documentId, page: cloneTimelinePage(page) }, currentNow)
      if (expiresAt === undefined) return
      let state = docState.get(documentId)
      if (!state) {
        state = { headVersion, expiresAt, keys: new Set() }
        docState.set(documentId, state)
      } else {
        state.expiresAt = Math.max(state.expiresAt, expiresAt)
      }
      state.keys.add(key)
    },
    evictDocument(documentId) {
      const inFlight = activeReads.get(documentId)
      if (inFlight) {
        for (const token of inFlight) token.stale = true
      }
      return purgeDoc(documentId)
    },
    clear() {
      for (const tokens of activeReads.values()) {
        for (const token of tokens) token.stale = true
      }
      lru.clear()
      docState.clear()
    },
    size: () => lru.size(),
    trackedDocCount: () => docState.size
  }
}

export const sectionChangeCache: SectionChangeCache = createSectionChangeCache()
export const sectionTimelineCache: SectionTimelineCache = createSectionTimelineCache()

export const sectionCaches: SectionCacheEvictor = {
  evictDocument: (documentId: string) =>
    sectionChangeCache.evictDocument(documentId) + sectionTimelineCache.evictDocument(documentId)
}

export interface SectionReadLimiter {
  tryAcquire: (connectionKey: object) => (() => void) | null
  inFlightCount: () => number
}

export function createSectionReadLimiter(
  maxPerConnection = 1,
  maxPerProcess = 2
): SectionReadLimiter {
  const perConnection = new WeakMap<object, number>()
  let inFlight = 0

  return {
    tryAcquire(connectionKey: object) {
      if (inFlight >= maxPerProcess) return null
      const connCount = perConnection.get(connectionKey) ?? 0
      if (connCount >= maxPerConnection) return null

      inFlight += 1
      perConnection.set(connectionKey, connCount + 1)

      let released = false
      return () => {
        if (released) return
        released = true
        inFlight = Math.max(0, inFlight - 1)
        const current = perConnection.get(connectionKey) ?? 0
        if (current <= 1) perConnection.delete(connectionKey)
        else perConnection.set(connectionKey, current - 1)
      }
    },
    inFlightCount: () => inFlight
  }
}
