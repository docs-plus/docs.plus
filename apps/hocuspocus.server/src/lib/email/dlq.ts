/**
 * Email dead-letter queue disposition, listing (masked for admin UI), replay, discard, and drain.
 */

import type { Job, Queue } from 'bullmq'

import type {
  EmailDLQData,
  EmailDlqDisposition,
  EmailDlqDrainResult,
  EmailJobData
} from '../../types/email.types'
import { maskEmail } from '../maskEmail'
import { emailJobRecipients } from './delivery'
import type { EmailErrorKind } from './providers/types'
import { getEmailDeadLetterQueue, getEmailQueue, queueEmail } from './queue'

export type { EmailDlqDisposition }

export const EMAIL_DLQ_PARKED_STATES = ['waiting', 'delayed', 'prioritized'] as const

// One hydrated slice per pass, like the store drain.
const EMAIL_DLQ_DRAIN_BATCH = 50

// Resend keeps a key for 24 h from its first use, and `failedAt` is the last
// attempt. The retry ladder takes about 15 min, so 30 min is the safe margin.
const EMAIL_REPLAY_WINDOW_MS = 24 * 60 * 60 * 1000 - 30 * 60 * 1000

export interface EmailDlqFacts {
  /** Absent on an entry written before failures were typed. */
  failureKind?: EmailErrorKind
  failedAt?: string
}

export interface EmailDlqSummaryItem {
  id: string
  name: string
  timestamp: number
  failedAt: string | null
  type: string
  failureKind: EmailErrorKind | null
  failureCode: string | null
  to: string[]
  failedReason: string | null
  replayWindowExpired: boolean
}

export type EmailDlqListResult =
  | { available: false; jobs: []; count: 0 }
  | { available: true; jobs: EmailDlqSummaryItem[]; count: number }

export function judgeEmailDlqEntry(facts: EmailDlqFacts, now: number): EmailDlqDisposition {
  switch (facts.failureKind) {
    case 'operator':
      return 'replay'
    case 'permanent':
      return 'discard'
    case 'transient': {
      // Past the key's life, Resend may have accepted the timed-out send, and a
      // replay would mail twice. An unreadable time cannot prove it is fresh.
      const failed = facts.failedAt ? Date.parse(facts.failedAt) : Number.NaN
      return now - failed < EMAIL_REPLAY_WINDOW_MS ? 'replay' : 'unresolved'
    }
    default:
      return 'unresolved'
  }
}

/** True only for transient entries whose 23.5 h provider idempotency window has elapsed. */
export function isEmailReplayWindowExpired(facts: EmailDlqFacts, now: number): boolean {
  return facts.failureKind === 'transient' && judgeEmailDlqEntry(facts, now) === 'unresolved'
}

const sumCounts = (counts: Record<string, number>): number =>
  Object.values(counts).reduce((sum, n) => sum + (Number.isFinite(n) ? n : 0), 0)

function toEmailJobData(data: EmailDLQData): EmailJobData {
  switch (data.type) {
    case 'notification':
      return { type: 'notification', payload: data.payload, created_at: data.created_at }
    case 'digest':
      return { type: 'digest', payload: data.payload, created_at: data.created_at }
    case 'generic':
      return { type: 'generic', payload: data.payload, created_at: data.created_at }
    case 'document-invite':
      return { type: 'document-invite', payload: data.payload, created_at: data.created_at }
  }
}

/** Job payloads hold raw recipients and message bodies, so only masked metadata leaves the server. */
export function summarizeEmailDlqJob(
  job: Pick<Job<EmailDLQData>, 'id' | 'name' | 'timestamp' | 'data' | 'failedReason'>,
  now = Date.now()
): EmailDlqSummaryItem {
  const data = job.data as Partial<EmailDLQData> | undefined
  const rawRecipients = data?.type && data.payload ? emailJobRecipients(data as EmailJobData) : []
  const maskedTo = rawRecipients
    .filter((addr): addr is string => typeof addr === 'string' && addr.length > 0)
    .map(maskEmail)

  return {
    id: job.id ?? '',
    name: job.name,
    timestamp: job.timestamp,
    failedAt: data?.failedAt ?? null,
    type: data?.type ?? 'unknown',
    failureKind: data?.failureKind ?? null,
    failureCode: data?.failureCode ?? null,
    to: maskedTo,
    failedReason: data?.failureReason ?? (job.failedReason || null),
    replayWindowExpired: isEmailReplayWindowExpired(
      { failureKind: data?.failureKind, failedAt: data?.failedAt },
      now
    )
  }
}

/**
 * Removes any failed original in the main email queue (BullMQ ignores duplicate ids),
 * re-enqueues with `originalJobId` (never `job.retry()`, which keeps `attemptsMade`),
 * and removes the DLQ job only after the replay is queued.
 */
async function replayDlqJob(
  queue: Queue<EmailJobData>,
  dlqJob: Job<EmailDLQData>
): Promise<string | undefined> {
  const { originalJobId } = dlqJob.data
  const original = originalJobId ? await queue.getJob(originalJobId) : undefined
  if (original && (await original.isFailed())) {
    await original.remove()
  }

  const queued = await queueEmail(toEmailJobData(dlqJob.data), originalJobId)
  // Removed only after replay is queued: a lost entry costs the mail.
  await dlqJob.remove()

  return 'jobId' in queued ? queued.jobId : originalJobId
}

/** Entries the drain would see. Null when there is no Redis. */
export async function getEmailDlqDepth(): Promise<number | null> {
  const dlq = getEmailDeadLetterQueue()
  if (!dlq) return null
  const counts = await dlq.getJobCounts(...EMAIL_DLQ_PARKED_STATES)
  return sumCounts(counts)
}

/** Lists up to `limit` parked email DLQ entries with masked recipients + total parked depth. */
export async function listEmailDlqEntries(limit: number): Promise<EmailDlqListResult> {
  const dlq = getEmailDeadLetterQueue()
  if (!dlq) return { available: false, jobs: [], count: 0 }

  const endIdx = Math.max(limit - 1, 0)
  const [jobs, counts] = await Promise.all([
    dlq.getJobs([...EMAIL_DLQ_PARKED_STATES], 0, endIdx),
    dlq.getJobCounts(...EMAIL_DLQ_PARKED_STATES)
  ])
  const now = Date.now()

  return {
    available: true,
    jobs: jobs.slice(0, limit).map((job) => summarizeEmailDlqJob(job, now)),
    count: sumCounts(counts)
  }
}

/** Replays a single Email DLQ entry by job id. */
export async function replayEmailDlqEntry(
  jobId: string
): Promise<{ status: 'replayed' | 'not-found' | 'unavailable'; jobId?: string }> {
  const queue = getEmailQueue()
  const dlq = getEmailDeadLetterQueue()
  if (!queue || !dlq) return { status: 'unavailable' }

  const dlqJob = await dlq.getJob(jobId)
  if (!dlqJob) return { status: 'not-found' }

  const replayedJobId = await replayDlqJob(queue, dlqJob)
  return { status: 'replayed', jobId: replayedJobId }
}

/** Discards (removes) a single Email DLQ entry by job id. */
export async function discardEmailDlqEntry(
  jobId: string
): Promise<{ status: 'discarded' | 'not-found' | 'unavailable' }> {
  const dlq = getEmailDeadLetterQueue()
  if (!dlq) return { status: 'unavailable' }

  const dlqJob = await dlq.getJob(jobId)
  if (!dlqJob) return { status: 'not-found' }

  await dlqJob.remove()
  return { status: 'discarded' }
}

/**
 * Paginates across all parked DLQ states in 50-job slices, advancing past `unresolved`
 * rows so they never stall iteration past the first 50 items.
 * Replays through `queueEmail` with the original job id so the replay gets the full
 * retry ladder and the same provider key (never `job.retry()`).
 */
export async function drainEmailDeadLetterQueue({
  apply,
  limit
}: {
  apply: boolean
  limit?: number
}): Promise<EmailDlqDrainResult> {
  const queue = getEmailQueue()
  const dlq = getEmailDeadLetterQueue()
  if (!queue || !dlq) throw new Error('Redis not configured')

  const depth = (await getEmailDlqDepth()) ?? 0
  const result: EmailDlqDrainResult = { entries: [], depth }
  const seen = new Set<string>()
  const maxEntries = limit !== undefined && limit > 0 ? limit : Number.POSITIVE_INFINITY

  for (const state of EMAIL_DLQ_PARKED_STATES) {
    let offset = 0
    while (result.entries.length < maxEntries) {
      const batch = await dlq.getJobs([state], offset, offset + EMAIL_DLQ_DRAIN_BATCH - 1)
      if (batch.length === 0) break

      let retainedInBatch = 0
      for (const job of batch) {
        if (result.entries.length >= maxEntries) break
        const id = job.id ?? '(no id)'
        if (seen.has(id)) {
          retainedInBatch++
          continue
        }
        seen.add(id)

        const { failureKind, failedAt } = job.data
        const disposition = judgeEmailDlqEntry({ failureKind, failedAt }, Date.now())
        result.entries.push({ id, failureKind, disposition })

        if (!apply || disposition === 'unresolved') {
          retainedInBatch++
          continue
        }

        if (disposition === 'replay') {
          await replayDlqJob(queue, job)
        } else {
          await job.remove()
        }
      }

      if (batch.length < EMAIL_DLQ_DRAIN_BATCH) break
      offset += retainedInBatch
    }
  }

  return result
}
