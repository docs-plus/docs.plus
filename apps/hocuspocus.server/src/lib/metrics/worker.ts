import { Counter, Gauge, Histogram } from 'prom-client'

import { BOUNCE_TYPES } from '../../types/email.types'
import {
  CHANGE_SUMMARY_QUEUE_NAME,
  DOCUMENT_STORE_OUTCOMES,
  documentStoreOutcomeTotal,
  EMAIL_QUEUE_NAME,
  emailBouncesTotal,
  register,
  TRASH_PURGE_QUEUE_NAME
} from './registry'

// Retention sweep arms. `skipped` is the healthy steady state at two replicas,
// so it cannot be read alone: a stuck lease key also produces only `skipped`.
// Alert on the absence of `ran` across the fleet, never on `skipped` rising.
export const retentionLeaseTotal = new Counter({
  name: 'retention_lease_total',
  help: 'Retention sweep attempts by lease outcome',
  labelNames: ['outcome'] as const,
  registers: [register]
})

export const RETENTION_PASSES = [
  'expired-logs',
  'autosave-versions',
  'soft-deleted-docs',
  'settled-sharing'
] as const
export type RetentionPass = (typeof RETENTION_PASSES)[number]

export const retentionPassErrorsTotal = new Counter({
  name: 'retention_pass_errors_total',
  help: 'Retention sweep pass failures by pass name',
  labelNames: ['pass'] as const,
  registers: [register]
})

export const grantExpiryReaperLeaseTotal = new Counter({
  name: 'grant_expiry_reaper_lease_total',
  help: 'Expiring grant reaper sweep attempts by lease outcome',
  labelNames: ['outcome'] as const,
  registers: [register]
})

export const expiredGrantsReapedTotal = new Counter({
  name: 'expired_grants_reaped_total',
  help: 'Expired document grants revoked by the reaper, by document visibility',
  labelNames: ['visibility'] as const,
  registers: [register]
})

// `skipped` changed no row: the data was the same, or a newer head won. `nulled` is a fail-closed
// write after an extract error; `failed` means even that write failed.
const CARD_DATA_WRITE_OUTCOMES = ['ok', 'skipped', 'nulled', 'failed'] as const
export type CardDataWriteOutcome = (typeof CARD_DATA_WRITE_OUTCOMES)[number]

export const socialCardDataWritesTotal = new Counter({
  name: 'social_card_data_writes_total',
  help: 'Worker writes of the stored card data (first blocks and outline), by outcome',
  labelNames: ['outcome'] as const,
  registers: [register]
})

// `skipped`: retention removed the version, or its row is gone.
const CHANGE_SUMMARY_OUTCOMES = ['ok', 'skipped', 'failed'] as const
export type ChangeSummaryOutcome = (typeof CHANGE_SUMMARY_OUTCOMES)[number]

export const changeSummaryWritesTotal = new Counter({
  name: 'change_summary_writes_total',
  help: 'Version change summary jobs, by outcome',
  labelNames: ['outcome'] as const,
  registers: [register]
})

// A superset of the prom-client defaults, so quantiles below 10 s still compare across
// the change. The old ladder stopped at 10 s.
export const jobDuration = new Histogram({
  name: 'job_duration_seconds',
  help: 'Background job processing time in seconds',
  labelNames: ['queue', 'status'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 30, 60, 120],
  registers: [register]
})

// Wall time of each store-job phase, by the incoming state's size class. Not seeded: no
// alert reads it. Their sum should match job_duration_seconds within about 10 %.
export const storeJobPhaseSeconds = new Histogram({
  name: 'store_job_phase_seconds',
  help: 'Store job time in seconds, by phase and incoming state size class',
  labelNames: ['phase', 'size_class'] as const,
  buckets: [0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 30, 60],
  registers: [register]
})

// Queue wait of a store job's first start: processedOn minus the add time. Retries and
// stall reruns are left out: their backoff and lock time are not queue wait. Unlabelled,
// so it starts at 0.
export const storeJobWaitSeconds = new Histogram({
  name: 'store_job_wait_seconds',
  help: 'Time a store job waits in the queue before its first start, in seconds',
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 120],
  registers: [register]
})

export const jobsTotal = new Counter({
  name: 'jobs_total',
  help: 'Total background jobs processed',
  labelNames: ['queue', 'status'] as const,
  registers: [register]
})

// An FCM outage on 2026-08-09 switched devices off, and nobody saw it for two
// months. `failed-count` is counted when the sender writes the value the cleanup
// job switches off on, so it leads the real switch-off by up to 5 minutes.
export const pushSubscriptionsDeactivatedTotal = new Counter({
  name: 'push_subscriptions_deactivated_total',
  help: 'Push subscriptions switched off, by reason: gone (404/410 reply) or failed-count (reached 5 failures)',
  labelNames: ['reason'] as const,
  registers: [register]
})

// BullMQ stamps processedOn/finishedOn in ms; absent only on malformed jobs.
export function recordJobOutcome(
  queue: string,
  status: 'completed' | 'failed' | 'retried' | 'stalled',
  job?: { processedOn?: number; finishedOn?: number }
) {
  jobsTotal.inc({ queue, status })
  if (job?.processedOn && job?.finishedOn) {
    jobDuration.observe({ queue, status }, (job.finishedOn - job.processedOn) / 1000)
  }
}

export const queueJobs = new Gauge({
  name: 'queue_jobs',
  help: 'Jobs per queue by state (depth)',
  labelNames: ['queue', 'state'] as const,
  registers: [register]
})

export const pgmqMessagesTotal = new Counter({
  name: 'pgmq_messages_total',
  help: 'Total pgmq messages handled by the consumers',
  labelNames: ['queue', 'status'] as const,
  registers: [register]
})

// Seeded at consumer start and refreshed only by successful reads, so a wedged
// consumer shows as a stale series instead of an absent one.
export const pgmqLastSuccessfulPoll = new Gauge({
  name: 'pgmq_last_successful_poll_timestamp_seconds',
  help: 'Unix time of the last successful pgmq queue read',
  labelNames: ['queue'] as const,
  registers: [register]
})

export const pgmqQueueLength = new Gauge({
  name: 'pgmq_queue_length',
  help: 'Messages currently sitting in each pgmq queue',
  labelNames: ['queue'] as const,
  registers: [register]
})

export const pgmqOldestMessageAge = new Gauge({
  name: 'pgmq_oldest_message_age_seconds',
  help: 'Age of the oldest message in each pgmq queue',
  labelNames: ['queue'] as const,
  registers: [register]
})

export const cronJobLastSuccess = new Gauge({
  name: 'cron_job_last_success_timestamp_seconds',
  help: 'Unix time of the last successful pg_cron job run',
  labelNames: ['jobname'] as const,
  registers: [register]
})

export const mediaWorkspaceMaxUsagePercent = new Gauge({
  name: 'media_workspace_max_usage_percent',
  help: 'Highest media storage quota usage across all workspaces',
  registers: [register]
})

/**
 * Seeds `jobs_total` alert series for a single BullMQ worker queue at 0 so
 * Prometheus `increase()` captures the very first failure or retry after boot.
 */
export const seedWorkerQueueSeries = (
  queue: string,
  { seedCompleted = false }: { seedCompleted?: boolean } = {}
): void => {
  jobsTotal.inc({ queue, status: 'failed' }, 0)
  jobsTotal.inc({ queue, status: 'retried' }, 0)
  if (seedCompleted) {
    jobsTotal.inc({ queue, status: 'completed' }, 0)
  }
}

export const seedWorkerAlertSeries = (): void => {
  // #154: worker-replica-dequeue-stalled reads per-instance store-documents completions.
  seedWorkerQueueSeries('store-documents', { seedCompleted: true })
  // #866: the 7d spam complaint rate alert divides complaints by completed email jobs.
  seedWorkerQueueSeries(EMAIL_QUEUE_NAME, { seedCompleted: true })
  seedWorkerQueueSeries(CHANGE_SUMMARY_QUEUE_NAME)
  seedWorkerQueueSeries(TRASH_PURGE_QUEUE_NAME)
  // Worker records synchronous SMTP permanent bounces via `recordEmailBounce`.
  for (const type of BOUNCE_TYPES) {
    emailBouncesTotal.inc({ type }, 0)
  }
  // Push runs directly from pgmq (no BullMQ queue); seed pgmq failure series for alerts.
  pgmqMessagesTotal.inc({ queue: 'push', status: 'failed' }, 0)
  pgmqMessagesTotal.inc({ queue: 'email', status: 'failed' }, 0)
  for (const reason of ['gone', 'failed-count']) {
    pushSubscriptionsDeactivatedTotal.inc({ reason }, 0)
  }
  for (const outcome of DOCUMENT_STORE_OUTCOMES) {
    documentStoreOutcomeTotal.inc({ outcome }, 0)
  }
  for (const outcome of CARD_DATA_WRITE_OUTCOMES) {
    socialCardDataWritesTotal.inc({ outcome }, 0)
  }
  for (const outcome of CHANGE_SUMMARY_OUTCOMES) {
    changeSummaryWritesTotal.inc({ outcome }, 0)
  }
  // #243: worker-retention-lease-stalled watches the 2h fleet increase of `ran`.
  retentionLeaseTotal.inc({ outcome: 'ran' }, 0)
  for (const pass of RETENTION_PASSES) {
    retentionPassErrorsTotal.inc({ pass }, 0)
  }
  // #834: seed 5-minute expiring grant reaper counters so first sweep counts.
  grantExpiryReaperLeaseTotal.inc({ outcome: 'ran' }, 0)
  for (const visibility of ['invite', 'public'] as const) {
    expiredGrantsReapedTotal.inc({ visibility }, 0)
  }
}
