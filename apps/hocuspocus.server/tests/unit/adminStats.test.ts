import { describe, expect, test } from 'bun:test'

import { getDocumentCreationTrend } from '../../src/api/services/adminStats.service'
import type { PrismaClient } from '../../src/generated/prisma/client'

function captureQueryRaw(rows: { day: string; documents: bigint }[]) {
  const calls: { sql: string; values: unknown[] }[] = []
  const prisma = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ sql: strings.join('?'), values })
      return rows
    }
  } as unknown as PrismaClient
  return { prisma, calls }
}

describe('getDocumentCreationTrend', () => {
  test('buckets naive TIMESTAMP(3) createdAt in UTC without session-timezone timestamptz casts', async () => {
    const { prisma, calls } = captureQueryRaw([
      { day: '2026-12-17', documents: 3n },
      { day: '2026-12-18', documents: 5n }
    ])

    const result = await getDocumentCreationTrend(prisma, 7)

    expect(result).toEqual([
      { day: '2026-12-17', documents: 3 },
      { day: '2026-12-18', documents: 5 }
    ])
    expect(calls).toHaveLength(1)

    const [{ sql, values }] = calls
    expect(sql).toContain('"createdAt"::date AS created_day')
    expect(sql).not.toContain('"createdAt" AT TIME ZONE')
    expect(sql).not.toContain('::timestamptz')
    expect(sql).toContain('::timestamp')
    expect(values).toEqual([7, 7])
  })

  test('clamps days into [1, 90]', async () => {
    const { prisma, calls } = captureQueryRaw([])

    await getDocumentCreationTrend(prisma, 0)
    await getDocumentCreationTrend(prisma, 365)

    expect(calls[0].values).toEqual([1, 1])
    expect(calls[1].values).toEqual([90, 90])
  })
})
