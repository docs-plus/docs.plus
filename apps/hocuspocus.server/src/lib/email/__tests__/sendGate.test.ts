/**
 * Pins send-time access/opt-out gates, SMTP-only permanent bounce recording,
 * and the fail-open hourly cap for new-document emails.
 */
import { describe, expect, it } from 'bun:test'

import type { EmailConfig } from '../../../config/email'
import type { DigestDocument, EmailJobData } from '../../../types/email.types'
import type { PadLinkRow } from '../../padLink'
import {
  allowNewDocumentNotification,
  NEW_DOC_RATE_KEY,
  NEW_DOC_RATE_LIMIT,
  type NewDocRateStore
} from '../newDocumentEmail'
import { EmailSendError } from '../providers/types'
import { applySendTimeGate, type SendTimeGateDeps, shouldRecordSmtpBounce } from '../queue'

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
