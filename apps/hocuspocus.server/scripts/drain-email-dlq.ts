/**
 * Replays email dead-letter entries through the normal queue. Dry run by default; `--apply` acts.
 * Paginates across all parked states so `unresolved` rows never stall iteration past 50 items.
 * Optional `--limit=<n>` bounds the number of entries scanned in one pass.
 * Run:  bun --env-file=../../.env.local scripts/drain-email-dlq.ts [--apply] [--limit=100]
 * Prod: docker compose -p docsplus -f docker-compose.prod.yml --env-file .env.production \
 *         exec -w /app/apps/hocuspocus.server hocuspocus-worker bun scripts/drain-email-dlq.ts
 */
import { drainEmailDeadLetterQueue } from '../src/lib/email/dlq'
import { closeEmailQueue } from '../src/lib/email/queue'
import { disconnectRedis } from '../src/lib/redis'

const APPLY = process.argv.includes('--apply')
const limitArg = process.argv.find((arg) => arg.startsWith('--limit='))
const rawLimit = limitArg?.slice('--limit='.length)
if (rawLimit !== undefined && (!/^\d+$/.test(rawLimit) || Number(rawLimit) <= 0)) {
  console.error(`Invalid --limit value: ${rawLimit} (expected a positive integer)`)
  process.exit(1)
}
const LIMIT = rawLimit !== undefined ? Number(rawLimit) : undefined

const result = await drainEmailDeadLetterQueue({ apply: APPLY, limit: LIMIT })

let replayed = 0
let discarded = 0
let unresolved = 0

console.log(`email-notifications-dlq depth: ${result.depth}`)
for (const e of result.entries) {
  if (e.disposition === 'replay') replayed++
  else if (e.disposition === 'discard') discarded++
  else unresolved++
  console.log(`  ${e.id.padEnd(40)} ${(e.failureKind ?? '—').padEnd(10)} ${e.disposition}`)
}

console.log(
  `\nScanned ${result.entries.length} of ${result.depth}: ${replayed} replay, ${discarded} discard, ${unresolved} unresolved.`
)
const rest = result.depth - result.entries.length
if (rest > 0) {
  console.log(`  ${rest} more parked — re-run to continue.`)
}
console.log(
  APPLY
    ? '\nReplays are queued and discards removed. Unresolved entries stay for an operator.'
    : '\nDry run — nothing queued, nothing removed. Re-run with --apply.'
)

await closeEmailQueue()
await disconnectRedis()
process.exit(0)
