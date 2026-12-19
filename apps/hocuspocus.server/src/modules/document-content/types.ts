import type { AiAppProvenanceLabel } from '@docs.plus/app-trust'
import type { Hocuspocus } from '@hocuspocus/server'
import type { JSONContent } from '@tiptap/core'
import type { Logger } from 'pino'
import type * as Y from 'yjs'

import type { PrismaClient } from '../../generated/prisma/client'
import type { VerifyServiceRole } from '../../http/serviceRole'
import type { PublicDocumentMetadata } from '../../lib/documentMetadataSelect'
import type { RedisClient, StoreDocumentContext } from '../../types'

export type { VerifyServiceRole }

/** Real validation is the encode step. */
export interface TiptapDocJson {
  type: 'doc'
  content: Record<string, unknown>[]
}

/**
 * `blocks`, `text`, `move` and `rewrite` are MCP-only edits inside one section; REST offers
 * `replace` and `append`. Each is a new mode name, so an older replica mid-deploy refuses it
 * instead of widening it.
 */
export const APPLY_MODES = ['replace', 'append', 'blocks', 'text', 'move', 'rewrite'] as const
export type ApplyMode = (typeof APPLY_MODES)[number]

/** `rewrite` keeps body block `block` (0-based) as it is, after the first `at` new nodes. */
export interface KeptBlock {
  block: number
  at: number
}

interface SectionRef {
  sectionId: string
  rev: string
}

/**
 * Each mode with exactly its own fields. Body positions are 0-based carets: `blocks` puts
 * the content over blocks `from` up to `to`, and `move` puts block `from` at caret `to`.
 * Keyed by `ApplyMode`, so a mode added to `APPLY_MODES` fails to compile until it has one.
 */
interface ModeFields {
  replace: { content: TiptapDocJson }
  append: { content: TiptapDocJson }
  blocks: SectionRef & { content: TiptapDocJson; from: number; to: number }
  /** `oldText` is found once in the body. */
  text: SectionRef & { oldText: string; newText: string }
  move: SectionRef & { from: number; to: number }
  /** The content replaces the whole body, with the `keep` blocks put back in place. */
  rewrite: SectionRef & { content: TiptapDocJson; keep: KeptBlock[] }
}

export type ContentEdit = { [Mode in ApplyMode]: { mode: Mode } & ModeFields[Mode] }[ApplyMode]

type WithoutContent<Edit> = Edit extends unknown ? Omit<Edit, 'content'> : never

/** The applier's edit. It never reads `content`: the caller encoded it into a scratch doc. */
export type DocEdit = WithoutContent<ContentEdit>
export type ReadFormat = 'json' | 'text'

/** The attr that keys a heading's section, chat room and digest links. */
export const TOC_ID_ATTR = 'toc-id'

/** Yjs transaction origin for API-applied content, so client plugins can tell it apart. */
export const CONTENT_APPLY_ORIGIN = 'document-content-api'

export const MAX_CONTENT_BYTES = 5 * 1024 * 1024
// Bytes do not bound encode cost — node count does (250k empty nodes block the
// shared WS event loop ~232ms; 5 MiB of paragraph text costs ~20ms). Depth is
// capped separately so the pre-walk cannot be handed input it must recurse into.
export const MAX_CONTENT_NODES = 50_000
export const MAX_CONTENT_DEPTH = 100

// Bun 1.4.4 enforces `ws` maxPayload (100 MiB by default); up to 1.4.3 Bun itself
// refused anything over 16 MiB. Keep the old bound, which still sits above the
// largest client sync message (about one document's size).
export const MAX_WS_MESSAGE_BYTES = 16 * 1024 * 1024

/** REST→WS hop budget. `replace` is idempotent on retry; `append` is at-least-once. */
export const WS_APPLY_TIMEOUT_MS = 30_000

/**
 * The WS applier's own budget, counted from arrival. It must stay below the hop
 * timeout, which stays below REST's 60 s idleTimeout. Otherwise REST reports a
 * failure over a write that then commits.
 */
export const WS_APPLY_DEADLINE_MS = 20_000
export const COMMIT_POLL_MS = 50

/** Replace-only heading carry metadata allocated only when `trackHeadingCarry` is set. */
export interface ReplaceHeadingCarry {
  /** Per top-level heading: caller-supplied `toc-id` if valid and unique, else null. */
  explicitIds: (string | null)[]
  /** Reserved `toc-id`s that replace carrying must never assign (documentId, explicit, tables, nested). */
  reservedIds: ReadonlySet<string>
}

/** Fail-closed encode result. `invalid-content` is the single 422 discriminant. */
export type EncodeOutcome =
  | {
      ok: true
      scratch: Y.Doc
      headingCarry?: ReplaceHeadingCarry
    }
  | { ok: false; reason: 'invalid-content'; detail: string }

/** The hop client maps 503s by these codes: `busy` and `not-confirmed` state different facts. */
export const DOCUMENT_BUSY_CODE = 'DOCUMENT_BUSY'
export const NOT_CONFIRMED_CODE = 'SAVE_NOT_CONFIRMED'

export { REQUIRE_LOADED_HEADER, ROOM_NOT_LOADED_CODE } from '../../lib/internalHop'

/**
 * `busy`: the per-document lock was still held at the deadline, so nothing was
 * applied. `not-confirmed`: applied, but the worker did not commit it in time.
 */
export type ApplyOutcome =
  | { status: 'applied'; version?: number; rev?: string }
  | { status: 'not-found' }
  | { status: 'invalid-content'; detail: string }
  | { status: 'conflict'; detail: string }
  | { status: 'open-failed' }
  | { status: 'persist-failed' }
  | { status: 'busy' }
  | { status: 'not-confirmed' }

/**
 * Hop-only outcomes. `upstream-unauthorized` is separate from `unreachable`
 * because the likeliest cause is the two processes holding different
 * service-role keys. A 503 would send operators after a dead network.
 * `rejected` is a 400: the collaboration process does not know the mode or a
 * field, as in a rolling deploy, so nothing was written.
 */
export type WsApplyOutcome =
  | ApplyOutcome
  | { status: 'unreachable' }
  | { status: 'upstream-unauthorized' }
  | { status: 'rejected' }

/**
 * The hop re-serializes as `{mode, content}`, which is a few bytes longer than
 * the `{content}` REST already capped. The internal cap keeps that headroom so
 * a near-limit body fails as 413 at the edge instead of 503 from inside.
 */
export const INTERNAL_BODY_HEADROOM_BYTES = 1024

/** Snapshot decode result; corrupt bytes fail closed rather than throwing. */
export type ReadOutcome =
  { ok: true; content: TiptapDocJson | string } | { ok: false; error: unknown }

export type CreateOutcome =
  | { status: 'created'; document: PublicDocumentMetadata }
  | { status: 'invalid-content'; detail: string }

/** The newest content: the live room when one is loaded, else the persisted head. */
export type ContentReadOutcome =
  { status: 'ok'; content: JSONContent } | { status: 'not-found' } | { status: 'unavailable' }

/** The person an MCP write acts for. Absent on REST, which names nobody. */
export interface ApplyActor {
  sub: string
  email?: string
  /** Verified OAuth app brand label for MCP writes (`'Claude' | 'ChatGPT' | 'AI'`). */
  viaApp?: AiAppProvenanceLabel
}

interface ApplyRequestBase {
  documentId: string
  actor?: ApplyActor
  requestId?: string
}

export type ApplyRequest = ContentEdit & ApplyRequestBase & { commitMessage?: string }

/**
 * Attribution for the version row a live write mints. `forceKey` only widens the
 * store job id, so a named row cannot dedupe onto an unnamed one for the same
 * bytes. It is not attribution and never reaches the row.
 */
export interface VersionStamp {
  name?: string
  trigger: NonNullable<StoreDocumentContext['versionTrigger']>
  triggeredBy: string | null
  /** Verified OAuth app brand label for MCP saves (`'Claude' | 'ChatGPT' | 'AI'`); null/absent otherwise. */
  viaApp?: AiAppProvenanceLabel | null
  forceKey?: string
}

/** Checkpoint and restore: without a key, the named row dedupes onto a recent autosave. */
export type NamedVersionStamp = VersionStamp & Required<Pick<VersionStamp, 'name' | 'forceKey'>>

/** The applier's view: the wire name has already been resolved into a stamp. */
export type ApplyContentRequest = ContentEdit &
  ApplyRequestBase & { version?: VersionStamp; payloadBytes?: number }

export interface ContentApplyResponseData {
  documentId: string
  mode: ApplyMode
  /** The committed version row that holds this write, when the applier waited for one. */
  version?: number
  /** The section's new rev after a section-scoped write, so the next edit needs no re-read. */
  rev?: string
}

export interface ContentReadResponseData {
  documentId: string
  version: number
  format: ReadFormat
  content: TiptapDocJson | string
}

export interface RoomRegistryWriter {
  register: (documentId: string) => Promise<void>
  unregister: (documentId: string) => Promise<void>
  refreshMany: (documentIds: readonly string[]) => Promise<void>
  unregisterMany: (documentIds: readonly string[]) => Promise<void>
}

export interface RoomRegistryReader {
  lookupOwners: (documentId: string) => Promise<string[]>
  removeOwner: (documentId: string, peerUrl: string) => Promise<void>
}

export interface InitDeps {
  prisma: PrismaClient
  logger: Logger
  verifyServiceRole: VerifyServiceRole
  /** Outbound bearer for the internal hop; the inbound check reads the key itself. */
  serviceRoleKey: string | null
  wsApplyBaseUrl: string
  /** Optional shared Redis client for multi-replica room-owner routing. */
  redis?: RedisClient | null
  /** Optional explicit peer allowlist for non-DNS multi-replica topologies. */
  allowedPeerUrls?: readonly string[]
  /** Optional shared room-owner reader (shares DNS cache across clients). */
  roomRegistry?: RoomRegistryReader
}

export interface InitWsApplyDeps {
  hocuspocus: Hocuspocus
  prisma: PrismaClient
  logger: Logger
  verifyServiceRole: VerifyServiceRole
  /** Optional shared Redis client for cross-replica write leases (#381). */
  redis?: RedisClient | null
  /** Optional metrics hook wired by the WS process (`documentContentApplyTotal`). */
  onApplyMetric?: (labels: { mode: ApplyMode; outcome: string }) => void
}
