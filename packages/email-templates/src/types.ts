/**
 * One declaration of the digest payload. The renderer, `countDigestItems` and
 * the backend all read this file. So a field can no longer reach a template
 * while missing from the type that renders it.
 */

export type DigestFrequency = 'daily' | 'weekly'

/**
 * Mirrors Supabase `notifications.type`. It is declared here because the
 * renderer owns it: `getEmailSubject` and `notificationIcon` switch on exactly
 * these names, so a typo in a payload must fail here rather than print
 * "New notification" to a reader.
 */
export type NotificationType =
  | 'mention'
  | 'reply'
  | 'reaction'
  | 'message'
  | 'thread_message'
  | 'channel_event'
  | 'content_change'

export interface DigestNotification {
  type: NotificationType
  sender_name: string
  sender_avatar_url?: string
  message_preview: string
  action_url: string
  created_at: string
}

export interface DigestChannel {
  name: string
  id: string
  /** The heading toc-id the chat belongs to. Absent on a payload queued before #402. */
  heading_id?: string
  url: string
  notifications: DigestNotification[]
}

/** A `gap` run marks skipped context between two edits and carries no text. */
export interface DigestChangeRun {
  kind: 'same' | 'added' | 'removed' | 'gap'
  text: string
}

export interface DigestSectionMagnitude {
  wordsAdded: number
  wordsRemoved: number
}

export interface DigestChangedSection {
  /** Heading text. Compute already sanitised and capped it. */
  text: string
  /** `${docUrl}?id=<tocId>`, or docUrl for the root, a removed section or a nameless one. */
  url: string
  status: 'added' | 'removed' | 'modified' | 'moved' | 'unchanged'
  /** Baseline heading text. Set only when a paired heading was renamed. */
  previousText?: string
  /** The baseline heading level. Set only on a modified heading whose level changed. */
  previousLevel?: number
  /** Word totals from diffSections. Optional so legacy queued jobs stay valid. */
  magnitude?: DigestSectionMagnitude
  runs?: DigestChangeRun[]
  /** Absent when the section was removed or has no name. */
  tocId?: string
  chats?: DigestNotification[]
}

/**
 * The consumer seeds document_id and since; enrichment adds the sections. A
 * failed enrichment leaves the seed, so both halves stay optional.
 */
export interface DigestContentChanges {
  /** Exact-case documentId, taken from the carrier's channel_id. */
  document_id: string
  /** Earliest carrier time, or the resolved window start after enrichment. */
  since: string
  /**
   * True only when `since` is the reader's Last left, so the email never says
   * "since you left" to a reader who never left. The carrier seed is false.
   */
  fromLastLeft: boolean
  /** Changed sections in document order. */
  sections?: DigestChangedSection[]
  /** People named in the window. A floor, never a census. Absent when none resolved. */
  contributorCount?: number
}

export interface DigestDocument {
  name: string
  slug: string
  url: string
  /** Exact-case documentId. */
  workspace_id: string
  channels: DigestChannel[]
  /** Absent on every legacy payload; only a content_change carrier seeds it. */
  content_changes?: DigestContentChanges
  /** Deep link to History Compare (`#history?compare=since`) for the left status bar. */
  reviewChangesUrl?: string
  /** Per-document unread badge count for aggregate mode. */
  docUnreadCount?: number
  /** Per-document `#notifications` URL for aggregate mode. */
  notificationsUrl?: string
}

export type InviteEmailRole = 'full' | 'edit' | 'comment' | 'view'

export interface DocumentInviteEmailParams {
  inviterName: string
  inviterAvatarUrl?: string
  documentTitle: string
  role: InviteEmailRole
  actionUrl: string
  note?: string
  /** True when recipient already has an account and received a direct grant. */
  isDirectGrant?: boolean
  expiresDays?: number
  appUrl?: string
  supabaseUrl?: string
  year?: number
}

export interface RenderedEmail {
  subject: string
  html: string
  text: string
}

export type DocumentInviteEmail = RenderedEmail

export interface NormalizedDocumentInviteView {
  inviter: string
  title: string
  roleLabel: string
  subject: string
  headline: string
  ctaLabel: string
  expiresDays: number | undefined
  cleanNote: string
  baseUrl: string
  safeActionUrl: string
  preheader: string
  footerReason: string
}

export type AccessRequestEmailRole = 'edit' | 'comment' | 'view'

export interface AccessRequestEmailParams {
  requesterName: string
  requesterEmail?: string
  requesterAvatarUrl?: string
  documentTitle: string
  requestedRole: AccessRequestEmailRole
  actionUrl: string
  note?: string
  appUrl?: string
  supabaseUrl?: string
  year?: number
}

export interface NormalizedAccessRequestView {
  requester: string
  requesterEmail: string | undefined
  title: string
  roleLabel: string
  subject: string
  headline: string
  ctaLabel: string
  cleanNote: string
  baseUrl: string
  safeActionUrl: string
  preheader: string
  footerReason: string
}

export type AccessRequestOutcome = 'approved' | 'declined'

export type AccessRequestOutcomeEmailParams =
  | {
      outcome: 'approved'
      documentTitle: string
      grantedRole: InviteEmailRole
      actionUrl: string
      responderName?: string
      responderAvatarUrl?: string
      appUrl?: string
      supabaseUrl?: string
      year?: number
    }
  | {
      outcome: 'declined'
      documentTitle: string
      cooldownDays?: number
      actionUrl?: string
      responderName?: string
      responderAvatarUrl?: string
      appUrl?: string
      supabaseUrl?: string
      year?: number
    }

export interface NormalizedAccessRequestOutcomeView {
  outcome: AccessRequestOutcome
  responder: string | undefined
  title: string
  roleLabel: string | undefined
  subject: string
  headline: string
  detail: string | undefined
  ctaLabel: string | undefined
  safeActionUrl: string | undefined
  baseUrl: string
  preheader: string
  headerMeta: string
  footerReason: string
}

export interface OwnershipTransferEmailParams {
  fromOwnerName: string
  fromOwnerAvatarUrl?: string
  documentTitle: string
  /** Transfer invite URL carrying the `/invite#dpt_...` fragment (email-only). */
  actionUrl: string
  recipientEmail?: string
  expiresDays?: number
  appUrl?: string
  supabaseUrl?: string
  year?: number
}

export interface NormalizedOwnershipTransferView {
  fromOwner: string
  title: string
  subject: string
  headline: string
  detail: string
  recipientEmail: string | undefined
  ctaLabel: string
  expiresDays: number
  baseUrl: string
  safeActionUrl: string
  preheader: string
  footerReason: string
}

export type OwnershipTransferStatus = 'accepted' | 'declined' | 'cancelled'

export interface OwnershipTransferStatusEmailParams {
  status: OwnershipTransferStatus
  actorName: string
  actorAvatarUrl?: string
  documentTitle: string
  actionUrl?: string
  appUrl?: string
  supabaseUrl?: string
  year?: number
}

export interface NormalizedOwnershipTransferStatusView {
  status: OwnershipTransferStatus
  actor: string
  title: string
  subject: string
  headline: string
  detail: string
  ctaLabel: string | undefined
  safeActionUrl: string | undefined
  baseUrl: string
  preheader: string
  headerMeta: string
  footerReason: string
}
