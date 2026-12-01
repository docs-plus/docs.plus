import { DiscordApiError } from '../discord/client.ts'
import { renderCard } from '../discord/renderer.ts'
import {
  buildDailyTriageDigest,
  buildPeriodReportCard,
  computeReportWindow
} from '../projection/digest.ts'
import { appendCompareDiffButton, buildCompareUrl } from '../projection/release.ts'
import type { SqliteStore } from '../store/sqliteStore.ts'
import type {
  CardModel,
  ChannelKey,
  DigestKind,
  DiscordTransport,
  EntityState,
  GitHubApiClient,
  GitHubIssue,
  IssueBatchItem,
  PushBatchItem,
  QueueJobRecord,
  RelayConfig,
  ReleaseCompareTarget,
  StarBatchItem
} from '../types.ts'
import { EventBatcher } from './batcher.ts'

const CHANNELS: ChannelKey[] = ['github', 'triage', 'releases']
const MAX_JOB_ATTEMPTS = 5

export class ChannelQueue {
  private readonly config: RelayConfig
  private readonly store: SqliteStore
  private readonly discord: DiscordTransport
  private readonly github: GitHubApiClient
  private readonly batcher: EventBatcher
  private readonly inFlight = new Set<ChannelKey>()
  private readonly inFlightDigests = new Set<string>()
  private timer: ReturnType<typeof setInterval> | null = null
  private stopped = false

  constructor(
    config: RelayConfig,
    store: SqliteStore,
    discord: DiscordTransport,
    github: GitHubApiClient
  ) {
    this.config = config
    this.store = store
    this.discord = discord
    this.github = github
    this.batcher = new EventBatcher(config, store, github)
  }

  start(pollIntervalMs = 500): void {
    if (this.timer) return
    this.stopped = false
    this.timer = setInterval(() => {
      void this.tick()
    }, pollIntervalMs)
  }

  async stop(): Promise<void> {
    this.stopped = true
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    await this.batcher.waitForIdle()
    while (this.inFlight.size > 0 || this.inFlightDigests.size > 0) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    await this.batcher.waitForIdle()
  }

  addPushItem(item: PushBatchItem, nowMs = Date.now()): void {
    this.batcher.addPushItem(item, nowMs)
  }

  addIssueOpenItem(item: IssueBatchItem, nowMs = Date.now()): void {
    this.batcher.addIssueOpenItem(item, nowMs)
  }

  addIssueCloseItem(item: IssueBatchItem, nowMs = Date.now()): void {
    this.batcher.addIssueCloseItem(item, nowMs)
  }

  mergePendingIssueOpen(issue: GitHubIssue): boolean {
    return this.batcher.mergePendingIssueOpen(issue)
  }

  addStarItem(item: StarBatchItem, nowMs = Date.now()): void {
    this.batcher.addStarItem(item, nowMs)
  }

  async flushExpiredBatches(nowMs = Date.now()): Promise<void> {
    await this.batcher.flushExpiredBatches(nowMs)
  }

  async tick(nowMs = Date.now()): Promise<void> {
    if (this.stopped) return
    await this.batcher.flushExpiredBatches(nowMs)
    if (this.stopped) return
    await Promise.all(CHANNELS.map((ch) => this.drainChannel(ch, nowMs)))
  }

  async drainAll(nowMs = Date.now()): Promise<void> {
    await this.batcher.flushExpiredBatches(nowMs)
    await Promise.all(CHANNELS.map((ch) => this.drainChannel(ch, nowMs)))
  }

  private async drainChannel(channelKey: ChannelKey, nowMs: number): Promise<void> {
    if (this.inFlight.has(channelKey)) return
    this.inFlight.add(channelKey)
    try {
      while (!this.stopped) {
        const job = this.store.peekNextJob(channelKey)
        if (!job || job.availableAt > nowMs) break
        await this.executeJob(job, nowMs)
      }
    } finally {
      this.inFlight.delete(channelKey)
    }
  }

  private async executeJob(job: QueueJobRecord, nowMs: number): Promise<void> {
    const channelId = this.config.channels[job.channelKey]
    const payload = job.payload

    try {
      if (payload.op === 'post') {
        await this.discord.sendMessage(channelId, renderCard(payload.card))
      } else if (payload.op === 'upsert_entity') {
        const existing = this.store.getEntity(payload.entityKey)
        const card = await this.enrichReleaseCard(payload.card, payload.releaseCompare)
        const discordPayload = renderCard(card)

        let messageId: string
        if (
          !payload.forceNew &&
          existing &&
          existing.anchorMessageId &&
          existing.channelId === channelId
        ) {
          const edited = await this.discord.editMessage(
            channelId,
            existing.anchorMessageId,
            discordPayload
          )
          if ('notFound' in edited) {
            const created = await this.discord.sendMessage(channelId, discordPayload)
            messageId = created.id
          } else {
            messageId = edited.id
          }
        } else {
          const created = await this.discord.sendMessage(channelId, discordPayload)
          messageId = created.id
        }

        const updated = this.store.updateEntityAnchor(
          payload.entityKey,
          job.channelKey,
          channelId,
          messageId,
          Date.now()
        )
        // Preserve live-DB upgrade compatibility for pre-existing queued jobs carrying inline state.
        if (!updated) {
          const legacyState = (payload as { state?: EntityState }).state
          if (legacyState) {
            this.store.upsertEntity({
              entityKey: payload.entityKey,
              entityType: payload.entityType,
              channelKey: job.channelKey,
              channelId,
              anchorMessageId: messageId,
              state: legacyState,
              updatedAt: Date.now()
            })
          }
        }
      } else if (payload.op === 'reply_to_entity') {
        const existing = this.store.getEntity(payload.entityKey)
        const cardWithRef =
          existing && existing.anchorMessageId
            ? { ...payload.card, replyToMessageId: existing.anchorMessageId }
            : payload.card
        await this.discord.sendMessage(channelId, renderCard(cardWithRef))
      }

      this.store.completeJob(job.id)
    } catch (err) {
      if (err instanceof DiscordApiError && !err.retryable) {
        console.error(
          `[queue:${job.channelKey}] Dropping non-retryable job ${job.id} (${job.kind}) after HTTP ${err.status}:`,
          err.message
        )
        this.dropJob(job)
        return
      }

      const nextAttempts = job.attempts + 1
      if (nextAttempts >= MAX_JOB_ATTEMPTS) {
        console.error(
          `[queue:${job.channelKey}] Dropping job ${job.id} (${job.kind}) after ${nextAttempts} attempts:`,
          err
        )
        this.dropJob(job)
        return
      }
      const backoffMs = Math.min(60_000, 1000 * Math.pow(2, nextAttempts))
      console.warn(
        `[queue:${job.channelKey}] Job ${job.id} (${job.kind}) failed (attempt ${nextAttempts}); retrying in ${backoffMs}ms`
      )
      this.store.rescheduleJob(job.id, Math.max(Date.now(), nowMs) + backoffMs, nextAttempts)
    }
  }

  private dropJob(job: QueueJobRecord): void {
    // Release the stored delivery ID so manual GitHub redelivery works after fixing the cause.
    this.store.runTransaction(() => {
      if (job.payload.deliveryId) {
        this.store.deleteDelivery(job.payload.deliveryId)
      }
      this.store.completeJob(job.id)
    })
  }

  private async enrichReleaseCard(
    card: CardModel,
    releaseCompare?: ReleaseCompareTarget
  ): Promise<CardModel> {
    if (!releaseCompare) return card

    let previousTag: string | null = null
    try {
      previousTag = await this.github.fetchPreviousReleaseTag(
        releaseCompare.repo,
        releaseCompare.tagName,
        releaseCompare.prerelease,
        releaseCompare.publishedAt
      )
    } catch (err) {
      console.warn(
        `[queue:releases] Failed to resolve previous release tag for ${releaseCompare.tagName}:`,
        err
      )
      return card
    }
    if (!previousTag) return card

    return appendCompareDiffButton(
      card,
      buildCompareUrl(releaseCompare.repo, previousTag, releaseCompare.tagName)
    )
  }

  async runDigest(kind: DigestKind, opts?: { force?: boolean; now?: Date }): Promise<boolean> {
    const now = opts?.now ?? new Date()
    let runKey: string
    let channelKey: ChannelKey
    let fetchCard: () => Promise<CardModel | null>

    if (kind === 'daily') {
      runKey = `daily:${now.toISOString().slice(0, 10)}`
      channelKey = 'triage'
      fetchCard = async () =>
        buildDailyTriageDigest(
          await this.github.fetchDigestSnapshot(this.config.githubRepository),
          this.config
        )
    } else {
      const window = computeReportWindow(kind, now)
      runKey = window.runKey
      channelKey = 'github'
      fetchCard = async () =>
        buildPeriodReportCard(
          await this.github.fetchPeriodReport(
            this.config.githubRepository,
            kind,
            window.sinceMs,
            window.untilMs,
            window.periodLabel
          ),
          this.config
        )
    }

    if (this.inFlightDigests.has(runKey)) return false
    if (!opts?.force && this.store.hasRunKey(runKey)) return false

    this.inFlightDigests.add(runKey)
    try {
      const card = await fetchCard()
      if (!card) {
        this.store.markRunKey(runKey, now.getTime())
        return false
      }

      this.store.runTransaction(() => {
        this.store.enqueueJob(channelKey, `digest.${kind}`, { op: 'post', card })
        this.store.markRunKey(runKey, now.getTime())
      })
      await this.drainChannel(channelKey, Date.now())
      return true
    } finally {
      this.inFlightDigests.delete(runKey)
    }
  }
}
