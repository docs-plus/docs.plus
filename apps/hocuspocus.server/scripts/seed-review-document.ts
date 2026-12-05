/**
 * Idempotent local review document seeder (`make seed-local`).
 * Runs all 7 local-only safety gates before dynamically importing any infra client.
 */

import {
  assertLocalOnlyEnvironment,
  parseCliArgs,
  printHelp,
  probeTcpPort
} from './seed-review/safety-guards'
import type { SeedSummary } from './seed-review/types'

const formatDuration = (ms: number): string =>
  ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`

const printHumanSummary = (summary: SeedSummary, humanCandidatesNote?: string): void => {
  console.log('')
  if (summary.action === 'dry-run') {
    console.log('✅ Dry-run passed all 7 local-only safety gates.')
    console.log(`   Target URL:    ${summary.url}`)
    console.log(`   Companion URL: ${summary.companionUrl}`)
    console.log(`   Elapsed:       ${formatDuration(summary.elapsedMs)}`)
    return
  }

  if (summary.action === 'cleaned') {
    if (summary.teardown.hadPrevious) {
      const purged = [
        summary.teardown.purgedDocumentId
          ? `${summary.slug} (${summary.teardown.purgedDocumentId})`
          : null,
        summary.teardown.purgedCompanionDocumentId
          ? `${summary.companionSlug} (${summary.teardown.purgedCompanionDocumentId})`
          : null
      ]
        .filter(Boolean)
        .join(', ')
      console.log(`🧹 Purged ${purged} in ${formatDuration(summary.elapsedMs)}.`)
    } else {
      console.log(
        `ℹ️  Nothing to clean — no documents found for "${summary.slug}" or "${summary.companionSlug}" (${formatDuration(summary.elapsedMs)}).`
      )
    }
    return
  }

  const { document: doc, chat, reviewer, magicLinks: links } = summary

  console.log(`✅ Local review document ready in ${formatDuration(summary.elapsedMs)}`)
  if (summary.teardown.hadPrevious && summary.teardown.purgedDocumentId) {
    console.log(`   Replaced:      ${summary.teardown.purgedDocumentId} -> ${doc.documentId}`)
  } else {
    console.log(`   Created:       ${doc.documentId}`)
  }
  console.log(`   Pad URL:       ${summary.url}`)
  console.log(`   Companion URL: ${summary.companionUrl} (${doc.companionDocumentId})`)
  console.log(`   Title:         ${doc.title}`)
  console.log(`   Reviewer:      ${reviewer.email} (@${reviewer.username}, ${reviewer.source})`)
  if (humanCandidatesNote) {
    console.log(`   Tip:           ${humanCandidatesNote}`)
  }
  console.log('')
  console.log('📊 Seeded coverage:')
  console.log(
    `   Document:  ${doc.headingCount} nested headings (H1–H6 + 2nd H1), ${doc.versionCount} versions (v1–v8: checkpoint, restore pair, mcp, session pair), ${doc.changedSectionsSinceLastLeft} sections changed since Last left, ${doc.docMediaCount} own-house media assets`
  )
  console.log(
    `   Chat:      ${chat.channelCount} channels (Workspace + 14 headings; 2 empty controls), ${chat.messageCount} messages (${chat.paginatedChannelMessageCount} in 3-day paginated Sync thread), ${chat.mediaUploadsCount} uploaded media files`
  )
  console.log(
    `   Unread:    ${chat.unreadMessagesTotal} unread messages across ${chat.unreadChannelsCount} channels, ${chat.pinnedCount} pinned (multi-pin slider), ${chat.bookmarkCount} bookmarks (In Progress media / Read / Archive)`
  )
  const notifParts = Object.entries(chat.notificationsByType)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join(', ')
  console.log(
    `   Bell:      ${chat.notificationCount} unread in This doc (${notifParts || 'none'}) + ${chat.companionNotificationCount} in companion pad (All docs)`
  )
  console.log('')
  console.log('🔑 One-click local sign-in (hash fragment magic links):')
  console.log(`   Reviewer (@${reviewer.username}):`)
  console.log(`   ${links.reviewer}`)
  console.log('')
  console.log('   Second tab / teammate (@maya):')
  console.log(`   ${links.maya}`)
  console.log('')
  console.log(
    '💡 Re-run `make seed-local` anytime to wipe and recreate cleanly, or `make seed-local CLEAN=1` to remove.'
  )
}

const emitSummary = (summary: SeedSummary, json: boolean, humanCandidatesNote?: string): void => {
  if (json) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    printHumanSummary(summary, humanCandidatesNote)
  }
}

async function main(): Promise<void> {
  const startedAt = Date.now()
  const options = parseCliArgs(process.argv.slice(2))

  if (options.help) {
    printHelp()
    return
  }

  const targets = assertLocalOnlyEnvironment(options)
  const targetUrl = `${targets.webUrl}/${targets.slug}`
  const companionUrl = `${targets.webUrl}/${targets.companionSlug}`

  if (options.dryRun) {
    emitSummary(
      {
        action: 'dry-run',
        slug: targets.slug,
        companionSlug: targets.companionSlug,
        url: targetUrl,
        companionUrl,
        elapsedMs: Date.now() - startedAt,
        teardown: {
          hadPrevious: false,
          purgedDocumentId: null,
          purgedCompanionDocumentId: null,
          redisCleared: false
        }
      },
      options.json
    )
    return
  }

  const [dbUp, supabaseUp, redisUp] = await Promise.all([
    probeTcpPort(targets.dbHost, targets.dbPort, 800),
    probeTcpPort(targets.supabaseHost, targets.supabasePort, 800),
    targets.redisHost && targets.redisPort
      ? probeTcpPort(targets.redisHost, targets.redisPort, 300)
      : Promise.resolve(false)
  ])

  if (!dbUp) {
    throw new Error(
      `Local PostgreSQL is not reachable at ${targets.dbHost}:${targets.dbPort}. Start infra with \`make infra-up\` or \`make dev-local\`.`
    )
  }
  if (!supabaseUp) {
    throw new Error(
      `Local Supabase is not reachable at http://${targets.supabaseHost}:${targets.supabasePort}. Start it with \`bun run --filter @docs.plus/supabase_back start\`.`
    )
  }

  // Keep standalone CLI output crisp (and --json stdout strictly valid JSON) with zero process.env mutation.
  const { setLogLevel } = await import('../src/lib/logger')
  setLogLevel(options.json ? 'silent' : 'error')

  const [
    { prisma, shutdownDatabase },
    { getServiceRoleClient },
    { getRedisClient, disconnectRedis },
    { teardownSeedTargets, applySeedFixture }
  ] = await Promise.all([
    import('../src/lib/prisma'),
    import('../src/lib/supabase'),
    import('../src/lib/redis'),
    import('./seed-review/applier')
  ])

  const supabase = getServiceRoleClient()
  if (!supabase) {
    throw new Error('Supabase service-role client could not be initialized.')
  }

  const deps = {
    prisma,
    supabase,
    redis: redisUp ? getRedisClient() : null
  }

  try {
    const teardown = await teardownSeedTargets(deps, targets)

    if (options.clean) {
      emitSummary(
        {
          action: 'cleaned',
          slug: targets.slug,
          companionSlug: targets.companionSlug,
          url: targetUrl,
          companionUrl,
          elapsedMs: Date.now() - startedAt,
          teardown
        },
        options.json
      )
      return
    }

    let humanCandidatesNote: string | undefined
    const summary = await applySeedFixture(deps, options, targets, teardown, {
      startedAt,
      onHumanCandidatesNote: (note) => {
        humanCandidatesNote = note
      }
    })
    emitSummary(summary, options.json, humanCandidatesNote)
  } finally {
    await Promise.allSettled([shutdownDatabase(), disconnectRedis()])
  }
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err)
  console.error(`\n❌ seed-local failed: ${message}\n`)
  process.exit(1)
})
