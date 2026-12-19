import { type AiAppProvenanceLabel, appLabelFromRedirectUris } from '@docs.plus/app-trust'

import { createSingleFlight } from '../../../lib/singleFlight'
import type { ResolveAppLabel } from '../types'
import type { ClientRedirectsLookup } from './grantRedirects'

/** Positive OAuth client redirect classification cache TTL (5 minutes). */
export const APP_LABEL_CACHE_TTL_MS = 5 * 60 * 1000
/** Short negative TTL on lookup failure so transient GoTrue hiccups recover quickly without hammering. */
export const APP_LABEL_FAILURE_TTL_MS = 30 * 1000
/** Upper bound on cached `clientId` entries to prevent unbounded memory growth. */
export const APP_LABEL_CACHE_MAX_ENTRIES = 1000

export interface AppLabelResolverDeps {
  lookupRedirects: ClientRedirectsLookup
  ttlMs?: number
  failureTtlMs?: number
  maxEntries?: number
  now?: () => number
}

interface CacheEntry {
  label: AiAppProvenanceLabel
  expiresAt: number
}

/**
 * Resolves an MCP caller's OAuth `client_id` into its verified brand provenance label
 * (`'Claude' | 'ChatGPT' | 'AI'`) from registered redirect URIs via `@docs.plus/app-trust`.
 *
 * Uses bounded-size LRU eviction, positive/failure TTLs, and single-flight deduplication
 * so repeated MCP writes never flood Supabase Auth. Never throws: unknown clients or
 * lookup outages degrade cleanly to `'AI'`.
 */
export const createAppLabelResolver = (deps: AppLabelResolverDeps): ResolveAppLabel => {
  const ttlMs = deps.ttlMs ?? APP_LABEL_CACHE_TTL_MS
  const failureTtlMs = deps.failureTtlMs ?? APP_LABEL_FAILURE_TTL_MS
  const maxEntries = Math.max(1, deps.maxEntries ?? APP_LABEL_CACHE_MAX_ENTRIES)
  const now = deps.now ?? Date.now

  const cache = new Map<string, CacheEntry>()
  const singleFlight = createSingleFlight<AiAppProvenanceLabel>()

  const readCached = (clientId: string, currentMs: number): AiAppProvenanceLabel | null => {
    const hit = cache.get(clientId)
    if (!hit) return null
    if (hit.expiresAt <= currentMs) {
      cache.delete(clientId)
      return null
    }
    // Promote on hit so eviction drops the least-recently-used client first.
    cache.delete(clientId)
    cache.set(clientId, hit)
    return hit.label
  }

  const writeCached = (clientId: string, label: AiAppProvenanceLabel, durationMs: number): void => {
    if (durationMs <= 0) return
    const currentMs = now()
    if (cache.has(clientId)) {
      cache.delete(clientId)
    } else if (cache.size >= maxEntries) {
      const oldestKey = cache.keys().next().value
      if (oldestKey !== undefined) cache.delete(oldestKey)
    }
    cache.set(clientId, { label, expiresAt: currentMs + durationMs })
  }

  return async (rawClientId) => {
    const clientId = rawClientId.trim()
    if (!clientId) return 'AI'

    const hit = readCached(clientId, now())
    if (hit !== null) return hit

    return singleFlight(clientId, async () => {
      const recheck = readCached(clientId, now())
      if (recheck !== null) return recheck

      try {
        const result = await deps.lookupRedirects(clientId)
        if (!result.ok) {
          writeCached(clientId, 'AI', failureTtlMs)
          return 'AI'
        }
        const label = appLabelFromRedirectUris(result.redirectUris)
        writeCached(clientId, label, ttlMs)
        return label
      } catch {
        writeCached(clientId, 'AI', failureTtlMs)
        return 'AI'
      }
    })
  }
}
