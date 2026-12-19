/**
 * Pins send-time access/opt-out gates, SMTP-only permanent bounce recording,
 * and the fail-open hourly cap for new-document emails.
 */
import { UnrecoverableError } from 'bullmq'
import { describe, expect, it } from 'bun:test'

import type { EmailConfig } from '../../../config/email'
import type { DigestDocument, EmailDLQData, EmailJobData } from '../../../types/email.types'
import type { PadLinkRow } from '../../padLink'
import { buildEmailMessage } from '../delivery'
import {
  allowNewDocumentNotification,
  NEW_DOC_RATE_KEY,
  NEW_DOC_RATE_LIMIT,
  type NewDocRateStore
} from '../newDocumentEmail'
import { type EmailMessage, EmailSendError } from '../providers/types'
import {
  applySendTimeGate,
  createWorkerEmailEnqueuer,
  processEmailJob,
  type SendTimeGateDeps,
  shouldRecordSmtpBounce
} from '../worker'

const READER = 'reader-uuid'
const OWNER = 'owner-uuid'

const padRow = (over: Partial<PadLinkRow> = {}): PadLinkRow => ({
  documentId: 'doc-public',
  slug: 'public-doc',
  title: 'Public doc',
  isPrivate: false,
  ownerId: OWNER,
  deletedAt: null,
  ...over
})

const digestDoc = (id: string, slug: string): DigestDocument => ({
  name: slug,
  slug,
  url: `https://docs.plus/${slug}`,
  workspace_id: id,
  channels: []
})

const makeDeps = (over: Partial<SendTimeGateDeps> = {}): SendTimeGateDeps => ({
  readRecipient: async () => ({
    deleted_at: null,
    notification_preferences: { email_enabled: true }
  }),
  readPadRows: async () => [padRow()],
  ...over
})

describe('applySendTimeGate', () => {
  it('skips all gates on generic jobs', async () => {
    const job: EmailJobData = {
      type: 'generic',
      payload: { to: ['admin@docs.plus'], subject: 'New', html: '<p>Hi</p>' },
      created_at: '2026-12-02T00:00:00.000Z'
    }
    const deps: SendTimeGateDeps = {
      readRecipient: async () => {
        throw new Error('must not check recipient for generic')
      },
      readPadRows: async () => {
        throw new Error('must not check pad rows for generic')
      }
    }
    expect(await applySendTimeGate(job, deps)).toEqual({ action: 'send', data: job })
  })

  it('skips notification when recipient is erased, opted out, or pad is restricted', async () => {
    const job: EmailJobData = {
      type: 'notification',
      payload: {
        queue_id: 'q-1',
        to: 'reader@docs.plus',
        recipient_name: 'Reader',
        recipient_id: READER,
        sender_name: 'Sender',
        notification_type: 'mention',
        message_preview: 'hi',
        document_id: 'doc-public'
      },
      created_at: '2026-12-02T00:00:00.000Z'
    }

    expect(
      await applySendTimeGate(
        job,
        makeDeps({
          readRecipient: async () => ({
            deleted_at: '2026-12-01T00:00:00Z',
            notification_preferences: { email_enabled: true }
          })
        })
      )
    ).toEqual({ action: 'skip', reason: 'Recipient erased or missing' })

    expect(
      await applySendTimeGate(
        job,
        makeDeps({
          readRecipient: async () => ({
            deleted_at: null,
            notification_preferences: { email_enabled: false }
          })
        })
      )
    ).toEqual({ action: 'skip', reason: 'Email disabled by user' })

    expect(
      await applySendTimeGate(
        job,
        makeDeps({
          readPadRows: async () => [padRow({ isPrivate: true })]
        })
      )
    ).toEqual({ action: 'skip', reason: 'Document not openable by the reader' })

    expect(
      await applySendTimeGate(
        job,
        makeDeps({
          readPadRows: async () => [padRow({ deletedAt: new Date() })]
        })
      )
    ).toEqual({ action: 'skip', reason: 'Document not openable by the reader' })

    expect(await applySendTimeGate(job, makeDeps())).toEqual({ action: 'send', data: job })
  })

  it('filters restricted digest documents and skips when none remain', async () => {
    const publicDoc = digestDoc('doc-public', 'public-doc')
    const privateDoc = digestDoc('doc-private', 'private-doc')
    const job: EmailJobData = {
      type: 'digest',
      payload: {
        to: 'reader@docs.plus',
        recipient_name: 'Reader',
        recipient_id: READER,
        frequency: 'daily',
        documents: [publicDoc, privateDoc],
        period_end: '2026-12-02T00:00:00.000Z',
        queue_ids: ['q-pub-1', 'q-priv-1', 'q-priv-2'],
        queue_ids_by_doc: {
          'doc-public': ['q-pub-1'],
          'doc-private': ['q-priv-1', 'q-priv-2']
        }
      },
      created_at: '2026-12-02T00:00:00.000Z'
    }

    const partial = await applySendTimeGate(
      job,
      makeDeps({
        readPadRows: async () => [
          padRow({ documentId: 'doc-public' }),
          padRow({ documentId: 'doc-private', slug: 'private-doc', isPrivate: true })
        ]
      })
    )
    expect(partial.action).toBe('send')
    if (partial.action === 'send' && partial.data.type === 'digest') {
      expect(partial.data.payload.documents).toEqual([publicDoc])
      expect(partial.data.payload.queue_ids).toEqual(['q-pub-1'])
      expect(partial.data.payload.queue_ids_by_doc).toEqual({ 'doc-public': ['q-pub-1'] })
      expect(partial.skippedQueueIds).toEqual(['q-priv-1', 'q-priv-2'])
    }

    const allBlocked = await applySendTimeGate(
      job,
      makeDeps({
        readPadRows: async () => [
          padRow({ documentId: 'doc-public', deletedAt: new Date() }),
          padRow({ documentId: 'doc-private', isPrivate: true })
        ]
      })
    )
    expect(allBlocked).toEqual({ action: 'skip', reason: 'No openable documents remaining' })
  })

  it('rethrows transient database errors so BullMQ retries', async () => {
    const job: EmailJobData = {
      type: 'notification',
      payload: {
        queue_id: 'q-1',
        to: 'reader@docs.plus',
        recipient_name: 'Reader',
        recipient_id: READER,
        sender_name: 'Sender',
        notification_type: 'mention',
        message_preview: 'hi',
        document_id: 'doc-public'
      },
      created_at: '2026-12-02T00:00:00.000Z'
    }

    await expect(
      applySendTimeGate(
        job,
        makeDeps({
          readRecipient: async () => {
            throw new Error('connection timeout')
          }
        })
      )
    ).rejects.toThrow('connection timeout')
  })

  it('reads recipient and pad rows concurrently rather than serially', async () => {
    const job: EmailJobData = {
      type: 'digest',
      payload: {
        to: 'reader@docs.plus',
        recipient_name: 'Reader',
        recipient_id: READER,
        frequency: 'daily',
        documents: [digestDoc('doc-public', 'public-doc')],
        period_end: '2026-12-02T00:00:00.000Z'
      },
      created_at: '2026-12-02T00:00:00.000Z'
    }

    let inFlight = 0
    let peakInFlight = 0
    const outcome = await applySendTimeGate(job, {
      readRecipient: async () => {
        inFlight++
        peakInFlight = Math.max(peakInFlight, inFlight)
        await Bun.sleep(10)
        inFlight--
        return { deleted_at: null, notification_preferences: { email_enabled: true } }
      },
      readPadRows: async () => {
        inFlight++
        peakInFlight = Math.max(peakInFlight, inFlight)
        await Bun.sleep(10)
        inFlight--
        return [padRow()]
      }
    })

    expect(outcome.action).toBe('send')
    expect(peakInFlight).toBe(2)
  })

  it('skips document-invite jobs when the document is trashed or the invite is cancelled, accepted, or expired', async () => {
    const now = new Date('2026-12-07T12:00:00.000Z')
    const inviteJob: EmailJobData = {
      type: 'document-invite',
      payload: {
        inviteId: 'inv-1',
        documentId: 'doc-invite',
        recipientEmail: 'guest@example.com',
        inviterName: 'Alice',
        documentTitle: 'Launch Plan',
        documentSlug: 'launch-plan',
        role: 'edit',
        isDirectGrant: false
      },
      created_at: '2026-12-07T11:55:00.000Z'
    }

    const activeInvite = {
      documentId: 'doc-invite',
      acceptedAt: null,
      revokedAt: null,
      expiresAt: new Date(now.getTime() + 86_400_000)
    }

    expect(
      await applySendTimeGate(
        inviteJob,
        makeDeps({
          readPadRows: async () => [],
          readEmailInvite: async () => activeInvite,
          now: () => now
        })
      )
    ).toEqual({ action: 'skip', reason: 'Document missing or trashed' })

    expect(
      await applySendTimeGate(
        inviteJob,
        makeDeps({
          readPadRows: async () => [padRow({ documentId: 'doc-invite', deletedAt: now })],
          readEmailInvite: async () => activeInvite,
          now: () => now
        })
      )
    ).toEqual({ action: 'skip', reason: 'Document missing or trashed' })

    expect(
      await applySendTimeGate(
        inviteJob,
        makeDeps({
          readPadRows: async () => [padRow({ documentId: 'doc-invite', isPrivate: true })],
          readEmailInvite: async () => ({ ...activeInvite, revokedAt: now }),
          now: () => now
        })
      )
    ).toEqual({ action: 'skip', reason: 'Invitation cancelled' })

    expect(
      await applySendTimeGate(
        inviteJob,
        makeDeps({
          readPadRows: async () => [padRow({ documentId: 'doc-invite', isPrivate: true })],
          readEmailInvite: async () => ({ ...activeInvite, acceptedAt: now }),
          now: () => now
        })
      )
    ).toEqual({ action: 'skip', reason: 'Invitation already accepted' })

    expect(
      await applySendTimeGate(
        inviteJob,
        makeDeps({
          readPadRows: async () => [padRow({ documentId: 'doc-invite', isPrivate: true })],
          readEmailInvite: async () => ({
            ...activeInvite,
            expiresAt: new Date(now.getTime() - 1000)
          }),
          now: () => now
        })
      )
    ).toEqual({ action: 'skip', reason: 'Invitation expired' })

    // Live Invite only document with an active invite proceeds.
    expect(
      await applySendTimeGate(
        inviteJob,
        makeDeps({
          readPadRows: async () => [padRow({ documentId: 'doc-invite', isPrivate: true })],
          readEmailInvite: async () => activeInvite,
          now: () => now
        })
      )
    ).toEqual({ action: 'send', data: inviteJob })
  })

  it('verifies recipient existence and live grant/ownership on direct-grant document-invite jobs without gating on chat email_enabled', async () => {
    const now = new Date('2026-12-07T12:00:00.000Z')
    const directJob: EmailJobData = {
      type: 'document-invite',
      payload: {
        recipientUserId: READER,
        documentId: 'doc-direct',
        recipientEmail: 'reader@example.com',
        inviterName: 'Alice',
        documentTitle: 'Launch Plan',
        documentSlug: 'launch-plan',
        role: 'edit',
        isDirectGrant: true
      },
      created_at: '2026-12-07T11:55:00.000Z'
    }

    // Active grant + email_enabled: false (chat default) still sends transactional share email.
    expect(
      await applySendTimeGate(
        directJob,
        makeDeps({
          readRecipient: async () => ({
            deleted_at: null,
            notification_preferences: { email_enabled: false }
          }),
          readPadRows: async () => [
            padRow({
              documentId: 'doc-direct',
              isPrivate: false,
              grants: [
                {
                  userId: READER,
                  role: 'edit',
                  revokedAt: null,
                  expiresAt: new Date(now.getTime() + 60_000)
                }
              ]
            })
          ],
          now: () => now
        })
      )
    ).toEqual({ action: 'send', data: directJob })

    // Revoked grant skips even on a public document.
    expect(
      await applySendTimeGate(
        directJob,
        makeDeps({
          readRecipient: async () => ({ deleted_at: null, notification_preferences: null }),
          readPadRows: async () => [
            padRow({
              documentId: 'doc-direct',
              isPrivate: false,
              grants: [{ userId: READER, role: 'edit', revokedAt: now, expiresAt: null }]
            })
          ],
          now: () => now
        })
      )
    ).toEqual({ action: 'skip', reason: 'Recipient access revoked' })

    // Expired grant skips.
    expect(
      await applySendTimeGate(
        directJob,
        makeDeps({
          readRecipient: async () => ({ deleted_at: null, notification_preferences: null }),
          readPadRows: async () => [
            padRow({
              documentId: 'doc-direct',
              isPrivate: true,
              grants: [{ userId: READER, role: 'edit', revokedAt: null, expiresAt: now }]
            })
          ],
          now: () => now
        })
      )
    ).toEqual({ action: 'skip', reason: 'Recipient access revoked' })

    // Erased recipient skips even with an active grant.
    expect(
      await applySendTimeGate(
        directJob,
        makeDeps({
          readRecipient: async () => ({
            deleted_at: '2026-12-07T11:59:00.000Z',
            notification_preferences: null
          }),
          readPadRows: async () => [
            padRow({
              documentId: 'doc-direct',
              isPrivate: true,
              grants: [{ userId: READER, role: 'edit', revokedAt: null, expiresAt: null }]
            })
          ],
          now: () => now
        })
      )
    ).toEqual({ action: 'skip', reason: 'Recipient erased or missing' })

    // DB lookup error rethrows so BullMQ retries fail-closed.
    await expect(
      applySendTimeGate(
        directJob,
        makeDeps({
          readRecipient: async () => {
            throw new Error('supabase down')
          },
          readPadRows: async () => [padRow({ documentId: 'doc-direct' })],
          now: () => now
        })
      )
    ).rejects.toThrow('supabase down')
  })

  it('gates access-request, ownership-transfer, and ownership-transfer-status jobs cleanly (#830, #834)', async () => {
    const now = new Date('2026-12-07T12:00:00.000Z')
    const reqJob: EmailJobData = {
      type: 'access-request',
      payload: {
        requestId: 'req-1',
        recipientUserId: OWNER,
        recipientEmail: 'owner@docs.plus',
        documentId: 'doc-public',
        documentTitle: 'Public doc',
        documentSlug: 'public-doc',
        requesterName: 'Bob',
        requestedRole: 'edit'
      },
      created_at: now.toISOString()
    }

    // Resolved access request skips.
    expect(
      await applySendTimeGate(
        reqJob,
        makeDeps({
          readAccessRequest: async () => ({ documentId: 'doc-public', status: 'approved' }),
          now: () => now
        })
      )
    ).toEqual({ action: 'skip', reason: 'Access request already resolved' })

    // Pending request for active owner proceeds.
    expect(
      await applySendTimeGate(
        reqJob,
        makeDeps({
          readAccessRequest: async () => ({ documentId: 'doc-public', status: 'pending' }),
          now: () => now
        })
      )
    ).toEqual({ action: 'send', data: reqJob })

    // Missing readAccessRequest fails closed instead of sending unverified requests.
    await expect(applySendTimeGate(reqJob, makeDeps({ now: () => now }))).rejects.toThrow(
      'Access request send-time lookup is not configured'
    )

    const transferJob: EmailJobData = {
      type: 'ownership-transfer',
      payload: {
        transferId: 'tr-1',
        documentId: 'doc-public',
        recipientEmail: 'target@docs.plus',
        fromOwnerName: 'Alice',
        documentTitle: 'Public doc',
        documentSlug: 'public-doc'
      },
      created_at: now.toISOString()
    }

    // Missing readOwnershipTransfer fails closed instead of sending unverified transfers.
    await expect(applySendTimeGate(transferJob, makeDeps({ now: () => now }))).rejects.toThrow(
      'Ownership transfer send-time lookup is not configured'
    )

    // Cancelled transfer skips.
    expect(
      await applySendTimeGate(
        transferJob,
        makeDeps({
          readOwnershipTransfer: async () => ({
            documentId: 'doc-public',
            acceptedAt: null,
            declinedAt: null,
            cancelledAt: now,
            expiresAt: new Date(now.getTime() + 86_400_000)
          }),
          now: () => now
        })
      )
    ).toEqual({ action: 'skip', reason: 'Ownership transfer no longer pending' })

    // Active transfer proceeds.
    expect(
      await applySendTimeGate(
        transferJob,
        makeDeps({
          readOwnershipTransfer: async () => ({
            documentId: 'doc-public',
            acceptedAt: null,
            declinedAt: null,
            cancelledAt: null,
            expiresAt: new Date(now.getTime() + 86_400_000)
          }),
          now: () => now
        })
      )
    ).toEqual({ action: 'send', data: transferJob })

    // Existing-user transfer with erased recipient skips at send time.
    const existingUserTransferJob: EmailJobData = {
      ...transferJob,
      payload: { ...transferJob.payload, recipientUserId: READER }
    }
    const activeTransferRow = {
      documentId: 'doc-public',
      acceptedAt: null,
      declinedAt: null,
      cancelledAt: null,
      expiresAt: new Date(now.getTime() + 86_400_000)
    }
    expect(
      await applySendTimeGate(
        existingUserTransferJob,
        makeDeps({
          readRecipient: async () => ({
            deleted_at: '2026-12-07T11:59:00.000Z',
            notification_preferences: null
          }),
          readOwnershipTransfer: async () => activeTransferRow,
          now: () => now
        })
      )
    ).toEqual({ action: 'skip', reason: 'Recipient erased or missing' })

    // Existing-user transfer with active recipient proceeds.
    expect(
      await applySendTimeGate(
        existingUserTransferJob,
        makeDeps({
          readOwnershipTransfer: async () => activeTransferRow,
          now: () => now
        })
      )
    ).toEqual({ action: 'send', data: existingUserTransferJob })

    // Cancelled status email still sends even if the document was trashed (e.g. auto-cancel on soft-delete).
    const cancelStatusJob: EmailJobData = {
      type: 'ownership-transfer-status',
      payload: {
        transferId: 'tr-1',
        documentId: 'doc-public',
        recipientEmail: 'target@docs.plus',
        documentTitle: 'Public doc',
        documentSlug: 'public-doc',
        status: 'cancelled',
        actorName: 'Alice'
      },
      created_at: now.toISOString()
    }
    expect(
      await applySendTimeGate(
        cancelStatusJob,
        makeDeps({
          readPadRows: async () => [padRow({ deletedAt: now })],
          now: () => now
        })
      )
    ).toEqual({ action: 'send', data: cancelStatusJob })

    // Accepted status email skips if document is trashed.
    const acceptStatusJob: EmailJobData = {
      ...cancelStatusJob,
      payload: { ...cancelStatusJob.payload, status: 'accepted' }
    }
    expect(
      await applySendTimeGate(
        acceptStatusJob,
        makeDeps({
          readPadRows: async () => [padRow({ deletedAt: now })],
          now: () => now
        })
      )
    ).toEqual({ action: 'skip', reason: 'Document missing or trashed' })
  })
})

describe('processEmailJob (send-time digest fit, dedupe, SMTP bounce & DLQ)', () => {
  const smtpReady: EmailConfig = {
    status: 'ready',
    from: 'notify@docs.plus',
    provider: { name: 'smtp', host: 'smtp.test', port: 587, secure: false },
    keyNamespace: 'docs.plus'
  }
  const resendReady: EmailConfig = {
    status: 'ready',
    from: 'notify@docs.plus',
    provider: { name: 'resend', apiKey: 're_test' },
    keyNamespace: 'docs.plus'
  }
  const UNSUB_SECRET = '0123456789abcdef0123456789abcdef'

  const makeSentLogPrisma = (existingMessageId: string | null = null) => {
    const created: Array<Record<string, unknown>> = []
    const prisma = {
      emailSentLog: {
        findUnique: async () => (existingMessageId ? { messageId: existingMessageId } : null),
        create: async (args: { data: Record<string, unknown> }) => {
          created.push(args.data)
          return args.data
        }
      },
      documentMetadata: {
        findMany: async () => []
      },
      documentEmailInvite: {
        findUnique: async () => null
      },
      documentAccessRequest: {
        findUnique: async () => null
      },
      documentOwnershipTransfer: {
        findUnique: async () => null
      }
    } as unknown as Parameters<typeof processEmailJob>[1]['prisma']
    return { prisma, created }
  }

  const heavyDigestDoc = (id: string, slug: string): DigestDocument => ({
    name: slug,
    slug,
    url: `https://docs.plus/${slug}`,
    workspace_id: id,
    channels: [
      {
        name: 'general',
        id: `ch-${id}`,
        url: `https://docs.plus/${slug}?chatroom=ch-${id}`,
        notifications: Array.from({ length: 4 }, (_, idx) => ({
          type: 'mention' as const,
          sender_name: `User ${idx}`,
          message_preview: `Message ${idx} in ${slug}: ${'detail '.repeat(35)}`,
          action_url: `https://docs.plus/${slug}?chatroom=ch-${id}`,
          created_at: new Date(Date.UTC(2026, 11, 2, idx, 0, 0)).toISOString()
        }))
      }
    ]
  })

  it('fits digest HTML after applySendTimeGate strips newly-Private docs and recomputes single-doc footer/List-ID', async () => {
    const publicDoc = heavyDigestDoc('doc-public', 'public-doc')
    const privateDoc = heavyDigestDoc('doc-private', 'private-doc')
    const jobData: EmailJobData = {
      type: 'digest',
      payload: {
        to: 'reader@docs.plus',
        recipient_name: 'Reader',
        recipient_id: READER,
        frequency: 'daily',
        documents: [publicDoc, privateDoc],
        period_end: '2026-12-02T12:00:00.000Z',
        queue_ids: ['q-pub', 'q-priv'],
        queue_ids_by_doc: { 'doc-public': ['q-pub'], 'doc-private': ['q-priv'] },
        max_bytes: 90 * 1024
      },
      created_at: '2026-12-02T12:00:00.000Z'
    }

    const delivered: EmailMessage[] = []
    const settled: Array<{ ids: readonly string[]; status: string }> = []
    const { prisma, created } = makeSentLogPrisma()

    const result = await processEmailJob(
      { id: 'digest-1', data: jobData, attemptsMade: 0 },
      {
        prisma,
        delivery: resendReady,
        readRecipient: async () => ({
          deleted_at: null,
          notification_preferences: { email_enabled: true }
        }),
        readPadRows: async () => [
          padRow({ documentId: 'doc-public', slug: 'public-doc' }),
          padRow({ documentId: 'doc-private', slug: 'private-doc', isPrivate: true })
        ],
        buildMessage: (data) =>
          buildEmailMessage(data, {
            from: resendReady.from,
            appUrl: 'https://docs.plus',
            unsubscribeSecret: UNSUB_SECRET,
            apiOrigin: 'https://api.docs.plus'
          }),
        deliver: async (msg) => {
          delivered.push(msg)
          return { messageId: 'msg-123' }
        },
        settleStatuses: async (ids, update) => {
          settled.push({ ids, status: update.status })
        }
      }
    )

    expect(result).toEqual({ success: true, message_id: 'msg-123' })
    expect(delivered).toHaveLength(1)
    expect(delivered[0]!.html).toContain('public-doc')
    expect(delivered[0]!.html).not.toContain('private-doc')
    // Single remaining doc gets single-doc List-ID and signed unfollow_doc footer link.
    expect(delivered[0]!.headers?.['List-ID']).toBe('"public-doc" <digest-doc-public.docs.plus>')
    expect(delivered[0]!.html).toContain('Unfollow doc')
    expect(created).toHaveLength(1)
    expect(settled).toEqual([
      { ids: ['q-pub'], status: 'sent' },
      { ids: ['q-priv'], status: 'skipped' }
    ])
  })

  it('skips rendering completely when applySendTimeGate rejects all docs', async () => {
    let buildCalls = 0
    const { prisma } = makeSentLogPrisma()
    const settled: Array<{ ids: readonly string[]; status: string }> = []

    const result = await processEmailJob(
      {
        id: 'digest-skip',
        data: {
          type: 'digest',
          payload: {
            to: 'reader@docs.plus',
            recipient_name: 'Reader',
            recipient_id: READER,
            frequency: 'daily',
            documents: [heavyDigestDoc('doc-private', 'private-doc')],
            period_end: '2026-12-02T12:00:00.000Z',
            queue_ids: ['q-priv'],
            max_bytes: 90 * 1024
          },
          created_at: '2026-12-02T12:00:00.000Z'
        },
        attemptsMade: 0
      },
      {
        prisma,
        delivery: resendReady,
        readRecipient: async () => ({
          deleted_at: null,
          notification_preferences: { email_enabled: true }
        }),
        readPadRows: async () => [padRow({ documentId: 'doc-private', isPrivate: true })],
        buildMessage: (data) => {
          buildCalls++
          return buildEmailMessage(data, { from: resendReady.from, appUrl: 'https://docs.plus' })
        },
        deliver: async () => {
          throw new Error('must not deliver skipped digest')
        },
        settleStatuses: async (ids, update) => {
          settled.push({ ids, status: update.status })
        }
      }
    )

    expect(result).toEqual({
      success: false,
      skipped: true,
      error: 'No openable documents remaining'
    })
    expect(buildCalls).toBe(0)
    expect(settled).toEqual([{ ids: ['q-priv'], status: 'skipped' }])
  })

  it('skips cancelled, accepted, expired, or trashed document-invite jobs in processEmailJob', async () => {
    const now = new Date('2026-12-07T12:00:00.000Z')
    const jobData: EmailJobData = {
      type: 'document-invite',
      payload: {
        inviteId: 'inv-skip-1',
        documentId: 'doc-invite',
        recipientEmail: 'guest@example.com',
        inviterName: 'Alice',
        documentTitle: 'Launch Plan',
        documentSlug: 'launch-plan',
        role: 'edit',
        isDirectGrant: false
      },
      created_at: '2026-12-07T11:55:00.000Z'
    }

    const cases = [
      {
        name: 'trashed',
        doc: padRow({ documentId: 'doc-invite', deletedAt: now }),
        invite: {
          documentId: 'doc-invite',
          acceptedAt: null,
          revokedAt: null,
          expiresAt: new Date(now.getTime() + 86_400_000)
        },
        reason: 'Document missing or trashed'
      },
      {
        name: 'cancelled',
        doc: padRow({ documentId: 'doc-invite', isPrivate: true }),
        invite: {
          documentId: 'doc-invite',
          acceptedAt: null,
          revokedAt: now,
          expiresAt: new Date(now.getTime() + 86_400_000)
        },
        reason: 'Invitation cancelled'
      },
      {
        name: 'accepted',
        doc: padRow({ documentId: 'doc-invite', isPrivate: true }),
        invite: {
          documentId: 'doc-invite',
          acceptedAt: now,
          revokedAt: null,
          expiresAt: new Date(now.getTime() + 86_400_000)
        },
        reason: 'Invitation already accepted'
      },
      {
        name: 'expired',
        doc: padRow({ documentId: 'doc-invite', isPrivate: true }),
        invite: {
          documentId: 'doc-invite',
          acceptedAt: null,
          revokedAt: null,
          expiresAt: new Date(now.getTime() - 1000)
        },
        reason: 'Invitation expired'
      }
    ]

    for (const c of cases) {
      let buildCalls = 0
      let deliverCalls = 0
      const capturedSelects: Array<Record<string, unknown>> = []
      const prisma = {
        emailSentLog: {
          findUnique: async () => null,
          create: async (args: { data: Record<string, unknown> }) => args.data
        },
        documentMetadata: {
          findMany: async (args: { select: Record<string, unknown> }) => {
            capturedSelects.push(args.select)
            return [c.doc]
          }
        },
        documentEmailInvite: {
          findUnique: async () => c.invite
        },
        documentAccessRequest: {
          findUnique: async () => null
        },
        documentOwnershipTransfer: {
          findUnique: async () => null
        }
      } as unknown as Parameters<typeof processEmailJob>[1]['prisma']

      const result = await processEmailJob(
        { id: `invite-${c.name}`, data: jobData, attemptsMade: 0 },
        {
          prisma,
          delivery: resendReady,
          now: () => now,
          buildMessage: () => {
            buildCalls += 1
            throw new Error('must not render skipped document-invite')
          },
          deliver: async () => {
            deliverCalls += 1
            throw new Error('must not deliver skipped document-invite')
          },
          settleStatuses: async () => {}
        }
      )

      expect(result).toEqual({ success: false, skipped: true, error: c.reason })
      expect(buildCalls).toBe(0)
      expect(deliverCalls).toBe(0)
      expect(capturedSelects[0]).not.toHaveProperty('cardData')
      expect(capturedSelects[0]).not.toHaveProperty('headBytes')
    }
  })

  it('skips re-fitting legacy digest jobs with max_bytes === undefined and shrinks when max_bytes is set', () => {
    const oversizedDoc = heavyDigestDoc('doc-big', 'big-doc')
    const basePayload = {
      to: 'reader@docs.plus',
      recipient_name: 'Reader',
      recipient_id: READER,
      frequency: 'daily' as const,
      documents: [oversizedDoc],
      period_end: '2026-12-02T12:00:00.000Z'
    }
    const legacyMsg = buildEmailMessage(
      { type: 'digest', payload: basePayload, created_at: '2026-12-02T12:00:00.000Z' },
      { from: resendReady.from, appUrl: 'https://docs.plus' }
    )
    const capBytes = Buffer.byteLength(legacyMsg.html, 'utf8') - 500
    const fittedMsg = buildEmailMessage(
      {
        type: 'digest',
        payload: { ...basePayload, max_bytes: capBytes },
        created_at: '2026-12-02T12:00:00.000Z'
      },
      { from: resendReady.from, appUrl: 'https://docs.plus' }
    )

    expect(legacyMsg.html).toContain('Message 0 in big-doc')
    expect(Buffer.byteLength(fittedMsg.html, 'utf8')).toBeLessThanOrEqual(capBytes)
    expect(fittedMsg.html).not.toContain('Message 0 in big-doc')
  })

  it('settles EmailSentLog-deduped retries without resending', async () => {
    const { prisma } = makeSentLogPrisma('orig-msg-99')
    const settled: Array<{ ids: readonly string[]; status: string }> = []
    let deliverCalls = 0

    const result = await processEmailJob(
      {
        id: 'email-q-1',
        data: {
          type: 'notification',
          payload: {
            queue_id: 'q-1',
            to: 'reader@docs.plus',
            recipient_name: 'Reader',
            recipient_id: READER,
            sender_name: 'Sender',
            notification_type: 'mention',
            message_preview: 'hi',
            document_id: 'doc-public'
          },
          created_at: '2026-12-02T00:00:00.000Z'
        },
        attemptsMade: 1
      },
      {
        prisma,
        delivery: resendReady,
        deliver: async () => {
          deliverCalls++
          return { messageId: 'should-not-happen' }
        },
        settleStatuses: async (ids, update) => {
          settled.push({ ids, status: update.status })
        }
      }
    )

    expect(result).toEqual({ success: true, message_id: 'orig-msg-99', deduplicated: true })
    expect(deliverCalls).toBe(0)
    expect(settled).toEqual([{ ids: ['q-1'], status: 'sent' }])
  })

  it('re-partitions digest rows on EmailSentLog retry so dropped private/trashed docs settle skipped, never sent', async () => {
    const publicDoc = heavyDigestDoc('doc-public', 'public-doc')
    const privateDoc = heavyDigestDoc('doc-private', 'private-doc')
    const jobData: EmailJobData = {
      type: 'digest',
      payload: {
        to: 'reader@docs.plus',
        recipient_name: 'Reader',
        recipient_id: READER,
        frequency: 'daily',
        documents: [publicDoc, privateDoc],
        period_end: '2026-12-02T12:00:00.000Z',
        queue_ids: ['q-pub', 'q-priv-1', 'q-priv-2'],
        queue_ids_by_doc: {
          'doc-public': ['q-pub'],
          'doc-private': ['q-priv-1', 'q-priv-2']
        }
      },
      created_at: '2026-12-02T12:00:00.000Z'
    }

    let recordedMessageId: string | null = null
    const prisma = {
      emailSentLog: {
        findUnique: async () => (recordedMessageId ? { messageId: recordedMessageId } : null),
        create: async (args: { data: { messageId: string } }) => {
          recordedMessageId = args.data.messageId
          return args.data
        }
      },
      documentMetadata: {
        findMany: async () => []
      },
      documentEmailInvite: {
        findUnique: async () => null
      },
      documentAccessRequest: {
        findUnique: async () => null
      },
      documentOwnershipTransfer: {
        findUnique: async () => null
      }
    } as unknown as Parameters<typeof processEmailJob>[1]['prisma']

    let deliverCalls = 0
    let failFirstSkipSettle = true
    const settledOnRetry: Array<{ ids: readonly string[]; status: string }> = []
    const sharedDeps = {
      prisma,
      delivery: resendReady,
      readRecipient: async () => ({
        deleted_at: null,
        notification_preferences: { email_enabled: true }
      }),
      readPadRows: async () => [
        padRow({ documentId: 'doc-public', slug: 'public-doc' }),
        padRow({ documentId: 'doc-private', slug: 'private-doc', isPrivate: true })
      ],
      buildMessage: (data: EmailJobData) =>
        buildEmailMessage(data, { from: resendReady.from, appUrl: 'https://docs.plus' }),
      deliver: async () => {
        deliverCalls++
        return { messageId: 'msg-partial-1' }
      }
    }

    // Attempt 1 delivers only publicDoc, writes EmailSentLog, then fails transiently settling skipped rows.
    await expect(
      processEmailJob(
        { id: 'digest-partial-retry', data: jobData, attemptsMade: 0 },
        {
          ...sharedDeps,
          settleStatuses: async (_ids, update) => {
            if (update.status === 'skipped' && failFirstSkipSettle) {
              failFirstSkipSettle = false
              throw new Error('transient supabase error')
            }
          }
        }
      )
    ).rejects.toThrow('transient supabase error')
    expect(deliverCalls).toBe(1)

    // Attempt 2 hits EmailSentLog dedupe and must still settle privateDoc rows as 'skipped', never 'sent'.
    const retryResult = await processEmailJob(
      { id: 'digest-partial-retry', data: jobData, attemptsMade: 1 },
      {
        ...sharedDeps,
        settleStatuses: async (ids, update) => {
          settledOnRetry.push({ ids, status: update.status })
        }
      }
    )

    expect(retryResult).toEqual({
      success: true,
      message_id: 'msg-partial-1',
      deduplicated: true
    })
    expect(deliverCalls).toBe(1)
    expect(settledOnRetry).toEqual([
      { ids: ['q-pub'], status: 'sent' },
      { ids: ['q-priv-1', 'q-priv-2'], status: 'skipped' }
    ])
  })

  it('records synchronous SMTP permanent bounce and moves to DLQ, but never for Resend', async () => {
    const jobData: EmailJobData = {
      type: 'notification',
      payload: {
        queue_id: 'q-bounce',
        to: 'bad@example.com',
        recipient_name: 'Bad',
        recipient_id: READER,
        sender_name: 'Sender',
        notification_type: 'mention',
        message_preview: 'hi',
        document_id: 'doc-public'
      },
      created_at: '2026-12-02T00:00:00.000Z'
    }

    const smtpBounces: string[] = []
    const smtpDlq: EmailDLQData[] = []
    await expect(
      processEmailJob(
        { id: 'email-bounce-1', data: jobData, attemptsMade: 0 },
        {
          prisma: makeSentLogPrisma().prisma,
          delivery: smtpReady,
          readRecipient: async () => ({
            deleted_at: null,
            notification_preferences: { email_enabled: true }
          }),
          readPadRows: async () => [padRow()],
          deliver: async () => {
            throw new EmailSendError('permanent', 'EENVELOPE', '550 5.1.1 user unknown')
          },
          recordBounce: async (event) => {
            smtpBounces.push(event.email)
            return 'bounce-1'
          },
          moveToDlq: async (dlqData) => {
            smtpDlq.push(dlqData)
          }
        }
      )
    ).rejects.toBeInstanceOf(UnrecoverableError)
    expect(smtpBounces).toEqual(['bad@example.com'])
    expect(smtpDlq).toHaveLength(1)
    expect(smtpDlq[0]?.failureKind).toBe('permanent')

    const resendBounces: string[] = []
    const resendDlq: EmailDLQData[] = []
    await expect(
      processEmailJob(
        { id: 'email-bounce-2', data: jobData, attemptsMade: 0 },
        {
          prisma: makeSentLogPrisma().prisma,
          delivery: resendReady,
          readRecipient: async () => ({
            deleted_at: null,
            notification_preferences: { email_enabled: true }
          }),
          readPadRows: async () => [padRow()],
          deliver: async () => {
            throw new EmailSendError('permanent', 'validation_error', 'invalid recipient')
          },
          recordBounce: async (event) => {
            resendBounces.push(event.email)
            return 'bounce-2'
          },
          moveToDlq: async (dlqData) => {
            resendDlq.push(dlqData)
          }
        }
      )
    ).rejects.toBeInstanceOf(UnrecoverableError)
    expect(resendBounces).toEqual([])
    expect(resendDlq).toHaveLength(1)
  })
})

describe('shouldRecordSmtpBounce', () => {
  const smtpReady: EmailConfig = {
    status: 'ready',
    from: 'notify@docs.plus',
    provider: { name: 'smtp', host: 'smtp.test', port: 587, secure: false },
    keyNamespace: 'docs.plus'
  }
  const resendReady: EmailConfig = {
    status: 'ready',
    from: 'notify@docs.plus',
    provider: { name: 'resend', apiKey: 're_test' },
    keyNamespace: 'docs.plus'
  }

  it('returns true only for permanent SMTP errors', () => {
    const permanent = new EmailSendError('permanent', 'EENVELOPE', '550 5.1.1 user unknown')
    const transient = new EmailSendError('transient', 'ETIMEDOUT', '451 try later')
    const operator = new EmailSendError('operator', 'EAUTH', '535 bad creds')

    expect(shouldRecordSmtpBounce(permanent, smtpReady)).toBe(true)
    expect(shouldRecordSmtpBounce(transient, smtpReady)).toBe(false)
    expect(shouldRecordSmtpBounce(operator, smtpReady)).toBe(false)
    expect(shouldRecordSmtpBounce(permanent, resendReady)).toBe(false)
    expect(shouldRecordSmtpBounce(new Error('550 5.1.1'), smtpReady)).toBe(false)
  })
})

describe('allowNewDocumentNotification', () => {
  it('enforces the 20/hour cap via atomic Lua eval with a 1-hour expiry', async () => {
    let count = 0
    const calls: Array<{ numkeys: number; args: (string | number)[] }> = []
    const store: NewDocRateStore = {
      eval: async (script, numkeys, ...args) => {
        expect(script).toContain("redis.call('INCR', KEYS[1])")
        expect(script).toContain("redis.call('EXPIRE', KEYS[1], ARGV[1])")
        calls.push({ numkeys, args })
        return ++count
      }
    }

    for (let i = 0; i < NEW_DOC_RATE_LIMIT; i++) {
      expect(await allowNewDocumentNotification(store)).toBe(true)
    }
    expect(calls[0]).toEqual({ numkeys: 1, args: [NEW_DOC_RATE_KEY, 3600] })
    expect(await allowNewDocumentNotification(store)).toBe(false)
  })

  it('fails open when Redis is absent, errors, or times out', async () => {
    expect(await allowNewDocumentNotification(null)).toBe(true)

    const failing: NewDocRateStore = {
      eval: async () => {
        throw new Error('Redis down')
      }
    }
    expect(await allowNewDocumentNotification(failing)).toBe(true)

    const hanging: NewDocRateStore = {
      eval: () => new Promise<number>(() => {})
    }
    expect(await allowNewDocumentNotification(hanging, 20)).toBe(true)
  })
})

describe('createWorkerEmailEnqueuer (no-Redis worker inline gate + dedupe)', () => {
  const sampleJob: EmailJobData = {
    type: 'generic',
    payload: { to: ['reader@docs.plus'], subject: 'Hi', html: '<p>Hi</p>' },
    created_at: '2026-12-07T12:00:00.000Z'
  }
  const stubPrisma = {
    emailSentLog: { findUnique: async () => null, create: async () => ({}) },
    documentMetadata: { findMany: async () => [] },
    documentEmailInvite: { findUnique: async () => null },
    documentAccessRequest: { findUnique: async () => null },
    documentOwnershipTransfer: { findUnique: async () => null }
  } as unknown as Parameters<typeof createWorkerEmailEnqueuer>[0]['prisma']

  it('delegates to BullMQ enqueue when the email queue is configured', async () => {
    const enqueued: Array<{ data: EmailJobData; jobId?: string }> = []
    let processCalls = 0
    const enqueueFn = createWorkerEmailEnqueuer({
      prisma: stubPrisma,
      getQueue: () => ({}) as NonNullable<ReturnType<typeof import('../queue').getEmailQueue>>,
      enqueue: async (data, jobId) => {
        enqueued.push({ data, jobId })
        return { jobId: jobId ?? 'bull-1' }
      },
      processJob: async () => {
        processCalls++
        return { success: true }
      }
    })

    const result = await enqueueFn(sampleJob, 'job-42')
    expect(result).toEqual({ jobId: 'job-42' })
    expect(enqueued).toEqual([{ data: sampleJob, jobId: 'job-42' }])
    expect(processCalls).toBe(0)
  })

  it('runs processEmailJob inline when Redis is absent and masks thrown UnrecoverableError emails', async () => {
    const seenJobIds: Array<string | undefined> = []
    const inlineOk = createWorkerEmailEnqueuer({
      prisma: stubPrisma,
      getQueue: () => null,
      enqueue: async () => {
        throw new Error('must not call BullMQ enqueue without Redis')
      },
      processJob: async (job) => {
        seenJobIds.push(job.id)
        return { success: true, message_id: 'inline-msg-1' }
      }
    })

    expect(await inlineOk(sampleJob, 'inline-job-1')).toEqual({
      inline: { success: true, message_id: 'inline-msg-1' }
    })
    expect(seenJobIds).toEqual(['inline-job-1'])

    const inlineFail = createWorkerEmailEnqueuer({
      prisma: stubPrisma,
      getQueue: () => null,
      processJob: async () => {
        throw new UnrecoverableError('550 5.1.1 rejected reader@docs.plus')
      }
    })

    const failed = await inlineFail(sampleJob)
    expect('inline' in failed).toBe(true)
    if (!('inline' in failed)) throw new Error('expected inline result')
    expect(failed.inline.success).toBe(false)
    expect(failed.inline.error).not.toContain('reader@docs.plus')
    expect(failed.inline.error).toContain('550 5.1.1 rejected')
  })
})
