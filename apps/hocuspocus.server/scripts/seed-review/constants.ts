/** Pure IDs, titles, Yjs client IDs, and heading-channel specs for `make seed-local`. */

import crypto from 'node:crypto'

import type { HeadingChannelKey, HeadingChannelSpec, SeedChannelKey } from './types'

export const SECOND_MS = 1_000
export const MINUTE_MS = 60 * SECOND_MS
export const HOUR_MS = 60 * MINUTE_MS

export const HEADING_IDS = {
  title: 'hd00TitleLaunch1',
  execSummary: 'hd01ExecSummary1',
  archOverview: 'hd02ArchOverview',
  rolloutCheck: 'hd03RolloutCheck',
  syncPipeline: 'hd04SyncPipeline',
  yjsSnapshots: 'hd05YjsSnapshots',
  yjsGcDetails: 'hd05bYjsGcDetail',
  yjsClockNote: 'hd05cYjsClockNot',
  mediaStorage: 'hd06MediaStorage',
  dbMigrations: 'hd07DbMigrations',
  apiRateLimit: 'hd08ApiRateLimit',
  secChecklist: 'hd09SecChecklist',
  authTokens: 'hd10AuthTokens00',
  legacyProxy: 'hd10bLegacyProxy',
  opsPartRoot: 'hd11aOpsPartRoot',
  rollbRunbook: 'hd11RollbRunbook',
  observability: 'hd12Observabilty',
  quietControl: 'hd13QuietControl',
  emptyDiscuss: 'hd14EmptyDiscuss',
  qaMatrixPlan: 'hd15QaMatrixPlan',
  releaseNotes: 'hd16ReleaseNotes',
  canaryVerify: 'hd17CanaryVerify'
} as const

export const SECTION_TITLES: Record<keyof typeof HEADING_IDS, string> = {
  title: 'Q4 Release Launch Playbook',
  execSummary: '1. Executive Summary',
  archOverview: '2. Architecture Overview',
  rolloutCheck: '2.1 Rollout Checklist & Feature Flags',
  syncPipeline: '2.2 Real-Time Sync & Storage Pipeline',
  yjsSnapshots: '2.2.1 Yjs Snapshot Compaction & Version Attribution',
  yjsGcDetails: '2.2.1.1 Garbage Collection & Strip Guarantees',
  yjsClockNote: '2.2.1.1.1 Client Clock Monotonicity (H6)',
  mediaStorage: '2.2.2 Signed Chat Media & Local Persistence',
  dbMigrations: '3. Database & Migrations',
  apiRateLimit: '4. API Rate Limits & SLO Targets',
  secChecklist: '5. Security & Access Controls',
  authTokens: '5.1 Token Verification & Private Document Gate',
  legacyProxy: '5.2 Legacy Proxy Fallback (Deprecated)',
  opsPartRoot: 'Operations & Launch Execution',
  rollbRunbook:
    '6. Rollback Runbook, Incident Escalation Procedures, and Cross-Region Failover Verification Steps for Q4',
  observability: '7. Observability, Alerts & Dashboards',
  quietControl: '8. Unchanged Reference Appendix (Control)',
  emptyDiscuss: '9. Post-Launch Retrospective Prompts',
  qaMatrixPlan: '10. QA Verification Matrix & Browser Targets',
  releaseNotes: '11. Release Assets & Launch Visuals',
  canaryVerify: '12. Post-Launch Canary Verification'
}

export const ARCH_RENAMED_TITLE_V7 = '2. System Architecture & Realtime Topology'
export const TEXT_COMMENT_QUOTE =
  'Every production migration must pass check-grants with zero unexpected rows before rollout begins.'
export const MEDIA_COMMENT_CAPTION_V8 =
  'Final History Compare and TOC indicators preview for Q4 launch'
export const INITIAL_TITLE = 'Q4 Release Draft Notes'
export const FINAL_TITLE = SECTION_TITLES.title
export const COMPANION_TITLE = 'Q4 Canary Field Notes'

/** Stable uint32 Yjs clientIDs (> 2^31 included to exercise BigInt storage). */
export const CLIENT_IDS = {
  reviewer: 1_042_100_001,
  maya: 2_310_400_002,
  devon: 3_115_700_003,
  priya: 2_845_900_004,
  anonymous: 3_790_200_005
} as const

export const ANONYMOUS_USER_ID = '00000000-0000-4000-8000-00000000a001'

export const HEADING_CHANNEL_SPECS: readonly HeadingChannelSpec[] = [
  { key: 'execSummary', slug: 'exec-summary', createdBy: 'clara' },
  { key: 'archOverview', slug: 'arch-overview', createdBy: 'maya', name: ARCH_RENAMED_TITLE_V7 },
  { key: 'rolloutCheck', slug: 'rollout-checklist', createdBy: 'maya' },
  { key: 'syncPipeline', slug: 'sync-pipeline', createdBy: 'devon' },
  { key: 'yjsSnapshots', slug: 'yjs-snapshots', createdBy: 'devon' },
  { key: 'mediaStorage', slug: 'media-storage', createdBy: 'priya' },
  { key: 'dbMigrations', slug: 'db-migrations', createdBy: 'devon', reviewerNotifState: 'ALL' },
  { key: 'apiRateLimit', slug: 'api-rate-limits', createdBy: 'devon' },
  { key: 'secChecklist', slug: 'security-controls', createdBy: 'samir' },
  { key: 'authTokens', slug: 'auth-tokens', createdBy: 'priya' },
  {
    key: 'rollbRunbook',
    slug: 'rollback-runbook',
    createdBy: 'samir',
    name: '6. Rollback Runbook & Incident Escalation'
  },
  {
    key: 'observability',
    slug: 'observability-alerts',
    createdBy: 'samir',
    reviewerNotifState: 'MUTED',
    reviewerMuted: true
  },
  { key: 'qaMatrixPlan', slug: 'qa-matrix', createdBy: 'clara' },
  { key: 'releaseNotes', slug: 'release-assets', createdBy: 'priya' }
]

/** Allocates UUIDs for all 14 heading channels and maps `workspace` to `documentId`. */
export const allocateChannelIds = (documentId: string): Record<SeedChannelKey, string> => {
  const byKey = new Map<HeadingChannelKey, string>(
    HEADING_CHANNEL_SPECS.map((spec) => [spec.key, crypto.randomUUID()])
  )
  const idOf = (key: HeadingChannelKey): string => {
    const id = byKey.get(key)
    if (!id) throw new Error(`Missing heading channel spec for "${key}"`)
    return id
  }
  return {
    workspace: documentId,
    execSummary: idOf('execSummary'),
    archOverview: idOf('archOverview'),
    rolloutCheck: idOf('rolloutCheck'),
    syncPipeline: idOf('syncPipeline'),
    yjsSnapshots: idOf('yjsSnapshots'),
    mediaStorage: idOf('mediaStorage'),
    dbMigrations: idOf('dbMigrations'),
    apiRateLimit: idOf('apiRateLimit'),
    secChecklist: idOf('secChecklist'),
    authTokens: idOf('authTokens'),
    rollbRunbook: idOf('rollbRunbook'),
    observability: idOf('observability'),
    qaMatrixPlan: idOf('qaMatrixPlan'),
    releaseNotes: idOf('releaseNotes')
  }
}
