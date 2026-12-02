/**
 * Bounded per-process LRU cache and concurrency limiter for pad-mount
 * `history.section` (`changed-toc` & `heading-status`) reads. Imports zero
 * Redis, Prisma, or env values so unit tests load it with no infrastructure.
 */

import { createSingleFlight } from './singleFlight'

export const SECTION_CHANGE_CACHE_MAX_ENTRIES = 500
export const SECTION_CHANGE_CACHE_TTL_MS = 60_000

export const sectionChangeCacheKey = (
  documentId: string,
  anchorVersion: number,
  headVersion: number
): string => `${documentId}:${anchorVersion}:${headVersion}`

interface CacheEntry {
  documentId: string
  changedTocIds: string[]
  expiresAt: number
}

interface ActiveFlight {
  documentId: string
  invalidated: boolean
}

export interface SectionChangeCache {
  get: (key: string) => string[] | undefined
  set: (key: string, documentId: string, changedTocIds: readonly string[]) => void
  getOrLoad: (
    key: string,
    documentId: string,
    load: () => Promise<string[] | null>
  ) => Promise<string[] | null>
  evictDocument: (documentId: string) => number
  clear: () => void
  size: () => number
}

export interface SectionChangeCacheOptions {
  maxEntries?: number
  ttlMs?: number
  now?: () => number
}

/**
 * Bounded 500-entry 60 s LRU caching only `tocId[]` arrays (< 500 KB heap)
 * behind `createSingleFlight`, with document-wide eviction on `doc:{id}:saved`.
 */
export const createSectionChangeCache = (
  options?: SectionChangeCacheOptions
): SectionChangeCache => {
  const maxEntries = options?.maxEntries ?? SECTION_CHANGE_CACHE_MAX_ENTRIES
  const ttlMs = options?.ttlMs ?? SECTION_CHANGE_CACHE_TTL_MS
  const now = options?.now ?? Date.now

  const entries = new Map<string, CacheEntry>()
  const singleFlight = createSingleFlight<string[] | null>()
  const activeFlights = new Map<string, ActiveFlight>()

  const get = (key: string): string[] | undefined => {
    const entry = entries.get(key)
    if (!entry) return undefined
    if (entry.expiresAt <= now()) {
      entries.delete(key)
      return undefined
    }
    // Refresh recency for LRU ordering.
    entries.delete(key)
    entries.set(key, entry)
    return [...entry.changedTocIds]
  }

  const set = (key: string, documentId: string, changedTocIds: readonly string[]): void => {
    if (maxEntries <= 0) return
    entries.delete(key)
    while (entries.size >= maxEntries) {
      const oldestKey = entries.keys().next().value
      if (oldestKey === undefined) break
      entries.delete(oldestKey)
    }
    entries.set(key, {
      documentId,
      changedTocIds: [...changedTocIds],
      expiresAt: now() + ttlMs
    })
  }

  const getOrLoad = async (
    key: string,
    documentId: string,
    load: () => Promise<string[] | null>
  ): Promise<string[] | null> => {
    const cached = get(key)
    if (cached !== undefined) return cached

    return singleFlight(key, async () => {
      const rechecked = get(key)
      if (rechecked !== undefined) return rechecked

      const flight: ActiveFlight = { documentId, invalidated: false }
      activeFlights.set(key, flight)
      try {
        const loaded = await load()
        if (loaded !== null && !flight.invalidated) {
          set(key, documentId, loaded)
        }
        return loaded ? [...loaded] : null
      } finally {
        if (activeFlights.get(key) === flight) {
          activeFlights.delete(key)
        }
      }
    })
  }

  const evictDocument = (documentId: string): number => {
    let removed = 0
    for (const [key, entry] of entries) {
      if (entry.documentId === documentId) {
        entries.delete(key)
        removed += 1
      }
    }
    for (const flight of activeFlights.values()) {
      if (flight.documentId === documentId) {
        flight.invalidated = true
      }
    }
    return removed
  }

  const clear = (): void => {
    entries.clear()
    for (const flight of activeFlights.values()) {
      flight.invalidated = true
    }
  }

  return {
    get,
    set,
    getOrLoad,
    evictDocument,
    clear,
    size: () => entries.size
  }
}

export const sectionChangeCache = createSectionChangeCache()

export interface SectionReadLimiter {
  tryAcquire: (connectionKey: object) => (() => void) | null
  inFlightCount: () => number
}

/**
 * Bounds `history.section` DB concurrency to 1 in-flight read per connection
 * and 2 per process so bursts never starve `DB_POOL_SIZE=5`.
 */
export const createSectionReadLimiter = (
  maxPerConnection = 1,
  maxPerProcess = 2
): SectionReadLimiter => {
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
