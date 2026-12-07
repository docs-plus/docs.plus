import { describe, expect, test } from 'bun:test'

import {
  isHouseEmailFormat,
  type ResolveMxFn,
  validateEmailAddress,
  validateEmailBatch
} from '../validateEmail'

describe('validateEmailAddress & validateEmailBatch', () => {
  test('checks house syntax before DNS MX lookup', async () => {
    let lookups = 0
    const resolveMx: ResolveMxFn = async () => {
      lookups += 1
      return [{ exchange: 'mx.example.com', priority: 10 }]
    }

    expect(isHouseEmailFormat('alice@example.com')).toBe(true)
    expect(isHouseEmailFormat('not-an-email')).toBe(false)
    expect(await validateEmailAddress('bad@@example.com', { resolveMx })).toBe(false)
    expect(lookups).toBe(0)
    expect(await validateEmailAddress('alice@example.com', { resolveMx })).toBe(true)
    expect(lookups).toBe(1)
  })

  test('bounds MX batch concurrency, deduplicates domains, and rejects empty MX records', async () => {
    let active = 0
    let maxActive = 0
    const seenDomains: string[] = []

    const resolveMx: ResolveMxFn = async (domain: string) => {
      seenDomains.push(domain)
      active += 1
      maxActive = Math.max(maxActive, active)
      await Bun.sleep(15)
      active -= 1
      if (domain === 'dead.example.com') return []
      return [{ exchange: `mx.${domain}`, priority: 10 }]
    }

    const emails = [
      'a@d1.example.com',
      'b@D1.EXAMPLE.COM',
      'c@d2.example.com',
      'd@d3.example.com',
      'e@d4.example.com',
      'f@d5.example.com',
      'g@d6.example.com',
      'h@dead.example.com',
      'invalid-address'
    ]

    const result = await validateEmailBatch(emails, {
      concurrency: 3,
      perLookupTimeoutMs: 500,
      totalDeadlineMs: 2_000,
      resolveMx
    })

    expect(maxActive).toBeLessThanOrEqual(3)
    expect(seenDomains).toHaveLength(7)
    expect(result.get('a@d1.example.com')).toBe(true)
    expect(result.get('b@D1.EXAMPLE.COM')).toBe(true)
    expect(result.get('g@d6.example.com')).toBe(true)
    expect(result.get('h@dead.example.com')).toBe(false)
    expect(result.get('invalid-address')).toBe(false)
  })

  test('fails closed when a lookup exceeds its per-lookup timeout or batch deadline', async () => {
    const slowResolveMx: ResolveMxFn = async (domain: string) => {
      await Bun.sleep(domain === 'fast.example.com' ? 5 : 150)
      return [{ exchange: `mx.${domain}`, priority: 10 }]
    }

    const perLookup = await validateEmailAddress('slow@hang.example.com', {
      timeoutMs: 30,
      resolveMx: slowResolveMx
    })
    expect(perLookup).toBe(false)

    const batch = await validateEmailBatch(
      ['a@fast.example.com', 'b@slow1.example.com', 'c@slow2.example.com'],
      {
        concurrency: 1,
        perLookupTimeoutMs: 200,
        totalDeadlineMs: 60,
        resolveMx: slowResolveMx
      }
    )

    expect(batch.get('a@fast.example.com')).toBe(true)
    expect(batch.get('b@slow1.example.com')).toBe(false)
    expect(batch.get('c@slow2.example.com')).toBe(false)
  })
})
