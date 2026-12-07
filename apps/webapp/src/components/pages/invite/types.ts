import type { DocumentEffectiveRole, DocumentGrantRole } from '@utils/documentAccessPolicy'

export type InviteKind = 'link' | 'email'

export interface InvitePreviewData {
  kind: InviteKind
  documentId: string
  slug: string
  title: string
  role: DocumentGrantRole
  inviterName: string
  expiresAt: string
  email?: string
  note?: string | null
  emailMismatch?: boolean
  allowMismatchClaim?: boolean
}

export interface InviteRedeemData {
  status: 'granted' | 'already-granted' | 'email-mismatch'
  documentId: string
  slug: string
  role: DocumentEffectiveRole
  invitedEmail?: string
  currentEmail?: string
  allowMismatchClaim?: boolean
}

export type InvitePreviewOutcome =
  | { kind: 'ok'; data: InvitePreviewData }
  | { kind: 'invalid' }
  | { kind: 'rate-limited' }
  | { kind: 'unavailable' }

export type InviteRedeemOutcome =
  | { kind: 'ok'; data: InviteRedeemData }
  | { kind: 'invalid' }
  | { kind: 'document-unavailable' }
  | { kind: 'email-mismatch-forbidden' }
  | { kind: 'unauthorized' }
  | { kind: 'error'; message: string }

export type InviteView =
  | { kind: 'loading' }
  | { kind: 'ready'; preview: InvitePreviewData }
  | { kind: 'invalid' }
  | { kind: 'document-unavailable' }
  | { kind: 'unavailable'; rateLimited?: boolean }
