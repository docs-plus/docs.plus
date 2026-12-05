/** Splits `items` into contiguous slices of at most `size` entries (min 1). */
export function chunkIds<T>(items: readonly T[], size: number): T[][] {
  if (items.length === 0) return []
  const chunkSize = Math.max(1, size)
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize))
  }
  return chunks
}

/**
 * Runs `fn` over `items` with at most `limit` concurrent tasks in flight, preserving order.
 * When `shouldStop` returns true, workers finish their current item and stop claiming new ones.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  shouldStop?: () => boolean
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = []
  let nextIndex = 0
  const workerCount = Math.min(Math.max(1, limit), items.length)
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length && !shouldStop?.()) {
        const current = nextIndex++
        try {
          results[current] = { status: 'fulfilled', value: await fn(items[current]!, current) }
        } catch (reason) {
          results[current] = { status: 'rejected', reason }
        }
      }
    })
  )
  return shouldStop ? results.filter((entry) => entry !== undefined) : results
}
