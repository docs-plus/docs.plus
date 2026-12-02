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
