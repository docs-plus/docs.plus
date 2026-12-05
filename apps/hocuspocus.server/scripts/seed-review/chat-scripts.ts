/** Pure message-script tuples for the paginated Sync thread and single-message Phase A channels. */

import type { ChatAuthorKey, HeadingChannelKey } from './types'

export type ScriptTuple = readonly [author: ChatAuthorKey, offsetMinFromNow: number, text: string]

export type SimpleChannelMessageSpec = readonly [
  channelKey: HeadingChannelKey,
  author: ChatAuthorKey,
  hoursAgo: number,
  minsAgo: number,
  text: string
]

/** 32 plain Phase A messages spanning Day -2 and Day -1 for virtualized pagination. */
export const SYNC_PHASE_A_SCRIPT: readonly ScriptTuple[] = [
  [
    'devon',
    52 * 60,
    'Starting the v2.4.1 persistence pipeline audit on local and staging snapshots.'
  ],
  [
    'devon',
    52 * 60 - 1,
    'Baseline head size on the 12 MB synthetic benchmark sits right at 297 KB after clearPositionMigrations.'
  ],
  [
    'devon',
    52 * 60 - 2,
    'Checking whether BullMQ store retries double-write sectionPrints under reconnect spikes.'
  ],
  [
    'maya',
    51 * 60 + 50,
    'Good catch — verify lockDocumentStore advisory locking holds across concurrent worker replicas.'
  ],
  [
    'maya',
    51 * 60 + 49,
    'Also check that stripSnapshotMetadata leaves state vectors byte-identical.'
  ],
  [
    'samir',
    51 * 60 + 35,
    'Prometheus histogram for bullmq_store_duration_seconds looks flat at p50 = 42 ms on staging.'
  ],
  [
    'samir',
    51 * 60 + 34,
    'Zero OOM warnings across 3 consecutive load bursts at 512 MiB container cap.'
  ],
  [
    'devon',
    51 * 60 + 20,
    'Confirmed: advisory lock serializes writes per documentId cleanly and skips unchanged websocket saves.'
  ],
  [
    'priya',
    51 * 60 + 5,
    'On the webapp side, waitForLocalMirror (1 s cap) cut reopen socket traffic by 99%.'
  ],
  ['priya', 51 * 60 + 4, 'Sync chip now waits for unsyncedChanges === 0 before claiming Synced.'],
  [
    'clara',
    50 * 60 + 45,
    'Logged those benchmark numbers in the release note draft so support can share them.'
  ],
  [
    'reviewer',
    50 * 60 + 30,
    'Let us also double-check IndexedDB mirror behavior after a permanent purge tombstone.'
  ],
  [
    'devon',
    50 * 60 + 20,
    'Verified: DocumentPurgeTombstone rejects stale socket reconnects and bumps DocumentSlugEpoch.'
  ],
  [
    'devon',
    50 * 60 + 19,
    'Any tab that missed the Redis room-seal close frame gets rejected immediately in onAuthenticate.'
  ],
  [
    'maya',
    30 * 60,
    'Day 2 sync check: testing large decode serialization (>= 4 MiB) across export, duplicate, and diff.'
  ],
  [
    'maya',
    29 * 60 + 59,
    'Second concurrent export waits in FIFO queue up to 10 s and returns 503 Retry-After: 10 on timeout.'
  ],
  [
    'devon',
    29 * 60 + 40,
    'Tested duplicateDocument with local hypermultimedia uploads — every image rehosts cleanly under the copy prefix.'
  ],
  [
    'devon',
    29 * 60 + 39,
    'Confirmed deleteDocumentMedia removes only the purged documentId directory and never touches sibling pads.'
  ],
  [
    'priya',
    29 * 60 + 15,
    'Checked History Compare diffing on a 40-section pad — anchor lookup stayed under 15 ms.'
  ],
  [
    'priya',
    29 * 60 + 14,
    'The new sectionChangeCache (500 entries) eliminates redundant Yjs decodes on repeated TOC hovers.'
  ],
  [
    'samir',
    28 * 60 + 50,
    'Confirmed Redis room-owner registry routes MCP writes directly to the replica owning the open room.'
  ],
  [
    'samir',
    28 * 60 + 49,
    'No more SyncStep2 sleep barriers or stale rev rejections across 5 WS replicas.'
  ],
  [
    'clara',
    28 * 60 + 20,
    'Should we keep the 100 s LIVE_VISIT_COMMIT_DELAY_MS grace window documented in the playbook?'
  ],
  [
    'maya',
    28 * 60 + 10,
    'Yes — that explains why a reader never sees phantom change dots from their own closing flush.'
  ],
  [
    'reviewer',
    27 * 60 + 45,
    'Verified the v4/v5 restore pair preserves clean sectionPrints on every version row.'
  ],
  [
    'devon',
    27 * 60 + 30,
    'All 6 Y.Doc leak fixes via withYdoc() are live and RSS stays flat across 50 consecutive diffs.'
  ],
  [
    'devon',
    27 * 60 + 29,
    'Zero leaked listeners or detached awareness providers during graceful SIGTERM drain.'
  ],
  [
    'priya',
    27 * 60 + 10,
    'Confirmed desktop chatroom layout switching keeps composer drafts and uploads mounted without tearing down the provider.'
  ],
  [
    'samir',
    26 * 60 + 50,
    'Checked Grafana realtime-ws-loaded-bytes threshold at 50 MB — zero false alarms in 14-day backtest.'
  ],
  [
    'clara',
    26 * 60 + 35,
    'Awesome — pausing sync thread here until tomorrow morning canary checks.'
  ],
  ['maya', 26 * 60 + 25, 'Agreed. Everyone get some rest before the final pre-launch diff pass.'],
  [
    'devon',
    26 * 60 + 20,
    'Signing off for the evening — leaving the staging canary collector running overnight.'
  ]
]

/** 14 unread Phase B messages arriving after reviewer's Last left cursor. */
export const SYNC_PHASE_B_SCRIPT: readonly ScriptTuple[] = [
  ['devon', 9 * 60, 'Morning canary replay kicked off — streaming 50 concurrent editors over WS.'],
  [
    'devon',
    8 * 60 + 58,
    'Snapshot persistence queue depth peaked at 4 jobs and drained in under 200 ms.'
  ],
  [
    'samir',
    8 * 60 + 30,
    'Memory on rest-api stayed at 312 MiB during parallel DOCX + Markdown export tests.'
  ],
  [
    'samir',
    8 * 60 + 28,
    'Zero 503 refusals on normal-sized docs; 12 MB synthetic doc serialized cleanly.'
  ],
  [
    'maya',
    7 * 60 + 40,
    'Nice! Confirmed sectionPrints stayed under 3 KB JSONB on this full H1–H6 pad.'
  ],
  [
    'maya',
    7 * 60 + 38,
    'Heading-status scans returned in 11 ms p95 with zero fallback Yjs decodes.'
  ],
  [
    'priya',
    6 * 60 + 15,
    'Verified Full Chat Mode sash resize does not drop Virtuoso scroll position or zero unread early.'
  ],
  [
    'priya',
    6 * 60 + 13,
    'Also confirmed Mark as read from the TOC context menu clears both TOC badges and open-channel banners.'
  ],
  [
    'clara',
    4 * 60 + 50,
    'Support runbook is synced with Q4 Canary Field Notes so both pads stay aligned.'
  ],
  [
    'devon',
    3 * 60 + 20,
    'Double-checked DocumentSlugEpoch increment after purgeDocumentFootprint — zero warnings.'
  ],
  [
    'devon',
    3 * 60 + 18,
    'IndexedDB cold-open sync test verified zero resurrected bytes from a stale browser cache.'
  ],
  [
    'samir',
    2 * 60 + 5,
    'Loki log stream is clean — zero unhandled promise rejections across all three backend processes.'
  ],
  ['maya', 65, 'Final sync sign-off: pipeline is green for Tuesday 14:00 UTC cutover.'],
  ['devon', 25, 'Ready on my end — standing by in Workspace Chat for go/no-go.']
]

/** Plain single-message Phase A channels without attachments, replies, or edits. */
export const SIMPLE_PHASE_A_CHANNELS: readonly SimpleChannelMessageSpec[] = [
  [
    'yjsSnapshots',
    'devon',
    27,
    30,
    'Confirmed uint32 clientIDs above 2^31 round-trip safely through Prisma BigInt and render contributor avatars cleanly in History.'
  ],
  [
    'mediaStorage',
    'priya',
    27,
    25,
    'Signed URLs cache per path for 1 hour, and validate_message_medias rejects SVG uploads at both bucket and trigger layers.'
  ],
  [
    'apiRateLimit',
    'devon',
    27,
    15,
    'Baseline p99 snapshot persist is sitting around 240 ms on staging; aiming to pull it below 220 ms before cutover.'
  ],
  [
    'secChecklist',
    'samir',
    27,
    10,
    'All four internal.* document_access helpers match across scripts/ and migrations/ (verified by check-functions-parity).'
  ],
  [
    'authTokens',
    'priya',
    27,
    5,
    'Magic-link sign-in reads #token_hash in the browser fragment so links stay clean and safe from server logs.'
  ],
  [
    'observability',
    'samir',
    26,
    40,
    'Grafana panels for BullMQ store lag and Supabase pgmq depth are pinned to the release dashboard.'
  ]
]

/** Plain single-message Phase B channels without attachments, mentions, or replies. */
export const SIMPLE_PHASE_B_CHANNELS: readonly SimpleChannelMessageSpec[] = [
  [
    'dbMigrations',
    'devon',
    0,
    80,
    'Hardened message_counter_batch_worker() as SECURITY DEFINER (service_role-only) and verified check-grants.sql is clean.'
  ],
  [
    'observability',
    'samir',
    0,
    45,
    'Adjusted non-critical warning threshold on pgmq queue depth from 250 to 400 to cut overnight noise.'
  ]
]
