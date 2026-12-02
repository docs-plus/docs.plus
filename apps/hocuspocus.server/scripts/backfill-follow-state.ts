/**
 * Dual-source Follow backfill (Prisma half of #863).
 *
 * Promotes Supabase `public.workspace_members` rows from passive `'none'` to `'following'`
 * for document owners (`DocumentMetadata.ownerId`) and historical editors
 * (`Documents.contributors`, `DocumentClientAuthor` where `isAnonymous = false`).
 *
 * The SQL migration (`20261202190000`) already handles explicit mutes and active chatters;
 * passive visitors stay `'none'`. Sticky `'muted'` and `left_at IS NOT NULL` rows are never
 * touched, and `updated_at` / `left_at` are never written.
 *
 * Dry run by default (counts only); pass `--apply` to write in bounded batches.
 * Re-runs are idempotent.
 *
 * Run:
 *   bun --env-file=../../.env.local scripts/backfill-follow-state.ts [--apply] [--batch-size=100] [--pause-ms=100]
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import type { PrismaClient } from '../src/generated/prisma/client'
import { UUID_PATTERN } from '../src/lib/uuid'

export { UUID_PATTERN }

export const DEFAULT_MEMBER_BATCH_SIZE = 100
export const DEFAULT_PAUSE_EVERY = 50
export const DEFAULT_PAUSE_MS = 100

export interface DocumentEditorParticipantRow {
  documentId: string
  userId: string
}

export type EditorHistoryPrisma = Pick<PrismaClient, '$queryRaw'>

export interface BackfillFollowStateOptions {
  apply: boolean
  batchSize?: number
  pauseEvery?: number
  pauseMs?: number
  sleep?: (ms: number) => Promise<void>
  onBatchError?: (context: { documentId: string; batchSize: number; message: string }) => void
}

export interface BackfillFollowStateCounts {
  prismaDocuments: number
  prismaPairs: number
  skippedNonUuid: number
  batches: number
  eligibleToPromote: number
  promoted: number
  failedBatches: number
}

export interface WorkspaceFollowDistribution {
  none: number
  following: number
  muted: number
}

/**
 * Shared Prisma editor-history query reusable by v2.4.0 `#620`.
 *
 * Unions distinct `(documentId, userId)` pairs across:
 *   1. `DocumentMetadata.ownerId`
 *   2. `Documents.contributors`
 *   3. `DocumentClientAuthor.userId` (signed-in authors only: `isAnonymous = false`)
 *
 * Preserves exact-case `documentId` (`workspaces.id`, never lowercased — #574) and filters
 * to valid UUID `userId` values so downstream Supabase `uuid` predicates never raise 22P02.
 */
export async function queryDocumentEditorParticipants(
  db: EditorHistoryPrisma
): Promise<DocumentEditorParticipantRow[]> {
  return db.$queryRaw<DocumentEditorParticipantRow[]>`
    SELECT DISTINCT "documentId", "userId"
    FROM (
      SELECT dm."documentId" AS "documentId", dm."ownerId" AS "userId"
      FROM "DocumentMetadata" dm
      WHERE dm."ownerId" IS NOT NULL

      UNION

      SELECT d."documentId" AS "documentId", contributor AS "userId"
      FROM "Documents" d,
           LATERAL unnest(d."contributors") AS contributor

      UNION

      SELECT dca."documentId" AS "documentId", dca."userId" AS "userId"
      FROM "DocumentClientAuthor" dca
      WHERE dca."isAnonymous" = false
    ) participants
    WHERE "documentId" IS NOT NULL
      AND "userId" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    ORDER BY "documentId" ASC, "userId" ASC
  `
}

/**
 * Groups participant rows by exact-case `documentId`, deduplicating and validating UUIDs.
 * Keeps UUID normalization lowercase while preserving exact-case `documentId` (#574).
 */
export function groupParticipantsByDocument(rows: readonly DocumentEditorParticipantRow[]): {
  byDocument: Map<string, string[]>
  pairCount: number
  skippedNonUuid: number
} {
  const sets = new Map<string, Set<string>>()
  let skippedNonUuid = 0

  for (const row of rows) {
    if (!row.documentId) continue
    const candidate = typeof row.userId === 'string' ? row.userId.trim() : ''
    if (!UUID_PATTERN.test(candidate)) {
      skippedNonUuid += 1
      continue
    }
    const normalizedUuid = candidate.toLowerCase()
    let members = sets.get(row.documentId)
    if (!members) {
      members = new Set<string>()
      sets.set(row.documentId, members)
    }
    members.add(normalizedUuid)
  }

  const byDocument = new Map<string, string[]>()
  let pairCount = 0
  for (const [documentId, members] of sets.entries()) {
    const sorted = [...members].sort()
    byDocument.set(documentId, sorted)
    pairCount += sorted.length
  }

  return { byDocument, pairCount, skippedNonUuid }
}

/** Splits an array into fixed-size slices for bounded PostgREST `.in(...)` queries. */
export function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const safeSize = Math.max(1, Math.floor(size))
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += safeSize) {
    chunks.push(items.slice(i, i + safeSize))
  }
  return chunks
}

/** Parses bounded CLI non-negative integer flags like `--batch-size=100` (strict digits only). */
export function parsePositiveIntFlag(
  argv: readonly string[],
  flagName: string,
  fallback: number,
  min: number,
  max: number
): number {
  const prefix = `--${flagName}=`
  const match = argv.find((arg) => arg.startsWith(prefix))
  if (!match) return fallback
  const raw = match.slice(prefix.length)
  if (!/^\d+$/.test(raw)) return fallback
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isSafeInteger(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

/**
 * Promotes matching active passive `workspace_members` rows (`follow_state = 'none'` and
 * `left_at IS NULL`) to `'following'` in bounded batches, or counts them in dry-run mode.
 */
export async function runBackfillFollowState(
  db: EditorHistoryPrisma,
  supabase: SupabaseClient,
  options: BackfillFollowStateOptions
): Promise<BackfillFollowStateCounts> {
  const batchSize = options.batchSize ?? DEFAULT_MEMBER_BATCH_SIZE
  const pauseEvery = options.pauseEvery ?? DEFAULT_PAUSE_EVERY
  const pauseMs = options.pauseMs ?? DEFAULT_PAUSE_MS
  const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms))

  const rows = await queryDocumentEditorParticipants(db)
  const { byDocument, pairCount, skippedNonUuid } = groupParticipantsByDocument(rows)

  const counts: BackfillFollowStateCounts = {
    prismaDocuments: byDocument.size,
    prismaPairs: pairCount,
    skippedNonUuid,
    batches: 0,
    eligibleToPromote: 0,
    promoted: 0,
    failedBatches: 0
  }

  for (const [documentId, memberIds] of byDocument.entries()) {
    for (const memberBatch of chunkArray(memberIds, batchSize)) {
      if (
        counts.batches > 0 &&
        pauseEvery > 0 &&
        pauseMs > 0 &&
        counts.batches % pauseEvery === 0
      ) {
        await sleep(pauseMs)
      }
      counts.batches += 1

      const table = supabase.from('workspace_members')
      // Never writes left_at or updated_at (roster "Last seen").
      // Guarding follow_state = 'none' skips sticky 'muted' and already-'following' rows.
      // Apply uses `{ count: 'exact' }` without `.select()` for `Prefer: return=minimal, count=exact`.
      const query = options.apply
        ? table.update(
            { follow_state: 'following', content_email_muted_at: null },
            { count: 'exact' }
          )
        : table.select('id', { count: 'exact', head: true })

      const { count, error } = await query
        .eq('workspace_id', documentId)
        .in('member_id', memberBatch)
        .is('left_at', null)
        .eq('follow_state', 'none')

      if (error) {
        counts.failedBatches += 1
        options.onBatchError?.({
          documentId,
          batchSize: memberBatch.length,
          message: error.message
        })
        continue
      }

      const matched = count ?? 0
      counts.eligibleToPromote += matched
      if (options.apply) counts.promoted += matched
    }
  }

  return counts
}

/** Reads aggregate counts of active `workspace_members` rows by `follow_state`. */
export async function readFollowStateDistribution(
  supabase: SupabaseClient
): Promise<WorkspaceFollowDistribution> {
  const countState = async (state: 'none' | 'following' | 'muted'): Promise<number> => {
    const { count, error } = await supabase
      .from('workspace_members')
      .select('id', { count: 'exact', head: true })
      .is('left_at', null)
      .eq('follow_state', state)
    if (error) throw new Error(`Failed to count follow_state='${state}': ${error.message}`)
    return count ?? 0
  }

  const [none, following, muted] = await Promise.all([
    countState('none'),
    countState('following'),
    countState('muted')
  ])

  return { none, following, muted }
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply')
  const batchSize = parsePositiveIntFlag(
    process.argv,
    'batch-size',
    DEFAULT_MEMBER_BATCH_SIZE,
    1,
    500
  )
  const pauseMs = parsePositiveIntFlag(process.argv, 'pause-ms', DEFAULT_PAUSE_MS, 0, 5000)

  const [{ prisma }, { getServiceRoleClient }] = await Promise.all([
    import('../src/lib/prisma'),
    import('../src/lib/supabase')
  ])

  const supabase = getServiceRoleClient()
  if (!supabase) {
    console.error('Supabase service-role client is not configured (SUPABASE_URL / SERVICE_KEY).')
    await prisma.$disconnect()
    process.exit(1)
  }

  try {
    const before = await readFollowStateDistribution(supabase)
    const counts = await runBackfillFollowState(prisma, supabase, {
      apply,
      batchSize,
      pauseMs,
      onBatchError: ({ documentId, batchSize: size, message }) => {
        console.error(`  batch failed doc=${documentId} members=${size}: ${message}`)
      }
    })
    const after = apply ? await readFollowStateDistribution(supabase) : before

    console.log(apply ? 'Applied follow_state backfill.' : 'Dry run. Pass --apply to write.')
    console.log({
      batchSize,
      pauseMs,
      counts,
      activeDistributionBefore: before,
      activeDistributionAfter: after
    })

    if (counts.failedBatches > 0) {
      process.exitCode = 1
    }
  } finally {
    await prisma.$disconnect()
  }
}

if (import.meta.main) {
  await main()
}
