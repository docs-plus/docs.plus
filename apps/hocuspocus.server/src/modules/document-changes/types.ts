import type { DocumentSection } from '@docs.plus/doc-diff'
import type { Logger } from 'pino'

import type { PrismaClient } from '../../generated/prisma/client'
import type { VerifyServiceRole } from '../../http/serviceRole'
import type { LargeDecodeGate, LargeDecodeRoute } from '../../lib/largeDecodeGate'
import type { GetOwnerProfiles, ProfileLite } from '../../lib/profiles'

export type { GetOwnerProfiles, ProfileLite, VerifyServiceRole }

/** Body excerpt on a changed section. Long enough to recognise a paragraph. */
export const EXCERPT_MAX_CHARS = 140

/** Preview cap for whole added or removed section runs so digests stay scannable. */
export const WHOLE_SECTION_RUN_MAX_CHARS = 280

/** Heading text, capped for the same reason as the excerpt — it also rides an email. */
export const SECTION_TEXT_MAX_CHARS = 200

export type SectionStatus = 'added' | 'removed' | 'modified' | 'moved' | 'unchanged'

export type ChangesScope = 'summary' | 'headings'

export interface SectionMagnitude {
  wordsAdded: number
  wordsRemoved: number
  blocksBefore: number
  blocksAfter: number
}

/**
 * One heading and the top-level nodes that follow it. The heading node stays
 * whole so the canonical hash covers its level, its text and its marks at once.
 */
export type Section = DocumentSection

/** Both-null is unrepresentable: pairing never emits a pair with no side. */
export type SectionPair =
  | { baseline: Section; head: Section }
  | { baseline: Section; head: null }
  | { baseline: null; head: Section }

/** A `gap` run marks skipped context between two edits and carries no text. */
export interface SectionChangeRun {
  kind: 'same' | 'added' | 'removed' | 'gap'
  text: string
}

export interface ExtractReadableTextOptions {
  blockSeparator: string
  cellSeparator: string
}

export interface SectionBodyMetrics {
  totalChars: number
  counts: Map<string, { count: number; weight: number }>
}

export interface WordBag {
  counts: Map<string, number>
  total: number
}

export interface DisplayAndCountText {
  display: string
  countText: string
}

export interface QuantifiedSection {
  magnitude: SectionMagnitude | null
  excerpt: string
  removedExcerpt: string
  runs: SectionChangeRun[]
}

export type ClassifiedChange =
  | {
      kind: 'text'
      fromB: number
      cursorEndB: number
      removedDisplay: string
      addedDisplay: string
      removedCountText: string
      addedCountText: string
    }
  | {
      kind: 'synthetic'
      fromB: number
      cursorEndB: number
      label: string
    }

export interface SectionChange {
  tocId: string | null
  text: string
  level: number
  status: SectionStatus
  /** Null when nothing countable moved — a formatting-only edit, or a throw. */
  magnitude: SectionMagnitude | null
  /** The baseline heading level. Set only on a `modified` section whose level changed. */
  previousLevel?: number
  /** The baseline heading text. Set only on a paired heading whose visible title changed. */
  previousText?: string
  excerpt?: string
  removedExcerpt?: string
  runs?: SectionChangeRun[]
}

export interface SectionNode extends SectionChange {
  children: SectionNode[]
}

export interface SectionChangeCounts {
  sectionsAdded: number
  sectionsRemoved: number
  sectionsModified: number
  sectionsMoved: number
  wordsAdded: number
  wordsRemoved: number
}

export interface ChangeSummary extends SectionChangeCounts {
  versions: number
  triggers: string[]
  contributors: ProfileLite[]
}

export interface AnchorRef {
  version: number
  createdAt: Date
}

export interface DocumentChangesResult {
  documentId: string
  since: Date
  until: Date
  baseline: AnchorRef | null
  head: AnchorRef | null
  changed: boolean
  summary: ChangeSummary
  /** Present only for `scope=headings`. Empty whenever no comparison ran. */
  sections?: SectionNode[]
}

export type ComputeFailureReason = 'not-found' | 'anchor-missing' | 'undecodable' | 'busy'

export type ComputeOutcome =
  | { ok: true; result: DocumentChangesResult }
  | { ok: false; reason: 'not-found' | 'anchor-missing' | 'busy' }
  | { ok: false; reason: 'undecodable'; error: unknown }

export interface AnchorRow extends AnchorRef {
  id: number
}

export interface WindowSummary {
  versions: number
  triggers: string[]
  userIds: string[]
}

export interface SnapshotBytes {
  id: number
  /** Prisma maps `Bytes` to `Uint8Array` — compare via zero-copy `toBufferView(a).equals(toBufferView(b))`. */
  data: Uint8Array
}

export interface ComputeDeps {
  prisma: Pick<PrismaClient, 'documentMetadata' | 'documents' | '$queryRaw'>
  logger: Logger
  getOwnerProfiles: GetOwnerProfiles
  /** Defaults to the process singleton `largeDecodeGate`. */
  decodeGate?: LargeDecodeGate
  /** Defaults to `'document-changes'`; the digest worker passes `'worker-digest-changes'`. */
  decodeRoute?: LargeDecodeRoute
  /** Defaults to `LARGE_DECODE_WAIT_MS`; the digest worker passes `WORKER_LARGE_DECODE_WAIT_MS`. */
  decodeWaitMs?: number
  /** Fall back to the oldest surviving row when `since` predates pruned history (`version > 1`). */
  fallbackOnPrunedBaseline?: boolean
}

export interface ComputeRequest {
  documentId: string
  since: Date
  until: Date
  scope: ChangesScope
}

export type ComputeDocumentChanges = (request: ComputeRequest) => Promise<ComputeOutcome>

export interface InitDeps extends ComputeDeps {
  verifyServiceRole: VerifyServiceRole
}
