import type { Logger } from 'pino'

export interface TombstoneCandidate {
  documentId: string
  slug: string
}

export interface DrainTombstonedOptions<T extends TombstoneCandidate = TombstoneCandidate> {
  nextBatch: () => Promise<T[]>
  purge: (candidate: T) => Promise<{ purged: number }>
  logger: Logger
  batchSize: number
  maxBatches?: number
  logContext?: Record<string, unknown>
  failureMessage?: string
}

export interface DrainTombstonedResult {
  purged: number
  failed: number
}

/**
 * Drains soft-deleted documents in bounded batches with per-document failure
 * isolation. Stops when a batch is empty, smaller than `batchSize`, purges
 * nothing (preventing an infinite loop on stuck rows), or reaches `maxBatches`.
 */
export async function drainTombstonedDocuments<T extends TombstoneCandidate = TombstoneCandidate>({
  nextBatch,
  purge,
  logger,
  batchSize,
  maxBatches,
  logContext,
  failureMessage = 'Document purge failed'
}: DrainTombstonedOptions<T>): Promise<DrainTombstonedResult> {
  if (batchSize <= 0) return { purged: 0, failed: 0 }

  let totalPurged = 0
  let totalFailed = 0

  for (let batch = 0; maxBatches === undefined || batch < maxBatches; batch += 1) {
    const candidates = await nextBatch()
    if (candidates.length === 0) break

    let batchPurged = 0
    for (const candidate of candidates) {
      try {
        const { purged } = await purge(candidate)
        batchPurged += purged
        totalPurged += purged
      } catch (err) {
        totalFailed += 1
        logger.warn({ ...logContext, err, documentId: candidate.documentId }, failureMessage)
      }
    }

    if (batchPurged === 0 || candidates.length < batchSize) break
  }

  return { purged: totalPurged, failed: totalFailed }
}
