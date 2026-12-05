/** Checked Supabase result wrappers and fail-fast bounded concurrency for `seed-review`. */

import { mapWithConcurrency } from '../../src/lib/concurrency'

interface SupabaseErrorLike {
  message: string
}

type SupabaseResult<T> = { data: T; error: null } | { data: unknown; error: SupabaseErrorLike }

/** Awaits a Supabase write or RPC and throws with `label` when `error` is set. */
export const mustOk = async (
  label: string,
  op: PromiseLike<{ error: SupabaseErrorLike | null }>
): Promise<void> => {
  const { error } = await op
  if (error) throw new Error(`${label}: ${error.message}`)
}

/** Awaits a Supabase query that must return non-null `data`, throwing on error or null. */
export const mustData = async <T>(
  label: string,
  op: PromiseLike<SupabaseResult<T>>
): Promise<NonNullable<T>> => {
  const res = await op
  if (res.error) throw new Error(`${label}: ${res.error.message}`)
  if (res.data === null || res.data === undefined) {
    throw new Error(`${label}: no row returned`)
  }
  return res.data
}

/** Awaits a Supabase query whose `data` may be null (`maybeSingle` or list) and checks `error`. */
export const mustMaybeData = async <T>(
  label: string,
  op: PromiseLike<SupabaseResult<T | null>>
): Promise<T | null> => {
  const res = await op
  if (res.error) throw new Error(`${label}: ${res.error.message}`)
  return res.data
}

/** Runs `fn` with bounded concurrency, preserving order and throwing the first rejection. */
export const runConcurrent = async <T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> => {
  if (items.length === 0) return []
  let failed = false
  const settled = await mapWithConcurrency(
    items,
    limit,
    async (item, index) => {
      try {
        return await fn(item, index)
      } catch (err) {
        failed = true
        throw err
      }
    },
    () => failed
  )
  const out: R[] = []
  for (const entry of settled) {
    if (entry.status === 'rejected') throw entry.reason
    out.push(entry.value)
  }
  return out
}
