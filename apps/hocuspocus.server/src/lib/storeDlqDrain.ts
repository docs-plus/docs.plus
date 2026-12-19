/**
 * Operator-driven dead-letter drain for `store-documents-dlq`.
 * Replays stranded saves through `enqueueStoreDocument` so the worker's
 * `FOR UPDATE` merge stays the sole append path. Script-only — never import from `rest-api`.
 */

import { config } from '../config/env'
import type { StoreDlqDrainResult } from '../types'
import { prisma } from './prisma'
import { buildStoreJobId, enqueueStoreDocument, getDeadLetterQueue } from './queue'
import { judgeStoreDlqEntry } from './storeDlqDisposition'

// One hydrated slice per pass so inline base64 blobs never blow heap on a deep DLQ.
const DLQ_DRAIN_BATCH = 50

// DLQ states with no worker to move them.
const DLQ_PARKED_STATES = ['waiting', 'delayed', 'prioritized'] as const

// Past this age a document may have been hard-purged, making a replay indistinguishable
// from a genuinely lost first save.
const DELETE_RETENTION_MS = config.worker.deleteRetentionDays * 24 * 60 * 60 * 1000

/**
 * Inspects (dry-run) or replays/removes (`apply: true`) up to `DLQ_DRAIN_BATCH`
 * parked store dead-letter jobs.
 */
export async function drainStoreDeadLetterQueue({
  apply,
  documentId
}: {
  apply: boolean
  /** Narrows the pass to one documentId within the current batch window. */
  documentId?: string
}): Promise<StoreDlqDrainResult> {
  const dlq = getDeadLetterQueue()
  const counts = await dlq.getJobCounts(...DLQ_PARKED_STATES)
  const jobs = (await dlq.getJobs([...DLQ_PARKED_STATES], 0, DLQ_DRAIN_BATCH - 1))
    .slice(0, DLQ_DRAIN_BATCH)
    .filter((job) => documentId === undefined || job.data.documentName === documentId)
  const documentIds = [...new Set(jobs.map((job) => job.data.documentName))]

  const [metadataRows, headRows, tombstoneRows] = await Promise.all([
    prisma.documentMetadata.findMany({
      where: { documentId: { in: documentIds } },
      select: { documentId: true, deletedAt: true }
    }),
    prisma.documents.groupBy({
      by: ['documentId'],
      where: { documentId: { in: documentIds } },
      _max: { version: true, createdAt: true }
    }),
    prisma.documentPurgeTombstone.findMany({
      where: { documentId: { in: documentIds } },
      select: { documentId: true }
    })
  ])
  const trashed = new Set(
    metadataRows.filter((row) => row.deletedAt !== null).map((row) => row.documentId)
  )
  const known = new Set(metadataRows.map((row) => row.documentId))
  const purged = new Set(tombstoneRows.map((row) => row.documentId))
  const heads = new Map(headRows.map((row) => [row.documentId, row._max]))

  const result: StoreDlqDrainResult = {
    entries: [],
    replayed: 0,
    discarded: 0,
    skipped: 0,
    unresolved: 0,
    depth: Object.values(counts).reduce((sum, n) => sum + n, 0)
  }

  for (const job of jobs) {
    const data = job.data
    const state = data.state ? Buffer.from(data.state, 'base64') : null
    const head = heads.get(data.documentName)
    const { disposition, headSupersedes } = judgeStoreDlqEntry(
      {
        hasState: state !== null,
        known: known.has(data.documentName),
        trashed: trashed.has(data.documentName),
        purged: purged.has(data.documentName),
        headCreatedAt: head?.createdAt ?? null,
        failedAt: data.failedAt
      },
      Date.now(),
      DELETE_RETENTION_MS
    )

    result.entries.push({
      jobId: job.id ?? '(no id)',
      documentName: data.documentName,
      stateBytes: state?.byteLength ?? 0,
      headVersion: head?.version ?? null,
      headSupersedes,
      failureReason: data.failureReason,
      failedAt: data.failedAt,
      disposition
    })
    if (disposition === 'replay') result.replayed += 1
    if (disposition === 'discard') result.discarded += 1
    if (disposition === 'skip-trashed') result.skipped += 1
    if (disposition === 'unresolved') result.unresolved += 1

    if (!apply || disposition === 'unresolved') continue

    if (disposition === 'replay' && state) {
      await enqueueStoreDocument({
        jobId: buildStoreJobId(data.documentName, state, data.context?.versionForceKey),
        documentName: data.documentName,
        state,
        context: data.context,
        commitMessage: data.commitMessage ?? '',
        trigger: data.trigger,
        triggeredBy: data.triggeredBy,
        viaApp: data.viaApp,
        contributors: data.contributors
      })
    }
    // Remove only after replacement is queued so a crash prefers duplicate over loss.
    await job.remove()
  }

  return result
}
