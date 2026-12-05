import type { SectionPrints } from '@docs.plus/doc-diff'
import type { SupabaseClient } from '@supabase/supabase-js'

import type { PrismaClient } from '../../src/generated/prisma/client'
import type { DocumentAccessMirrorParams } from '../../src/lib/documentAccessMirror'
import type { ContentChangeRpcParams } from '../../src/lib/padLink'
import type { PadTitleChangeParams } from '../../src/lib/padTitleChange'
import type { ExtractedSnapshotProjection } from '../../src/lib/snapshotProjection'
import type { TiptapDocJson } from '../../src/modules/document-content/types'
import type { StoredChangeSummary } from '../../src/modules/social-card/domain/storedData'
import type { RedisClient } from '../../src/types'
import type { VersionTrigger } from '../../src/types/versionTrigger'

export interface SeedCliOptions {
  slug: string
  user?: string
  clean: boolean
  dryRun: boolean
  freshReviewer: boolean
  webUrl: string
  restApiUrl: string
  json: boolean
  help: boolean
}

export interface VerifiedLocalTargets {
  slug: string
  companionSlug: string
  webUrl: string
  restApiUrl: string
  supabaseUrl: string
  dbHost: string
  dbPort: number
  dbName: string
  supabaseHost: string
  supabasePort: number
  redisHost: string | null
  redisPort: number | null
}

export interface PersonaUser {
  id: string
  email: string
  username: string
  fullName: string
  isSynthetic: boolean
}

export type TeammateKey = 'maya' | 'devon' | 'priya' | 'samir' | 'clara' | 'omar'
export type ActiveTeammateKey = 'maya' | 'devon' | 'priya' | 'samir' | 'clara'
export type ChatAuthorKey = 'reviewer' | ActiveTeammateKey
export type DocumentAuthorKey = 'reviewer' | 'maya' | 'devon' | 'priya' | 'anonymous'

export interface SeedPersonas {
  reviewer: PersonaUser
  reviewerSource: 'flag' | 'auto-human' | 'synthetic-default'
  humanCandidatesNote?: string
  maya: PersonaUser
  devon: PersonaUser
  priya: PersonaUser
  samir: PersonaUser
  clara: PersonaUser
  /** Passive observer (`follow_state = 'none'`) who never posts or reacts. */
  omar: PersonaUser
}

export interface SeedMagicLinks {
  reviewer: string
  maya: string
}

export interface SeedTeardownResult {
  hadPrevious: boolean
  purgedDocumentId: string | null
  purgedCompanionDocumentId: string | null
  redisCleared: boolean
}

export interface SeedApplierDeps {
  prisma: PrismaClient
  supabase: SupabaseClient
  /** Null when local Redis is stopped; skips Redis clears and passes a no-op access publisher. */
  redis: RedisClient | null
}

export interface PMMark {
  type: string
  attrs?: Record<string, unknown>
}

export interface PMNode {
  type: string
  attrs?: Record<string, unknown>
  text?: string
  marks?: PMMark[]
  content?: PMNode[]
}

export interface TableCellSpec {
  content: string | PMNode[]
  colspan?: number
  rowspan?: number
  isHeader?: boolean
}

export interface SeedVersionSummary {
  version: number
  trigger: VersionTrigger
  commitMessage: string | null
  createdAt: string
  sectionCount: number
}

export interface UploadedDocMedia {
  url: string
  width: number
  height: number
}

export interface DocMediaSet {
  archDiagram: UploadedDocMedia
  floatPhoto: UploadedDocMedia
  shareCard: UploadedDocMedia
  historyPreview: UploadedDocMedia
  deprecatedDraft: UploadedDocMedia
  demoVideo: UploadedDocMedia
  demoAudio: UploadedDocMedia
}

export interface MessageMediaPayload {
  path: string
  url: string
  type: 'image' | 'video' | 'audio' | 'file'
  name: string
  size: number
  width?: number
  height?: number
  spoiler?: boolean
  duration?: number
  waveform?: number[]
}

export interface ChatMediaSet {
  mosaicMedias: MessageMediaPayload[]
  voiceMedia: MessageMediaPayload
  nonVoiceAudioMedia: MessageMediaPayload
  spoilerImageMedia: MessageMediaPayload
  videoMedia: MessageMediaPayload
  mdMedia: MessageMediaPayload
}

export interface BuiltVersionRow {
  version: number
  bytes: Buffer<ArrayBuffer>
  json: TiptapDocJson
  trigger: VersionTrigger
  triggeredBy: string | null
  commitMessage: string | null
  contributors: string[]
  createdAt: Date
  sectionPrints: SectionPrints
  changeSummary: StoredChangeSummary
}

export interface BuiltClientAuthorRow {
  documentId: string
  clientId: bigint
  userId: string
  isAnonymous: boolean
  firstSeenAt: Date
}

export interface BuiltSeedDocument {
  documentId: string
  slug: string
  title: string
  description: string
  keywords: string
  ownerId: string
  email: string
  createdAt: Date
  updatedAt: Date
  lastOpenedAt: Date
  versions: [BuiltVersionRow, ...BuiltVersionRow[]]
  clientAuthors: BuiltClientAuthorRow[]
  favoriteCreatedAt?: Date
  projection: ExtractedSnapshotProjection
}

export interface SeedDocumentResult {
  documentId: string
  slug: string
  companionDocumentId: string
  companionSlug: string
  companionTitle: string
  title: string
  previousTitle: string
  versionCount: number
  versions: SeedVersionSummary[]
  headingCount: number
  lastLeftAt: Date
  v8CreatedAt: Date
  changedTocIdsSinceLastLeft: string[]
  uploadedDocMediaCount: number
  anchors: {
    textQuoteHeadingId: string
    textQuoteSectionTitle: string
    textQuoteContent: string
    mediaCommentHeadingId: string
    mediaCommentSectionTitle: string
    mediaCommentSrc: string
    mediaCommentCaption: string
  }
}

export interface BuildDocumentFixtureInput {
  documentId: string
  slug: string
  companionDocumentId: string
  companionSlug: string
  webUrl: string
  personas: SeedPersonas
  media: DocMediaSet
  now?: Date
}

export interface BuiltDocumentFixture {
  main: BuiltSeedDocument
  companion: BuiltSeedDocument
  result: SeedDocumentResult
  /** Exact Yjs decode count performed while building main + companion fixtures (expected: 8). */
  yjsDecodeCount: number
}

export type HeadingChannelKey =
  | 'execSummary'
  | 'archOverview'
  | 'rolloutCheck'
  | 'syncPipeline'
  | 'yjsSnapshots'
  | 'mediaStorage'
  | 'dbMigrations'
  | 'apiRateLimit'
  | 'secChecklist'
  | 'authTokens'
  | 'rollbRunbook'
  | 'observability'
  | 'qaMatrixPlan'
  | 'releaseNotes'

export type SeedChannelKey = 'workspace' | HeadingChannelKey

export interface HeadingChannelSpec {
  readonly key: HeadingChannelKey
  readonly slug: string
  readonly createdBy: ActiveTeammateKey
  readonly name?: string
  readonly reviewerNotifState?: 'ALL' | 'MENTIONS' | 'MUTED'
  readonly reviewerMuted?: boolean
}

export type MessageReactions = Record<string, { user_id: string; created_at: string }[]>

export interface SeedMessageInsertRow {
  id: string
  channel_id: string
  user_id: string
  content: string
  html: string | null
  type: 'text' | 'image' | 'video' | 'audio' | 'file' | 'comment' | 'notification'
  medias: MessageMediaPayload[] | null
  metadata: Record<string, unknown> | null
  reactions: MessageReactions | null
  reply_to_message_id: string | null
  created_at: string
  updated_at: string
}

export type ChannelMessageOp =
  | { kind: 'insert'; row: SeedMessageInsertRow }
  | { kind: 'bulk-insert'; rows: SeedMessageInsertRow[] }
  | { kind: 'soft-delete'; messageId: string; deletedAt: string }
  | { kind: 'edit'; messageId: string; content: string; html: string }
  | { kind: 'reaction-update'; messageId: string; reactions: MessageReactions }

export interface ChannelOpsGroup {
  channelKey: SeedChannelKey
  channelId: string
  ops: ChannelMessageOp[]
}

export interface SeedWorkspaceRow {
  id: string
  name: string
  slug: string
  description: string
  created_by: string
  created_at: string
}

export interface SeedChannelRow {
  id: string
  workspace_id: string
  heading_id: string
  slug: string
  name: string
  created_by: string
  description?: string
  type: 'PUBLIC'
  created_at: string
}

export interface SeedWorkspaceMemberRow {
  workspace_id: string
  member_id: string
  follow_state: 'following' | 'muted' | 'none'
  content_email_muted_at?: string | null
  last_connection_closed_at?: string | null
  created_at: string
  updated_at: string
}

export interface SeedChannelMemberRow {
  channel_id: string
  member_id: string
  notif_state: 'ALL' | 'MENTIONS' | 'MUTED'
  mute_in_app_notifications?: boolean
  channel_member_role: 'ADMIN' | 'MEMBER'
  unread_message_count: number
  last_read_seq: number
  joined_at: string
}

export interface BuildWorkspaceSetupInput {
  documentId: string
  title: string
  previousTitle: string
  lastLeftAt: Date
  personas: SeedPersonas
  now: Date
  channelIds: Record<SeedChannelKey, string>
}

export interface WorkspaceSetupFixture {
  workspaceRow: SeedWorkspaceRow
  workspaceAccessMirror: DocumentAccessMirrorParams
  workspaceChannelRow: SeedChannelRow
  workspaceMembers: SeedWorkspaceMemberRow[]
  headingChannels: SeedChannelRow[]
  channelMembers: SeedChannelMemberRow[]
  allChannelIds: string[]
  joinNoticeStartMs: number
  titleChangeNotice: PadTitleChangeParams
  titleRenameAt: Date
}

export interface BuildChatFixtureInput {
  doc: SeedDocumentResult
  personas: SeedPersonas
  webUrl: string
  now?: Date
  channelIds: Record<SeedChannelKey, string>
  chatMedia: ChatMediaSet
  /** Prebuilt setup from workspace bootstrap; built automatically when omitted. */
  setup?: WorkspaceSetupFixture
}

export interface CompanionChatFixture {
  workspaceRow: SeedWorkspaceRow
  accessMirror: DocumentAccessMirrorParams
  channelRow: SeedChannelRow
  workspaceMembers: SeedWorkspaceMemberRow[]
  channelMembers: SeedChannelMemberRow[]
  message: SeedMessageInsertRow
  messageAt: Date
  contentChangeRpc: ContentChangeRpcParams
}

export interface BuiltChatFixture extends WorkspaceSetupFixture {
  phaseAByChannel: ChannelOpsGroup[]
  phaseBByChannel: ChannelOpsGroup[]
  pins: Array<{
    channel_id: string
    message_id: string
    pinned_by: string
    pinned_at: string
    content: string
  }>
  bookmarks: Array<{
    user_id: string
    message_id: string
    created_at: string
    marked_at: string | null
    archived_at: string | null
  }>
  mainContentChangeRpc: ContentChangeRpcParams
  reactionAt: Date
  companion: CompanionChatFixture
  expectedCounts: {
    channelCount: number
    messageCount: number
    paginatedChannelMessageCount: number
    pinnedCount: number
    bookmarkCount: number
  }
}

export interface SeedChatResult {
  channelCount: number
  messageCount: number
  paginatedChannelMessageCount: number
  unreadChannelsCount: number
  unreadMessagesTotal: number
  pinnedCount: number
  bookmarkCount: number
  notificationCount: number
  companionNotificationCount: number
  notificationsByType: Record<string, number>
  uploadedMediaPaths: string[]
}

interface SeedSummaryBase {
  slug: string
  companionSlug: string
  url: string
  companionUrl: string
  elapsedMs: number
  teardown: SeedTeardownResult
}

export interface SeededSummary extends SeedSummaryBase {
  action: 'seeded'
  reviewer: { id: string; email: string; username: string; source: SeedPersonas['reviewerSource'] }
  document: {
    documentId: string
    companionDocumentId: string
    title: string
    versionCount: number
    headingCount: number
    changedSectionsSinceLastLeft: number
    docMediaCount: number
  }
  chat: Omit<SeedChatResult, 'uploadedMediaPaths'> & { mediaUploadsCount: number }
  magicLinks: SeedMagicLinks
}

export type SeedSummary =
  | (SeedSummaryBase & { action: 'dry-run' })
  | (SeedSummaryBase & { action: 'cleaned' })
  | SeededSummary
