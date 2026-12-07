import { resolveMx } from 'node:dns/promises'

import { TIMED_OUT, withinTimeout } from '../withinTimeout'

/** Do not swap for `z.string().email()`. */
export const HOUSE_EMAIL_REGEX = /^[\w-]+(\.[\w-]+)*@([a-z\d-]+(\.[a-z\d-]+)*\.[a-z]{2,7})$/i

export const MX_LOOKUP_TIMEOUT_MS = 2_000
export const BATCH_MX_CONCURRENCY = 5
export const BATCH_MX_DEADLINE_MS = 5_000

export type ResolveMxFn = typeof resolveMx

/** True when `email` matches the house email syntax rule. */
export function isHouseEmailFormat(email: string): boolean {
  return HOUSE_EMAIL_REGEX.test(email)
}

/** Bounds DNS MX resolution so hanging resolvers cannot tie up a request slot. */
async function resolveMxBounded(
  domain: string,
  timeoutMs: number,
  lookup: ResolveMxFn = resolveMx
): Promise<boolean> {
  if (timeoutMs <= 0) return false
  try {
    const result = await withinTimeout(lookup(domain), timeoutMs)
    if (result === TIMED_OUT) return false
    return Array.isArray(result) && result.length > 0
  } catch {
    return false
  }
}

/** Validates one address with the house regex and a bounded DNS MX lookup. */
export async function validateEmailAddress(
  email: string,
  options?: { resolveMx?: ResolveMxFn; timeoutMs?: number }
): Promise<boolean> {
  if (!isHouseEmailFormat(email)) return false
  const domain = email.slice(email.lastIndexOf('@') + 1)
  return resolveMxBounded(domain, options?.timeoutMs ?? MX_LOOKUP_TIMEOUT_MS, options?.resolveMx)
}

/**
 * Validates a batch of addresses with bounded concurrency and a shared wall-clock deadline.
 * Deduplicates domains so addresses on the same host share one MX lookup.
 */
export async function validateEmailBatch(
  emails: readonly string[],
  options?: {
    concurrency?: number
    totalDeadlineMs?: number
    perLookupTimeoutMs?: number
    resolveMx?: ResolveMxFn
  }
): Promise<Map<string, boolean>> {
  const results = new Map<string, boolean>()
  const domainToEmails = new Map<string, string[]>()

  for (const raw of emails) {
    if (!isHouseEmailFormat(raw)) {
      results.set(raw, false)
      continue
    }
    const domain = raw.slice(raw.lastIndexOf('@') + 1).toLowerCase()
    const list = domainToEmails.get(domain) ?? []
    list.push(raw)
    domainToEmails.set(domain, list)
  }

  const domains = [...domainToEmails.keys()]
  if (domains.length === 0) return results

  const concurrency = Math.max(1, options?.concurrency ?? BATCH_MX_CONCURRENCY)
  const totalDeadlineMs = options?.totalDeadlineMs ?? BATCH_MX_DEADLINE_MS
  const perLookupTimeoutMs = options?.perLookupTimeoutMs ?? MX_LOOKUP_TIMEOUT_MS
  const deadline = Date.now() + totalDeadlineMs

  for (let i = 0; i < domains.length; i += concurrency) {
    const chunk = domains.slice(i, i + concurrency)
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) {
      for (const domain of domains.slice(i)) {
        for (const addr of domainToEmails.get(domain) ?? []) results.set(addr, false)
      }
      break
    }

    const lookupTimeout = Math.min(perLookupTimeoutMs, remainingMs)
    const outcomes = await Promise.all(
      chunk.map(async (domain) => ({
        domain,
        valid: await resolveMxBounded(domain, lookupTimeout, options?.resolveMx)
      }))
    )
    for (const { domain, valid } of outcomes) {
      for (const addr of domainToEmails.get(domain) ?? []) results.set(addr, valid)
    }
  }

  return results
}
