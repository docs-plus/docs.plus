import { describe, expect, test } from 'bun:test'

import {
  isEmailReplayWindowExpired,
  judgeEmailDlqEntry,
  summarizeEmailDlqJob,
  toEmailJobData
} from '../dlq'

const NOW = Date.parse('2026-10-09T12:00:00.000Z')
const hoursAgo = (hours: number) => new Date(NOW - hours * 60 * 60 * 1000).toISOString()

describe('judgeEmailDlqEntry', () => {
  test('replays an operator entry, whatever its age', () => {
    expect(judgeEmailDlqEntry({ failureKind: 'operator', failedAt: hoursAgo(72) }, NOW)).toBe(
      'replay'
    )
  })

  test('discards a permanent entry', () => {
    expect(judgeEmailDlqEntry({ failureKind: 'permanent', failedAt: hoursAgo(1) }, NOW)).toBe(
      'discard'
    )
  })

  test('replays a transient entry inside the key window, and not after it', () => {
    expect(judgeEmailDlqEntry({ failureKind: 'transient', failedAt: hoursAgo(23) }, NOW)).toBe(
      'replay'
    )
    expect(judgeEmailDlqEntry({ failureKind: 'transient', failedAt: hoursAgo(25) }, NOW)).toBe(
      'unresolved'
    )
  })

  test('leaves a transient entry with no readable time unresolved', () => {
    expect(judgeEmailDlqEntry({ failureKind: 'transient', failedAt: 'not a date' }, NOW)).toBe(
      'unresolved'
    )
  })

  test('leaves an entry written before failures were typed unresolved', () => {
    expect(judgeEmailDlqEntry({ failedAt: hoursAgo(1) }, NOW)).toBe('unresolved')
  })
})

describe('summarizeEmailDlqJob & replayWindowExpired', () => {
  test('masks recipient addresses and reports replayWindowExpired accurately', () => {
    expect(
      isEmailReplayWindowExpired({ failureKind: 'transient', failedAt: hoursAgo(25) }, NOW)
    ).toBe(true)
    expect(
      isEmailReplayWindowExpired({ failureKind: 'transient', failedAt: hoursAgo(23) }, NOW)
    ).toBe(false)
    expect(
      isEmailReplayWindowExpired({ failureKind: 'operator', failedAt: hoursAgo(72) }, NOW)
    ).toBe(false)

    const item = summarizeEmailDlqJob(
      {
        id: 'dlq-1',
        name: 'failed-email',
        timestamp: NOW,
        failedReason: '',
        data: {
          type: 'generic',
          payload: { to: ['alice@example.com'], subject: 'Hi', html: '<p>Hi</p>' },
          created_at: hoursAgo(26),
          failureKind: 'transient',
          failureCode: 'ETIMEDOUT',
          failureReason: 'timed out',
          failedAt: hoursAgo(25)
        }
      },
      NOW
    )
    expect(item.to).toEqual(['a***@example.com'])
    expect(item.replayWindowExpired).toBe(true)
  })

  test('toEmailJobData strips DLQ metadata cleanly while preserving payload verbatim', () => {
    const restored = toEmailJobData({
      type: 'ownership-transfer',
      created_at: hoursAgo(2),
      payload: {
        transferId: 'tr-1',
        recipientUserId: '11111111-1111-4111-8111-111111111111',
        recipientEmail: 'newowner@example.com',
        documentId: 'DocLaunchPlan123456',
        documentTitle: 'Q4 Plan',
        documentSlug: 'q4-plan',
        fromOwnerName: 'Alice'
      },
      originalJobId: 'doc-owner-transfer-tr-1',
      failureKind: 'operator',
      failureCode: 'invite_secret_missing',
      failureReason: 'missing secret',
      failedAt: hoursAgo(1)
    })

    expect(restored).toEqual({
      type: 'ownership-transfer',
      created_at: hoursAgo(2),
      payload: {
        transferId: 'tr-1',
        recipientUserId: '11111111-1111-4111-8111-111111111111',
        recipientEmail: 'newowner@example.com',
        documentId: 'DocLaunchPlan123456',
        documentTitle: 'Q4 Plan',
        documentSlug: 'q4-plan',
        fromOwnerName: 'Alice'
      }
    })
    expect('failedAt' in restored).toBe(false)
    expect('failureReason' in restored).toBe(false)
    expect('originalJobId' in restored).toBe(false)
  })
})
