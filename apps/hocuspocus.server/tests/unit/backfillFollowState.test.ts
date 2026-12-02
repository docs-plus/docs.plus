import { describe, expect, test } from 'bun:test'
import type { SupabaseClient } from '@supabase/supabase-js'

import {
  chunkArray,
  type DocumentEditorParticipantRow,
  type EditorHistoryPrisma,
  groupParticipantsByDocument,
  parsePositiveIntFlag,
  queryDocumentEditorParticipants,
  runBackfillFollowState
} from '../../scripts/backfill-follow-state'

interface RecordedSupabaseCall {
  mode: 'select' | 'update'
  payload?: Record<string, unknown>
  eqs: [string, unknown][]
  ins: [string, unknown[]][]
  isNulls: [string, unknown][]
}

function createFakeSupabase(opts: {
  dryRunCounts?: number[]
  applyRowCounts?: number[]
  failOnCall?: number
}): { client: SupabaseClient; calls: RecordedSupabaseCall[] } {
  const calls: RecordedSupabaseCall[] = []
  let callIndex = 0

  const client = {
    from: (table: string) => {
      expect(table).toBe('workspace_members')
      let current: RecordedSupabaseCall | null = null

      const finish = async () => {
        const idx = callIndex++
        if (opts.failOnCall === idx) {
          return { data: null, count: null, error: { message: 'boom' } }
        }
        if (current?.mode === 'select') {
          return { count: opts.dryRunCounts?.[idx] ?? 0, error: null }
        }
        const n = opts.applyRowCounts?.[idx] ?? 0
        return { data: null, count: n, error: null }
      }

      const builder: Record<string, unknown> = {
        select: (_cols: string, selectOpts?: { count?: string; head?: boolean }) => {
          if (!current) {
            current = { mode: 'select', eqs: [], ins: [], isNulls: [] }
            calls.push(current)
            expect(selectOpts).toEqual({ count: 'exact', head: true })
            return builder
          }
          throw new Error(
            'apply update should use minimal return ({ count: "exact" }), not .select()'
          )
        },
        update: (payload: Record<string, unknown>, updateOpts?: { count?: string }) => {
          expect(updateOpts).toEqual({ count: 'exact' })
          current = { mode: 'update', payload, eqs: [], ins: [], isNulls: [] }
          calls.push(current)
          return builder
        },
        eq: (col: string, val: unknown) => {
          current?.eqs.push([col, val])
          return builder
        },
        in: (col: string, vals: unknown[]) => {
          current?.ins.push([col, vals])
          return builder
        },
        is: (col: string, val: unknown) => {
          current?.isNulls.push([col, val])
          return builder
        },
        then: (resolve: (val: unknown) => void, reject?: (err: unknown) => void) =>
          finish().then(resolve, reject)
      }

      return builder
    }
  } as unknown as SupabaseClient

  return { client, calls }
}

const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'
const U3 = '33333333-3333-4333-8333-333333333333'

describe('backfill-follow-state', () => {
  test('groupParticipantsByDocument preserves exact-case documentId, deduplicates UUIDs, and drops malformed ids', () => {
    const { byDocument, pairCount, skippedNonUuid } = groupParticipantsByDocument([
      { documentId: 'DocMixedCase1', userId: U1.toUpperCase() },
      { documentId: 'DocMixedCase1', userId: U1 },
      { documentId: 'DocMixedCase1', userId: 'not-a-uuid' },
      { documentId: 'DocMixedCase1', userId: '' },
      { documentId: 'docmixedcase1', userId: U2 }
    ])

    expect([...byDocument.keys()]).toEqual(['DocMixedCase1', 'docmixedcase1'])
    expect(byDocument.get('DocMixedCase1')).toEqual([U1])
    expect(byDocument.get('docmixedcase1')).toEqual([U2])
    expect(pairCount).toBe(2)
    expect(skippedNonUuid).toBe(2)
  })

  test('queryDocumentEditorParticipants unions ownerId, contributors, and non-anonymous client authors', async () => {
    let capturedSql = ''
    const fakeDb: EditorHistoryPrisma = {
      $queryRaw: (async (strings: TemplateStringsArray) => {
        capturedSql = strings.join('?')
        return [{ documentId: 'DocA', userId: U1 }] satisfies DocumentEditorParticipantRow[]
      }) as EditorHistoryPrisma['$queryRaw']
    }

    const rows = await queryDocumentEditorParticipants(fakeDb)
    expect(rows).toEqual([{ documentId: 'DocA', userId: U1 }])
    expect(capturedSql).toContain('"DocumentMetadata"')
    expect(capturedSql).toContain('"ownerId"')
    expect(capturedSql).toContain('"Documents"')
    expect(capturedSql).toContain('unnest(d."contributors")')
    expect(capturedSql).toContain('"DocumentClientAuthor"')
    expect(capturedSql).toContain('"isAnonymous" = false')
  })

  test('dry-run counts eligible follow_state=none rows without issuing any UPDATE', async () => {
    const fakeDb: EditorHistoryPrisma = {
      $queryRaw: (async () => [
        { documentId: 'DocExactCase', userId: U1 },
        { documentId: 'DocExactCase', userId: U2 },
        { documentId: 'DocExactCase', userId: U3 }
      ]) as EditorHistoryPrisma['$queryRaw']
    }
    const { client, calls } = createFakeSupabase({ dryRunCounts: [2, 1] })

    const counts = await runBackfillFollowState(fakeDb, client, {
      apply: false,
      batchSize: 2,
      pauseMs: 0
    })

    expect(counts).toEqual({
      prismaDocuments: 1,
      prismaPairs: 3,
      skippedNonUuid: 0,
      batches: 2,
      eligibleToPromote: 3,
      promoted: 0,
      failedBatches: 0
    })
    expect(calls.every((c) => c.mode === 'select')).toBe(true)
    expect(calls[0]?.eqs).toEqual([
      ['workspace_id', 'DocExactCase'],
      ['follow_state', 'none']
    ])
    expect(calls[0]?.isNulls).toEqual([['left_at', null]])
    expect(calls[0]?.ins).toEqual([['member_id', [U1, U2]]])
    expect(calls[1]?.ins).toEqual([['member_id', [U3]]])
  })

  test('--apply updates only follow_state=none & left_at IS NULL, never writes left_at/updated_at, and isolates batch errors', async () => {
    const fakeDb: EditorHistoryPrisma = {
      $queryRaw: (async () => [
        { documentId: 'DocA', userId: U1 },
        { documentId: 'DocA', userId: U2 },
        { documentId: 'DocB', userId: U3 }
      ]) as EditorHistoryPrisma['$queryRaw']
    }
    const { client, calls } = createFakeSupabase({ applyRowCounts: [1, 0], failOnCall: 1 })
    const errors: string[] = []
    let sleepCalls = 0

    const counts = await runBackfillFollowState(fakeDb, client, {
      apply: true,
      batchSize: 2,
      pauseEvery: 1,
      pauseMs: 5,
      sleep: async () => {
        sleepCalls += 1
      },
      onBatchError: ({ documentId, message }) => errors.push(`${documentId}:${message}`)
    })

    expect(counts).toEqual({
      prismaDocuments: 2,
      prismaPairs: 3,
      skippedNonUuid: 0,
      batches: 2,
      eligibleToPromote: 1,
      promoted: 1,
      failedBatches: 1
    })
    expect(sleepCalls).toBe(1)
    expect(errors).toEqual(['DocB:boom'])
    expect(calls[0]?.mode).toBe('update')
    expect(calls[0]?.payload).toEqual({ follow_state: 'following', content_email_muted_at: null })
    expect(calls[0]?.payload).not.toHaveProperty('left_at')
    expect(calls[0]?.payload).not.toHaveProperty('updated_at')
    expect(calls[0]?.eqs).toEqual([
      ['workspace_id', 'DocA'],
      ['follow_state', 'none']
    ])
    expect(calls[0]?.isNulls).toEqual([['left_at', null]])
  })

  test('chunkArray and parsePositiveIntFlag clamp edge inputs and reject trailing junk', () => {
    expect(chunkArray([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
    expect(parsePositiveIntFlag(['--batch-size=9999'], 'batch-size', 100, 1, 500)).toBe(500)
    expect(parsePositiveIntFlag(['--batch-size=0'], 'batch-size', 100, 1, 500)).toBe(1)
    expect(parsePositiveIntFlag(['--batch-size=abc'], 'batch-size', 100, 1, 500)).toBe(100)
    expect(parsePositiveIntFlag(['--batch-size=100abc'], 'batch-size', 100, 1, 500)).toBe(100)
    expect(parsePositiveIntFlag(['--batch-size=-5'], 'batch-size', 100, 1, 500)).toBe(100)
  })
})
