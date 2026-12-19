import { describe, expect, test } from 'bun:test'

import {
  verifyEmailInviteToken,
  verifyOwnershipTransferToken
} from '../../../modules/document-sharing/domain/inviteTokens'
import type { EmailDLQData, EmailJobData } from '../../../types/email.types'
import { buildEmailMessage, emailJobRecipients } from '../delivery'
import { summarizeEmailDlqJob } from '../dlq'
import { EmailSendError } from '../providers/types'

const INVITE_SECRET = 'worker-signing-test-secret-at-least-32-chars'
const INVITE_ID = '9f8d7c6b-5a4e-4321-8765-43210fedcba9'

const pendingInviteJob = (): EmailJobData => ({
  type: 'document-invite',
  created_at: '2026-12-07T10:00:00.000Z',
  payload: {
    inviteId: INVITE_ID,
    documentId: 'DocLaunchPlan123456',
    recipientEmail: 'invitee@example.com',
    inviterName: 'Alice',
    documentTitle: 'Q4 Launch Plan',
    documentSlug: 'q4-launch-plan',
    role: 'edit',
    note: 'Please review the timeline.',
    isDirectGrant: false
  }
})

describe('document-invite worker signing & DLQ masking', () => {
  test('job payload carries zero raw dpe_ token and worker derives valid HMAC URL at render time', () => {
    const job = pendingInviteJob()
    expect(JSON.stringify(job)).not.toContain('dpe_')

    const message = buildEmailMessage(job, {
      from: 'docs.plus <notifications@docs.plus>',
      appUrl: 'https://docs.plus',
      supabaseUrl: 'https://supabase.example',
      replyTo: undefined,
      inviteLinkSecret: INVITE_SECRET
    })

    expect(message.to).toEqual(['invitee@example.com'])
    expect(message.subject).toContain('Alice')
    expect(message.subject).toContain('Q4 Launch Plan')

    const match = message.html.match(/https:\/\/docs\.plus\/invite#(dpe_[A-Za-z0-9_.-]+)/)
    expect(match).not.toBeNull()
    expect(verifyEmailInviteToken(match![1], INVITE_SECRET)).toBe(INVITE_ID)
    expect(message.text).toContain(`https://docs.plus/invite#${match![1]}`)
    expect(message.text).toContain('Please review the timeline.')
  })

  test('direct-grant invite email opens the pad URL without requiring an invite secret', () => {
    const job: EmailJobData = {
      type: 'document-invite',
      created_at: '2026-12-07T10:00:00.000Z',
      payload: {
        documentId: 'DocTeamHandbook1234',
        recipientEmail: 'member@example.com',
        inviterName: 'Bob',
        documentTitle: 'Team Handbook',
        documentSlug: 'team-handbook',
        role: 'comment',
        isDirectGrant: true
      }
    }

    const message = buildEmailMessage(job, {
      from: 'docs.plus <notifications@docs.plus>',
      appUrl: 'https://docs.plus',
      supabaseUrl: 'https://supabase.example',
      replyTo: undefined,
      inviteLinkSecret: ''
    })

    expect(message.html).toContain('https://docs.plus/team-handbook')
    expect(message.html).not.toContain('/invite#')
  })

  test('throws operator EmailSendError when a pending invite renders without INVITE_LINK_SECRET', () => {
    try {
      buildEmailMessage(pendingInviteJob(), {
        from: 'docs.plus <notifications@docs.plus>',
        appUrl: 'https://docs.plus',
        supabaseUrl: 'https://supabase.example',
        replyTo: undefined,
        inviteLinkSecret: ''
      })
      expect.unreachable('Expected operator EmailSendError')
    } catch (error) {
      expect(error).toBeInstanceOf(EmailSendError)
      expect((error as EmailSendError).kind).toBe('operator')
      expect((error as EmailSendError).code).toBe('invite_secret_missing')
    }
  })

  test('DLQ summary extracts and masks recipientEmail for document-invite jobs', () => {
    const jobData = pendingInviteJob()
    expect(emailJobRecipients(jobData)).toEqual(['invitee@example.com'])

    const dlqData: EmailDLQData = {
      ...jobData,
      failureKind: 'operator',
      failureCode: 'invite_secret_missing',
      failureReason: 'INVITE_LINK_SECRET missing',
      failedAt: '2026-12-07T10:05:00.000Z'
    }

    const summary = summarizeEmailDlqJob({
      id: 'dlq-1',
      name: 'document-invite',
      timestamp: Date.parse('2026-12-07T10:05:00.000Z'),
      data: dlqData,
      failedReason: 'INVITE_LINK_SECRET missing'
    })

    expect(summary.type).toBe('document-invite')
    expect(summary.to).toHaveLength(1)
    expect(summary.to[0]).not.toContain('invitee@example.com')
    expect(summary.to[0]).toContain('@')
  })

  test('ownership-transfer job keeps dpt_ out of payload, derives valid HMAC URL at render time, and masks DLQ recipient (#834)', () => {
    const transferId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
    const job: EmailJobData = {
      type: 'ownership-transfer',
      created_at: '2026-12-07T10:00:00.000Z',
      payload: {
        transferId,
        documentId: 'DocLaunchPlan123456',
        recipientEmail: 'newowner@example.com',
        fromOwnerName: 'Alice',
        documentTitle: 'Q4 Launch Plan',
        documentSlug: 'q4-launch-plan',
        expiresDays: 7
      }
    }

    expect(JSON.stringify(job)).not.toContain('dpt_')
    expect(emailJobRecipients(job)).toEqual(['newowner@example.com'])

    const message = buildEmailMessage(job, {
      from: 'docs.plus <notifications@docs.plus>',
      appUrl: 'https://docs.plus',
      supabaseUrl: 'https://supabase.example',
      replyTo: undefined,
      inviteLinkSecret: INVITE_SECRET
    })

    const match = message.html.match(/https:\/\/docs\.plus\/invite#(dpt_[A-Za-z0-9_.-]+)/)
    expect(match).not.toBeNull()
    expect(verifyOwnershipTransferToken(match![1], INVITE_SECRET)).toBe(transferId)
    expect(message.text).toContain(`https://docs.plus/invite#${match![1]}`)

    const summary = summarizeEmailDlqJob({
      id: 'dlq-transfer-1',
      name: 'ownership-transfer',
      timestamp: Date.parse('2026-12-07T10:05:00.000Z'),
      data: {
        ...job,
        failureKind: 'operator',
        failureCode: 'invite_secret_missing',
        failureReason: 'missing secret',
        failedAt: '2026-12-07T10:05:00.000Z'
      },
      failedReason: 'missing secret'
    })
    expect(summary.to[0]).not.toContain('newowner@example.com')
    expect(summary.to[0]).toContain('@')
  })

  test('access-request email links directly to ?share=requests (#830)', () => {
    const job: EmailJobData = {
      type: 'access-request',
      created_at: '2026-12-07T10:00:00.000Z',
      payload: {
        requestId: '11111111-2222-4333-8444-555555555555',
        recipientUserId: '66666666-7777-4888-8999-000000000000',
        recipientEmail: 'owner@example.com',
        documentId: 'DocLaunchPlan123456',
        documentTitle: 'Q4 Launch Plan',
        documentSlug: 'q4-launch-plan',
        requesterName: 'Bob',
        requestedRole: 'edit',
        note: 'Need edit access'
      }
    }

    const message = buildEmailMessage(job, {
      from: 'docs.plus <notifications@docs.plus>',
      appUrl: 'https://docs.plus',
      supabaseUrl: 'https://supabase.example',
      replyTo: undefined
    })

    expect(message.html).toContain('https://docs.plus/q4-launch-plan?share=requests')
    expect(message.text).toContain('https://docs.plus/q4-launch-plan?share=requests')
  })
})
