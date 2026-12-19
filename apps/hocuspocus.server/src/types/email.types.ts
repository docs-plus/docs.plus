// The digest payload shape is declared once, in the package that renders it.
import type { DigestDocument, DigestFrequency, NotificationType } from '@docs.plus/email-templates'

import type { EmailErrorKind } from '../lib/email/providers/types'

/** `unresolved` is the one state the DLQ drain leaves parked in the queue. */
export type EmailDlqDisposition = 'replay' | 'discard' | 'unresolved'

export type {
  DigestChangedSection,
  DigestChangeRun,
  DigestChannel,
  DigestContentChanges,
  DigestDocument,
  DigestFrequency,
  DigestNotification,
  EmailFooter,
  NotificationType
} from '@docs.plus/email-templates'

export type EmailFrequency = 'immediate' | 'daily' | 'weekly' | 'never'

export type EmailStatus = 'pending' | 'processing' | 'sent' | 'failed' | 'skipped'

export interface NotificationEmailRequest {
  queue_id: string

  to: string
  recipient_name: string
  recipient_id: string

  sender_name: string
  sender_id?: string
  sender_avatar_url?: string

  notification_type: NotificationType
  message_preview: string

  document_id?: string
  document_name?: string
  channel_id?: string
  channel_name?: string
  action_url?: string

  created_at?: string
}

export interface GenericEmailRequest {
  to: string[]
  subject: string
  html: string
  text?: string
  reply_to?: string
  tags?: string[]
}

/**
 * Direct document invitation or instant-grant email payload.
 * Never carries raw `dpe_` tokens; the worker derives the HMAC at render time.
 */
export interface DocumentInviteEmailRequest {
  inviteId?: string
  /** Set on `isDirectGrant: true` jobs so the worker verifies live access at send time. */
  recipientUserId?: string
  recipientEmail: string
  documentId: string
  documentTitle: string
  documentSlug: string
  inviterName: string
  inviterAvatarUrl?: string
  role: 'full' | 'edit' | 'comment' | 'view'
  note?: string
  isDirectGrant: boolean
}

/** Transactional access-request notice sent to document managers. */
export interface AccessRequestEmailRequest {
  requestId: string
  recipientUserId: string
  recipientEmail: string
  documentId: string
  documentTitle: string
  documentSlug: string
  requesterName: string
  requesterEmail?: string
  requesterAvatarUrl?: string
  requestedRole: 'edit' | 'comment' | 'view'
  note?: string
}

/** Transactional access-request outcome email sent to the requester. */
export interface AccessRequestOutcomeEmailRequest {
  requestId: string
  recipientUserId: string
  recipientEmail: string
  documentId: string
  documentTitle: string
  documentSlug: string
  outcome: 'approved' | 'declined'
  grantedRole?: 'full' | 'edit' | 'comment' | 'view'
  cooldownDays?: number
  responderName?: string
  responderAvatarUrl?: string
}

/**
 * Ownership transfer offer email payload.
 * Never carries raw `dpt_` tokens; the worker derives the HMAC at render time.
 */
export interface OwnershipTransferEmailRequest {
  transferId: string
  /** Set when the target already has a docs.plus account so send-time gating checks account erasure. */
  recipientUserId?: string
  recipientEmail: string
  documentId: string
  documentTitle: string
  documentSlug: string
  fromOwnerName: string
  fromOwnerAvatarUrl?: string
  expiresDays?: number
}

/** Transactional ownership transfer status update email (`accepted` | `declined` | `cancelled`). */
export interface OwnershipTransferStatusEmailRequest {
  transferId: string
  recipientUserId?: string
  recipientEmail: string
  documentId: string
  documentTitle: string
  documentSlug: string
  status: 'accepted' | 'declined' | 'cancelled'
  actorName: string
  actorAvatarUrl?: string
}

export interface EmailResult {
  success: boolean
  message_id?: string
  error?: string
  queue_id?: string
  deduplicated?: boolean // True if this was an idempotent skip
  /** Email is `off`: settle the rows 'skipped', never retry. */
  skipped?: boolean
}

export type EmailJobData =
  | { type: 'notification'; payload: NotificationEmailRequest; created_at: string }
  | { type: 'generic'; payload: GenericEmailRequest; created_at: string }
  | { type: 'digest'; payload: DigestEmailRequest; created_at: string }
  | { type: 'document-invite'; payload: DocumentInviteEmailRequest; created_at: string }
  | { type: 'access-request'; payload: AccessRequestEmailRequest; created_at: string }
  | {
      type: 'access-request-outcome'
      payload: AccessRequestOutcomeEmailRequest
      created_at: string
    }
  | { type: 'ownership-transfer'; payload: OwnershipTransferEmailRequest; created_at: string }
  | {
      type: 'ownership-transfer-status'
      payload: OwnershipTransferStatusEmailRequest
      created_at: string
    }

export type EmailDLQData = EmailJobData & {
  originalJobId?: string
  failureReason: string
  /** Absent on an entry written before failures were typed; the drain leaves those alone. */
  failureKind?: EmailErrorKind
  /** The provider's own code, verbatim. Absent when the error was not the provider's. */
  failureCode?: string
  failedAt: string
}

/** `inline` happens only without Redis. That send is final: nothing retries it. */
export type QueuedEmail = { jobId: string } | { inline: EmailResult }

export interface EmailDlqEntry {
  id: string
  failureKind: EmailDLQData['failureKind']
  disposition: EmailDlqDisposition
}

export interface EmailDlqDrainResult {
  entries: EmailDlqEntry[]
  /** The whole parked queue, which can be more than one pass reads. */
  depth: number
}

// Digest notifications grouped by document → channel
export interface DigestEmailRequest {
  to: string
  recipient_name: string
  recipient_id: string
  recipient_avatar_url?: string
  frequency: DigestFrequency
  documents: DigestDocument[]
  period_end: string
  /** The email_queue rows this mail settles once the provider answers. */
  queue_ids?: string[]
  /** Per-document subset of `queue_ids`, so send-time doc stripping settles dropped rows as skipped. */
  queue_ids_by_doc?: Record<string, string[]>
  /** Frozen cap (`maxKb * 1024`) from enqueue time; absent on legacy pre-deploy jobs. */
  max_bytes?: number
}

export interface EmailGatewayHealth {
  queue_connected: boolean
  pending_jobs: number
  failed_jobs: number
}

export const BOUNCE_TYPES = ['hard', 'soft', 'complaint'] as const
export type BounceType = (typeof BOUNCE_TYPES)[number]

export interface EmailBounceEvent {
  email: string
  bounce_type: BounceType
  provider?: string
  reason?: string
}
