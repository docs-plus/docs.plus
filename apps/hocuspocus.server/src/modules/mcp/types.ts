import type { AiAppProvenanceLabel } from '@docs.plus/app-trust'
import type { CallToolResult } from '@modelcontextprotocol/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { JSONContent } from '@tiptap/core'
import type { Logger } from 'pino'

import type { PrismaClient } from '../../generated/prisma/client'
import type { TokenVerifyOutcome } from '../../lib/auth'
import type { AgentAccessPolicy, GeneralAccess } from '../../lib/documentAccess'
import type { RedisClient } from '../../types/redis.types'
import type {
  ComputeDocumentChanges,
  DocumentChangesResult,
  SectionStatus
} from '../document-changes'
import type { ContentClient } from '../document-content'
import type { WriteAccessMirror } from '../document-content/infra/contentStore'
import type { ApplyActor, TiptapDocJson } from '../document-content/types'

/** The most text one read returns: a document, a section or a chat page. */
export const MAX_READ_CHARS = 100_000

/** Maximum documents returned by `find_documents`. */
export const MAX_FIND_LIMIT = 50

/** Sections past ~80,000 tokens (4 chars/token estimate) carry a quiet warning (#380). */
export const VERY_LONG_SECTION_CHARS = 320_000
export const CHARS_PER_TOKEN_ESTIMATE = 4

/** Maximum Comment quote length in code points returned by `read_chat_thread` (#343). */
export const MAX_COMMENT_QUOTE_CHARS = 200

/** Maximum changed sections returned by `get_changes` (#345). */
export const MAX_CHANGE_SECTIONS = 50

export interface CappedLines {
  lines: string[]
  kept: number
  total: number
  truncated: boolean
}

export interface CappedTailLines {
  startIndex: number
  lines: string[]
  dropped: number
  truncated: boolean
}

export type VerifyToken = (token: string) => Promise<TokenVerifyOutcome>

/** The person behind the OAuth grant. Every tool runs as this caller. */
export interface Caller {
  sub: string
  email?: string
  isAnonymous: boolean
  clientId: string
}

export interface InitDeps {
  prisma: PrismaClient
  logger: Logger
  content: ContentClient
  verifyToken: VerifyToken
  /** `PUBLIC_RESTAPI_URL`, origin only. Unset falls back to the request origin. */
  publicBaseUrl: string | null
  /** The webapp origin, for the document links the tools return. */
  appUrl: string
  /** Supabase Auth's `issuer`, exactly as its openid-configuration reports it. */
  authIssuer: string
  /** A present `Origin` outside this list gets 403. Server-side hosts send none. */
  allowedOrigins: readonly string[]
  /** Holds the per-caller tool budget and the usage counts. Null runs without both. */
  redis: RedisClient | null
  /** The service-role client for chat, Last left, and redirect lookups. Null disables them. */
  supabase: SupabaseClient | null
  /** `SUPABASE_URL` and `SUPABASE_ANON_KEY`, for the caller's own grant list. */
  supabaseUrl: string | null
  supabaseAnonKey: string | null
  /** Read-only change compute shared with `get_changes` (#345). */
  computeChanges: ComputeDocumentChanges
  /** `DOC_AUTOSAVE_RETENTION_DAYS`: clamps `get_changes` start to the same floor as the digest. */
  retentionDays: number
  version: string
}

export interface ResolveChangesSinceInput {
  explicitSince?: string
  lastLeft: Date | null
  now: Date
  retentionDays: number
}

export type ResolvedChangesSince =
  { ok: true; since: Date; fromLastLeft: boolean } | { ok: false; reason: 'missing-last-left' }

export interface ProjectedChangedSection {
  status: Exclude<SectionStatus, 'unchanged'>
  heading: string
  sectionId: string | null
  url: string
  wordsAdded: number | null
  wordsRemoved: number | null
  previousLevel?: number
  previousText?: string
  excerpt?: string
  removedExcerpt?: string
}

export interface FormatChangesInput {
  slug: string
  owned: boolean
  appUrl: string
  since: Date
  fromLastLeft: boolean
  result: DocumentChangesResult
  callerSub: string
  maxChars?: number
}

/** Resolves an MCP OAuth `client_id` to its verified provenance brand label (`'Claude' | 'ChatGPT' | 'AI'`). */
export type ResolveAppLabel = (clientId: string) => Promise<AiAppProvenanceLabel>

export interface ServerFactoryDeps {
  prisma: PrismaClient
  logger: Logger
  content: ContentClient
  budget: CallerBudget
  usage: RecordUsage
  /** Null when Supabase is not configured; chat tools refuse and `get_changes` requires `since`. */
  chat: ChatStore | null
  /** Optional bounded-TTL OAuth brand resolver; defaults to `'AI'` when omitted. */
  resolveAppLabel?: ResolveAppLabel
  computeChanges: ComputeDocumentChanges
  retentionDays: number
  /** `PUBLIC_RESTAPI_URL`, origin only, used to distinguish docs.plus media uploads (#695). */
  publicBaseUrl: string | null
  appUrl: string
  version: string
}

export interface DocumentToolOptions {
  writeAccessMirror?: WriteAccessMirror
}

/** One request's caller and the steps every tool shares. */
export interface ToolContext {
  caller: Caller
  requestId?: string
  /** Memoized per-request OAuth brand resolution for MCP writes and chat posts (#899). */
  resolveViaApp: () => Promise<AiAppProvenanceLabel>
  /** Budget, refusal, one log line and one usage count around each call. */
  run: <A>(
    tool: string,
    handler: (args: A) => Promise<CallToolResult>
  ) => (args: A) => Promise<CallToolResult>
  /** `write` also enforces the document's per-document Agent access write policy. */
  openDocument: (slug: string, need: 'read' | 'write') => Promise<DocumentRecord>
  loadContent: (doc: DocumentRecord) => Promise<JSONContent>
}

/** Result of rewriting outside media nodes to plain links on MCP Markdown writes (#695). */
export interface DowngradeOutsideMediaResult {
  doc: TiptapDocJson
  downgraded: number
}

export interface CreateDocumentOutput extends Record<string, unknown> {
  slug: string
  title: string
  url: string
  version: number
  private: boolean
}

export interface WriteDocumentOutput extends Record<string, unknown> {
  slug: string
  version: number | null
  rev: string | null
}

export type DocumentOperationResult<T extends Record<string, unknown> = never> =
  { ok: true; text: string; structured?: T } | { ok: false; text: string; outcome: RefusalOutcome }

export interface DocumentOperationsPorts {
  caller: Caller
  requestId?: string
  appUrl: string
  publicBaseUrl: string | null
  retentionDays: number
  logger: Logger
  openDocument: (slug: string, need: 'read' | 'write') => Promise<DocumentRecord>
  loadContent: (doc: DocumentRecord) => Promise<JSONContent>
  /** Resolves the caller's verified OAuth brand label (`'Claude' | 'ChatGPT' | 'AI'`) for writes. */
  resolveViaApp?: () => Promise<AiAppProvenanceLabel>
  listDocuments: (args: {
    scope: 'mine' | 'public'
    callerId: string
    isAnonymous?: boolean
    query?: string
    limit: number
  }) => Promise<DocumentListing[]>
  createDocument: (args: {
    title: string
    content: TiptapDocJson
    actor: ApplyActor
    isPrivate?: boolean
  }) => Promise<
    | { status: 'created'; document: { slug: string } }
    | { status: 'invalid-content'; detail: string }
  >
  applyContent: ContentClient['apply']
  readLastVisit: ((documentId: string, memberId: string) => Promise<Date | null>) | null
  computeChanges: ComputeDocumentChanges
  now?: () => Date
}

export interface DocumentOperations {
  findDocuments: (args: {
    query?: string
    scope: 'mine' | 'public'
    limit: number
  }) => Promise<DocumentOperationResult>
  createDocument: (args: {
    title: string
    markdown?: string
    private: boolean
  }) => Promise<DocumentOperationResult<CreateDocumentOutput>>
  getOutline: (args: { slug: string }) => Promise<DocumentOperationResult>
  readDocument: (args: {
    slug: string
    sectionId?: string
    maxChars?: number
  }) => Promise<DocumentOperationResult>
  getChanges: (args: { slug: string; since?: string }) => Promise<DocumentOperationResult>
  appendToDocument: (args: {
    slug: string
    markdown: string
  }) => Promise<DocumentOperationResult<WriteDocumentOutput>>
  editBlocks: (args: {
    slug: string
    sectionId: string
    rev: string
    afterBlock: number
    removeBlocks: number
    markdown: string
  }) => Promise<DocumentOperationResult<WriteDocumentOutput>>
  replaceText: (args: {
    slug: string
    sectionId: string
    rev: string
    oldText: string
    newText: string
  }) => Promise<DocumentOperationResult<WriteDocumentOutput>>
  moveBlock: (args: {
    slug: string
    sectionId: string
    rev: string
    from: number
    afterBlock: number
  }) => Promise<DocumentOperationResult<WriteDocumentOutput>>
  rewriteSection: (args: {
    slug: string
    sectionId: string
    rev: string
    markdown: string
  }) => Promise<DocumentOperationResult<WriteDocumentOutput>>
}

/** A document row as the tools see it: enough to resolve a slug and decide access. */
export interface DocumentRecord {
  documentId: string
  slug: string
  generalAccess?: GeneralAccess
  agentAccessPolicy?: AgentAccessPolicy
  isPrivate: boolean
  readOnly: boolean
  ownerId: string | null
  deletedAt: Date | null
}

export interface DocumentListing {
  slug: string
  title: string | null
  updatedAt: Date
  generalAccess?: GeneralAccess
  isPrivate: boolean
  readOnly: boolean
  ownerId: string | null
}

export interface OutlineNode {
  /** The heading's `toc-id`: `section_id` for reads and writes. */
  id: string | null
  level: number
  title: string
  rev: string | null
  /** Plain-text character count of the section's direct body blocks (`blockText`), for >320k warnings. */
  bodyChars: number
  children: OutlineNode[]
}

export type CallerBudget = (
  sub: string
) => Promise<
  { ok: true } | { ok: false; retryAfter: number; limit?: number; msBeforeNext?: number }
>

export type ToolOutcome = 'ok' | 'rate-limited' | 'tool-error' | 'error'

export type RefusalOutcome = 'tool-error' | 'error'

/** Counts one tool call. Returns at once; a lost count never fails the call. */
export type RecordUsage = (call: {
  tool: string
  outcome: ToolOutcome
  clientId: string
  sub: string
}) => void

/** Usage counts for a window of UTC days, oldest day first. */
export interface McpUsage {
  days: { day: string; calls: number; callers: number }[]
  /** Distinct callers across the whole window. */
  callers: number
  tools: { tool: string; outcome: string; calls: number }[]
  /** Calls per OAuth `client_id`. The admin route turns ids into app names. */
  clientCalls: Record<string, number>
}

export interface ChatRoom {
  sectionId: string
  messageCount: number
  lastActivityAt: string | null
}

export type ChatCommentQuote = { kind: 'text'; content: string } | { kind: 'media' }

export interface ChatMessage {
  seq: number
  username: string | null
  createdAt: string
  content: string
  type: string
  isReply: boolean
  attachmentCount: number
  comment?: ChatCommentQuote | null
}

export interface ChatStore {
  listRooms: (documentId: string) => Promise<ChatRoom[]>
  /** The channel id of one heading's room in this document, or null when it has none. */
  findRoom: (documentId: string, headingId: string) => Promise<string | null>
  readThread: (
    documentId: string,
    channelId: string,
    page: { beforeSeq?: number; limit: number }
  ) => Promise<{ messages: ChatMessage[]; hasMore: boolean }>
  postMessage: (row: {
    id: string
    /** From findRoom, so the insert cannot reach another document's room. */
    channelId: string
    userId: string
    content: string
    html: string
    /** Verified OAuth brand label recorded in `public.message_agent_provenance`. Defaults to `'AI'`. */
    appBrand?: AiAppProvenanceLabel
  }) => Promise<{ seq: number }>
  /** Service-role reader for a member's `Last left` stamp on one document (#345). */
  readLastVisit: (documentId: string, memberId: string) => Promise<Date | null>
}
