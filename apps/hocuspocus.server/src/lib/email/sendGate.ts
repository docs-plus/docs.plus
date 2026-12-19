/**
 * Send-time privacy, access, and opt-out gate for outbound email jobs.
 * Worker-only helper imported by `worker.ts` (never by `rest-api` or `queue.ts`).
 */

import type { EmailJobData } from '../../types/email.types'
import { activeGrantRole } from '../documentAccess'
import { openableSlug, type PadLinkRow } from '../padLink'
import { gateDigestAtSendTime } from './digest'
import {
  checkRecipientEmailEnabled,
  DOC_NOT_OPENABLE_REASON,
  type SendTimeRecipient
} from './digestModel'

export interface SendTimeEmailInvite {
  documentId: string
  acceptedAt: Date | null
  revokedAt: Date | null
  expiresAt: Date
}

export interface SendTimeAccessRequest {
  documentId: string
  status: 'pending' | 'approved' | 'declined'
}

export interface SendTimeOwnershipTransfer {
  documentId: string
  acceptedAt: Date | null
  declinedAt: Date | null
  cancelledAt: Date | null
  expiresAt: Date
}

export interface SendTimeGateDeps {
  readRecipient: (userId: string) => Promise<SendTimeRecipient | null>
  readPadRows: (documentIds: string[]) => Promise<PadLinkRow[]>
  readEmailInvite?: (inviteId: string) => Promise<SendTimeEmailInvite | null>
  readAccessRequest?: (requestId: string) => Promise<SendTimeAccessRequest | null>
  readOwnershipTransfer?: (transferId: string) => Promise<SendTimeOwnershipTransfer | null>
  now?: () => Date
}

export type SendTimeGateOutcome =
  | { action: 'send'; data: EmailJobData; skippedQueueIds?: string[] }
  | { action: 'skip'; reason: string }

const SKIP_DOC_MISSING: SendTimeGateOutcome = {
  action: 'skip',
  reason: 'Document missing or trashed'
}

const SKIP_RECIPIENT_ERASED: SendTimeGateOutcome = {
  action: 'skip',
  reason: 'Recipient erased or missing'
}

const findLivePad = (rows: readonly PadLinkRow[], documentId: string): PadLinkRow | null => {
  const doc = rows.find((row) => row.documentId === documentId)
  return doc && doc.deletedAt === null ? doc : null
}

const isActiveRecipient = (recipient: SendTimeRecipient | null | undefined): boolean =>
  Boolean(recipient && recipient.deleted_at === null)

const readOptionalRecipient = (
  userId: string | undefined,
  deps: SendTimeGateDeps
): Promise<SendTimeRecipient | null | undefined> =>
  userId ? deps.readRecipient(userId) : Promise.resolve(undefined)

const hasActiveDocumentGrant = (
  doc: PadLinkRow,
  userId: string,
  now: Date,
  requiredRole?: 'full'
): boolean =>
  Boolean(
    doc.grants?.some((grant) => {
      if (grant.userId !== userId) return false
      const role = activeGrantRole(
        {
          role: grant.role ?? 'view',
          revokedAt: grant.revokedAt,
          expiresAt: grant.expiresAt
        },
        now
      )
      return requiredRole ? role === requiredRole : role !== null
    })
  )

const requireLivePadAndRecipient = (
  rows: readonly PadLinkRow[],
  documentId: string,
  recipient: SendTimeRecipient | null | undefined,
  checkRecipient: boolean
): { doc: PadLinkRow } | { skip: SendTimeGateOutcome } => {
  const doc = findLivePad(rows, documentId)
  if (!doc) return { skip: SKIP_DOC_MISSING }
  if (checkRecipient && !isActiveRecipient(recipient)) return { skip: SKIP_RECIPIENT_ERASED }
  return { doc }
}

/**
 * Re-checks document access and recipient opt-out concurrently at send time.
 * Delegates Change digest gating and `email_queue` row partitioning to `./digest.ts`.
 * Lookup errors throw so BullMQ retries on transient database outages.
 */
export async function applySendTimeGate(
  data: EmailJobData,
  deps: SendTimeGateDeps
): Promise<SendTimeGateOutcome> {
  const readNow = () => deps.now?.() ?? new Date()

  switch (data.type) {
    case 'generic':
      return { action: 'send', data }

    case 'digest': {
      const result = await gateDigestAtSendTime(data.payload, deps)
      if (result.action === 'skip') return result
      return {
        action: 'send',
        data: result.payload === data.payload ? data : { ...data, payload: result.payload },
        ...(result.skippedQueueIds ? { skippedQueueIds: result.skippedQueueIds } : {})
      }
    }

    case 'document-invite': {
      const now = readNow()
      const { documentId, inviteId, isDirectGrant, recipientUserId } = data.payload
      const readEmailInvite = deps.readEmailInvite
      if (inviteId && !readEmailInvite) {
        throw new Error('Email invite send-time lookup is not configured')
      }
      const checkDirectRecipient = Boolean(isDirectGrant && recipientUserId)
      const [rows, invite, recipient] = await Promise.all([
        documentId ? deps.readPadRows([documentId]) : Promise.resolve<PadLinkRow[]>([]),
        inviteId && readEmailInvite
          ? readEmailInvite(inviteId)
          : Promise.resolve<SendTimeEmailInvite | null | undefined>(undefined),
        readOptionalRecipient(checkDirectRecipient ? recipientUserId : undefined, deps)
      ])

      const guard = requireLivePadAndRecipient(rows, documentId, recipient, checkDirectRecipient)
      if ('skip' in guard) return guard.skip

      // Transactional share notice: skips email_enabled, but still requires an active recipient and grant.
      if (
        checkDirectRecipient &&
        recipientUserId &&
        guard.doc.ownerId !== recipientUserId &&
        !hasActiveDocumentGrant(guard.doc, recipientUserId, now)
      ) {
        return { action: 'skip', reason: 'Recipient access revoked' }
      }

      if (inviteId) {
        if (!invite || invite.documentId !== documentId) {
          return { action: 'skip', reason: 'Invitation not found' }
        }
        if (invite.revokedAt !== null) return { action: 'skip', reason: 'Invitation cancelled' }
        if (invite.acceptedAt !== null) {
          return { action: 'skip', reason: 'Invitation already accepted' }
        }
        if (invite.expiresAt.getTime() <= now.getTime()) {
          return { action: 'skip', reason: 'Invitation expired' }
        }
      }

      return { action: 'send', data }
    }

    case 'access-request': {
      const now = readNow()
      const { documentId, requestId, recipientUserId } = data.payload
      if (!deps.readAccessRequest) {
        throw new Error('Access request send-time lookup is not configured')
      }
      const [rows, reqRow, recipient] = await Promise.all([
        deps.readPadRows([documentId]),
        deps.readAccessRequest(requestId),
        deps.readRecipient(recipientUserId)
      ])
      const guard = requireLivePadAndRecipient(rows, documentId, recipient, true)
      if ('skip' in guard) return guard.skip
      if (
        guard.doc.ownerId !== recipientUserId &&
        !hasActiveDocumentGrant(guard.doc, recipientUserId, now, 'full')
      ) {
        return { action: 'skip', reason: 'Recipient is no longer a document manager' }
      }
      if (!reqRow || reqRow.documentId !== documentId || reqRow.status !== 'pending') {
        return { action: 'skip', reason: 'Access request already resolved' }
      }
      return { action: 'send', data }
    }

    case 'access-request-outcome': {
      const now = readNow()
      const { documentId, recipientUserId, outcome } = data.payload
      const [rows, recipient] = await Promise.all([
        deps.readPadRows([documentId]),
        deps.readRecipient(recipientUserId)
      ])
      const guard = requireLivePadAndRecipient(rows, documentId, recipient, true)
      if ('skip' in guard) return guard.skip
      if (
        outcome === 'approved' &&
        guard.doc.ownerId !== recipientUserId &&
        !hasActiveDocumentGrant(guard.doc, recipientUserId, now)
      ) {
        return { action: 'skip', reason: 'Approved access already revoked' }
      }
      return { action: 'send', data }
    }

    case 'ownership-transfer': {
      const now = readNow()
      const { documentId, transferId, recipientUserId } = data.payload
      if (!deps.readOwnershipTransfer) {
        throw new Error('Ownership transfer send-time lookup is not configured')
      }
      const [rows, transfer, recipient] = await Promise.all([
        deps.readPadRows([documentId]),
        deps.readOwnershipTransfer(transferId),
        readOptionalRecipient(recipientUserId, deps)
      ])
      const guard = requireLivePadAndRecipient(
        rows,
        documentId,
        recipient,
        Boolean(recipientUserId)
      )
      if ('skip' in guard) return guard.skip
      if (!transfer || transfer.documentId !== documentId) {
        return { action: 'skip', reason: 'Ownership transfer not found' }
      }
      if (
        transfer.acceptedAt !== null ||
        transfer.declinedAt !== null ||
        transfer.cancelledAt !== null
      ) {
        return { action: 'skip', reason: 'Ownership transfer no longer pending' }
      }
      if (transfer.expiresAt.getTime() <= now.getTime()) {
        return { action: 'skip', reason: 'Ownership transfer expired' }
      }
      return { action: 'send', data }
    }

    case 'ownership-transfer-status': {
      const { documentId, recipientUserId, status } = data.payload
      const [rows, recipient] = await Promise.all([
        deps.readPadRows([documentId]),
        readOptionalRecipient(recipientUserId, deps)
      ])
      if (recipientUserId && !isActiveRecipient(recipient)) return SKIP_RECIPIENT_ERASED
      // Cancelled transfers may be triggered by soft-deleting the doc, so allow sending cancelled notices.
      if (status !== 'cancelled' && !findLivePad(rows, documentId)) return SKIP_DOC_MISSING
      return { action: 'send', data }
    }

    case 'notification': {
      const recipientId = data.payload.recipient_id
      const docIds = data.payload.document_id ? [data.payload.document_id] : []

      const [recipient, rows] = await Promise.all([
        readOptionalRecipient(recipientId, deps),
        docIds.length > 0 ? deps.readPadRows(docIds) : Promise.resolve<PadLinkRow[]>([])
      ])

      if (recipient !== undefined) {
        const skipReason = checkRecipientEmailEnabled(recipient)
        if (skipReason) return { action: 'skip', reason: skipReason }
      }

      if (docIds.length > 0 && !openableSlug(rows[0] ?? null, recipientId, deps.now?.())) {
        return { action: 'skip', reason: DOC_NOT_OPENABLE_REASON }
      }
      return { action: 'send', data }
    }

    default: {
      const _exhaustive: never = data
      return _exhaustive
    }
  }
}
