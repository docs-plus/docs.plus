import { type AiAppProvenanceLabel, isAiAppProvenanceLabel } from '@docs.plus/app-trust'
import type { Logger } from 'pino'

import { chunkIds, mapWithConcurrency } from './concurrency'
import { isRecord } from './isRecord'
import { documentsServiceLogger } from './logger'
import { type AppSupabaseClient, getServiceRoleClient } from './supabase'

const MASK_CHUNK_SIZE = 100
const MASK_CHUNK_CONCURRENCY = 4

/**
 * Returns the subset of `userIds` whose AI app brand must be masked to `'AI'`
 * for non-author viewers (`users.notification_preferences.mask_ai_app_name = true`).
 *
 * Kept strictly separate from `ProfileLite` / `src/lib/profiles.ts` so
 * `notification_preferences` never leaks onto any public profile payload.
 */
export type LoadMaskedAiAuthorIds = (userIds: string[]) => Promise<ReadonlySet<string>>

const isMaskedValue = (value: unknown): boolean => value === true || value === 'true'

/**
 * Batch-reads `users.notification_preferences->>mask_ai_app_name` via service_role.
 * Fails closed: when Supabase is unconfigured, a chunk query errors/throws, or a
 * requested user row is missing, those ids are treated as masked (`'AI'`) so an
 * outage never leaks a masked brand to non-authors.
 */
export const createLoadMaskedAiAuthorIds = (
  deps: {
    getClient?: () => AppSupabaseClient | null
    logger?: Pick<Logger, 'warn'>
  } = {}
): LoadMaskedAiAuthorIds => {
  const getClient = deps.getClient ?? getServiceRoleClient
  const logger = deps.logger ?? documentsServiceLogger

  return async (userIds) => {
    const unique = [...new Set(userIds.filter(Boolean))]
    if (unique.length === 0) return new Set()

    const supabase = getClient()
    if (!supabase) return new Set(unique)

    const chunks = chunkIds(unique, MASK_CHUNK_SIZE)
    const settled = await mapWithConcurrency(chunks, MASK_CHUNK_CONCURRENCY, async (chunk) => {
      try {
        const { data, error } = await supabase
          .from('users')
          .select('id, mask_ai_app_name:notification_preferences->>mask_ai_app_name')
          .in('id', chunk)
        if (error) {
          logger.warn(
            { err: error, count: chunk.length },
            'AI provenance mask preference lookup failed; masking chunk to AI'
          )
          return chunk
        }
        const rows = Array.isArray(data) ? data : []
        const seen = new Map<string, boolean>()
        for (const row of rows) {
          if (!isRecord(row) || typeof row.id !== 'string') continue
          seen.set(row.id, isMaskedValue(row.mask_ai_app_name))
        }
        // Fail closed for missing rows too so deleted/unresolvable accounts never leak brand names.
        return chunk.filter((id) => seen.get(id) !== false)
      } catch (err) {
        logger.warn(
          { err, count: chunk.length },
          'AI provenance mask preference lookup threw; masking chunk to AI'
        )
        return chunk
      }
    })

    const masked = new Set<string>()
    for (let i = 0; i < settled.length; i++) {
      const entry = settled[i]
      if (entry?.status === 'fulfilled') {
        for (const id of entry.value) masked.add(id)
      } else {
        for (const id of chunks[i] ?? []) masked.add(id)
      }
    }
    return masked
  }
}

export const loadMaskedAiAuthorIds: LoadMaskedAiAuthorIds = createLoadMaskedAiAuthorIds()

/**
 * Collects author ids whose branded (`'Claude' | 'ChatGPT'`) version rows require a
 * `mask_ai_app_name` check for `viewerUserId`. Skips null/`'AI'` rows and the viewer's own rows.
 */
export const collectMaskCheckAuthorIds = (
  rows: readonly { viaApp?: string | null; triggeredBy: string | null }[],
  viewerUserId: string | null
): string[] => {
  const ids = new Set<string>()
  for (const row of rows) {
    if (!isAiAppProvenanceLabel(row.viaApp) || row.viaApp === 'AI') continue
    if (!row.triggeredBy) continue
    if (viewerUserId !== null && row.triggeredBy === viewerUserId) continue
    ids.add(row.triggeredBy)
  }
  return [...ids]
}

/** Projects one version row's visible `viaApp` label relative to `viewerUserId`. */
export const projectVisibleViaApp = (
  row: { viaApp?: string | null; triggeredBy: string | null },
  viewerUserId: string | null,
  maskedAuthorIds: ReadonlySet<string>
): AiAppProvenanceLabel | null => {
  if (!isAiAppProvenanceLabel(row.viaApp)) return null
  if (row.viaApp === 'AI') return 'AI'
  // Authors always see their own verified brand ("What you see").
  if (viewerUserId !== null && row.triggeredBy === viewerUserId) return row.viaApp
  // Unattributed branded row or author enabled masking -> generic 'AI'.
  if (!row.triggeredBy || maskedAuthorIds.has(row.triggeredBy)) return 'AI'
  return row.viaApp
}

/**
 * Shared fail-closed helper for version history surfaces: collects only non-author
 * branded rows (skipping Supabase completely when none exist) and masks every queried
 * author to `'AI'` if the preference lookup throws.
 */
export async function resolveMaskedAiAuthorsSafe(
  rows: readonly { viaApp?: string | null; triggeredBy: string | null }[],
  viewerUserId: string | null,
  deps: {
    loadMaskedAiAuthorIds?: LoadMaskedAiAuthorIds
    logger?: Pick<Logger, 'warn'>
    logMessage?: string
  } = {}
): Promise<ReadonlySet<string>> {
  const maskCheckIds = collectMaskCheckAuthorIds(rows, viewerUserId)
  if (maskCheckIds.length === 0) return new Set()
  const loadMasked = deps.loadMaskedAiAuthorIds ?? loadMaskedAiAuthorIds
  try {
    return await loadMasked(maskCheckIds)
  } catch (err) {
    deps.logger?.warn(
      { err, count: maskCheckIds.length },
      deps.logMessage ?? 'AI provenance mask lookup failed; masking to AI'
    )
    return new Set(maskCheckIds)
  }
}
