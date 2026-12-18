import { describe, expect, test } from 'bun:test'
import type { Logger } from 'pino'

import { drainTombstonedDocuments } from '../drainTombstonedDocuments'

const createCapturingLogger = () => {
  const warnings: Array<{ payload: Record<string, unknown>; msg: string }> = []
  const logger = {
    info: () => {},
    warn: (payload: Record<string, unknown>, msg: string) => {
      warnings.push({ payload, msg })
    },
    error: () => {},
    debug: () => {}
  } as unknown as Logger
  return { logger, warnings }
}

describe('drainTombstonedDocuments', () => {
  test('drains across multiple batches until a short batch ends the loop', async () => {
    const { logger } = createCapturingLogger()
    const queue = Array.from({ length: 7 }, (_, i) => ({
      documentId: `doc-${i + 1}`,
      slug: `slug-${i + 1}`
    }))
    let batchCalls = 0
    const seen: string[] = []

    const result = await drainTombstonedDocuments({
      nextBatch: async () => {
        batchCalls += 1
        return queue.splice(0, 3)
      },
      purge: async ({ documentId }) => {
        seen.push(documentId)
        return { purged: 1 }
      },
      logger,
      batchSize: 3
    })

    expect(result).toEqual({ purged: 7, failed: 0 })
    expect(seen).toHaveLength(7)
    // 7 items at batchSize 3 => batches of 3, 3, 1 (short batch stops without a 4th query).
    expect(batchCalls).toBe(3)
  })

  test('stops after maxBatches even when full batches remain', async () => {
    const { logger } = createCapturingLogger()
    let batchCalls = 0

    const result = await drainTombstonedDocuments({
      nextBatch: async () => {
        batchCalls += 1
        return [
          { documentId: `b${batchCalls}-1`, slug: `b${batchCalls}-1` },
          { documentId: `b${batchCalls}-2`, slug: `b${batchCalls}-2` }
        ]
      },
      purge: async () => ({ purged: 1 }),
      logger,
      batchSize: 2,
      maxBatches: 3
    })

    expect(batchCalls).toBe(3)
    expect(result).toEqual({ purged: 6, failed: 0 })
  })

  test('breaks immediately when a full batch purges nothing so stuck rows cannot loop', async () => {
    const { logger, warnings } = createCapturingLogger()
    let batchCalls = 0

    const result = await drainTombstonedDocuments({
      nextBatch: async () => {
        batchCalls += 1
        return [
          { documentId: 'stuck-1', slug: 'stuck-1' },
          { documentId: 'stuck-2', slug: 'stuck-2' }
        ]
      },
      purge: async () => {
        throw new Error('rpc down')
      },
      logger,
      batchSize: 2,
      logContext: { ownerId: 'owner-9' },
      failureMessage: 'Trash document purge failed'
    })

    expect(batchCalls).toBe(1)
    expect(result).toEqual({ purged: 0, failed: 2 })
    expect(warnings).toHaveLength(2)
    expect(warnings[0]?.msg).toBe('Trash document purge failed')
    expect(warnings[0]?.payload).toMatchObject({ ownerId: 'owner-9', documentId: 'stuck-1' })
  })

  test('isolates single-document failures and continues draining remaining candidates', async () => {
    const { logger, warnings } = createCapturingLogger()
    const items = [
      { documentId: 'ok-1', slug: 'ok-1' },
      { documentId: 'bad-1', slug: 'bad-1' },
      { documentId: 'ok-2', slug: 'ok-2' }
    ]

    const result = await drainTombstonedDocuments({
      nextBatch: async () => items.splice(0, 5),
      purge: async ({ documentId }) => {
        if (documentId === 'bad-1') throw new Error('storage timeout')
        return { purged: 1 }
      },
      logger,
      batchSize: 5
    })

    expect(result).toEqual({ purged: 2, failed: 1 })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.payload).toMatchObject({ documentId: 'bad-1' })
  })
})
