import { loadConfig } from './config.ts'
import { DiscordHttpClient } from './discord/client.ts'
import {
  buildChannelHealthSnapshot,
  checkDiscordChannelPermissions,
  formatPermissionCheckLine
} from './discord/permissions.ts'
import { GitHubHttpClient } from './github/client.ts'
import { isBiweeklyReportDue, isMonthlyReportDue } from './projection/digest.ts'
import { ChannelQueue } from './queue/channelQueue.ts'
import { createRelayHandler, MAX_BODY_BYTES } from './server.ts'
import { SqliteStore } from './store/sqliteStore.ts'
import type { ChannelHealthSnapshot } from './types.ts'

const PERMISSION_RECHECK_HEALTHY_MS = 10 * 60_000
// Re-log failures well inside Loki's 10m alert window so Grafana does not flap Resolved/Firing.
const PERMISSION_RECHECK_FAILED_MS = 4 * 60_000

async function main(): Promise<void> {
  const config = loadConfig()
  const store = new SqliteStore(config.sqlitePath)
  const discord = new DiscordHttpClient(config.discordBotToken)
  const github = new GitHubHttpClient(config.githubToken)
  const queue = new ChannelQueue(config, store, discord, github)

  let channelHealth: ChannelHealthSnapshot = {
    checkedAt: null,
    ok: false,
    hasDenied: false,
    hasTransientError: false,
    results: []
  }
  let checkingPermissions = false
  let lastPermissionCheckMs = 0

  const refreshChannelPermissions = async (logOk: boolean): Promise<void> => {
    if (checkingPermissions) return
    checkingPermissions = true
    lastPermissionCheckMs = Date.now()
    const wasDenied = channelHealth.hasDenied
    try {
      const results = await checkDiscordChannelPermissions(config.discordBotToken, config.channels)
      channelHealth = buildChannelHealthSnapshot(results)

      const denied = results.filter((r) => r.status === 'denied')
      const transient = results.filter((r) => r.status === 'error')
      for (const fail of denied) {
        console.error(
          `[github-relay] Channel permission check failed: ${formatPermissionCheckLine(fail)}`
        )
      }
      for (const err of transient) {
        console.warn(
          `[github-relay] Channel permission check transient error: ${formatPermissionCheckLine(err)}`
        )
      }
      if ((logOk || wasDenied) && channelHealth.ok) {
        console.log(
          `[github-relay] Channel permissions verified (${results.map(formatPermissionCheckLine).join('; ')})`
        )
      }
    } catch (err) {
      console.warn('[github-relay] Channel permission check transient error:', err)
    } finally {
      checkingPermissions = false
    }
  }

  queue.start(500)

  const handler = createRelayHandler({
    config,
    store,
    queue,
    getChannelHealth: () => channelHealth
  })
  const server = Bun.serve({
    port: config.port,
    hostname: '0.0.0.0',
    maxRequestBodySize: MAX_BODY_BYTES,
    fetch: handler
  })

  console.log(`[github-relay] Listening on 0.0.0.0:${server.port} for ${config.githubRepository}`)
  void refreshChannelPermissions(true)

  const cronTimer = setInterval(() => {
    const now = new Date()
    const utcDay = now.getUTCDay()
    const utcHour = now.getUTCHours()

    const recheckIntervalMs = channelHealth.ok
      ? PERMISSION_RECHECK_HEALTHY_MS
      : PERMISSION_RECHECK_FAILED_MS
    if (Date.now() - lastPermissionCheckMs >= recheckIntervalMs) {
      void refreshChannelPermissions(false)
    }

    if (config.digestEnabled) {
      if (utcDay >= 1 && utcDay <= 5 && utcHour === config.dailyDigestHourUtc) {
        void queue.runDigest('daily').catch((err) => {
          console.error('[github-relay] Daily digest failed:', err)
        })
      }
      if (isBiweeklyReportDue(now, config)) {
        void queue.runDigest('biweekly').catch((err) => {
          console.error('[github-relay] 2-week report failed:', err)
        })
      }
      if (isMonthlyReportDue(now, config)) {
        void queue.runDigest('monthly').catch((err) => {
          console.error('[github-relay] Monthly report failed:', err)
        })
      }
    }

    if (utcHour === 3) {
      const pruneKey = `prune:${now.toISOString().slice(0, 10)}`
      if (!store.hasRunKey(pruneKey)) {
        store.pruneOldRecords(now.getTime())
        store.markRunKey(pruneKey, now.getTime())
      }
    }
  }, 60_000)

  let shuttingDown = false
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return
    shuttingDown = true
    console.log(`[github-relay] Received ${signal}; draining queue`)
    clearInterval(cronTimer)
    server.stop(false)
    await queue.stop()
    store.close()
    process.exit(0)
  }

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM')
  })
  process.on('SIGINT', () => {
    void shutdown('SIGINT')
  })
}

main().catch((err) => {
  console.error('[github-relay] Fatal startup error:', err)
  process.exit(1)
})
