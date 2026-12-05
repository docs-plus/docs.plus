import type { DocumentTitleEntry } from '@api'

export type DocumentTitleFetcher = (
  ids: readonly string[],
  signal?: AbortSignal
) => Promise<Record<string, DocumentTitleEntry>>

const MAX_TITLES_BATCH = 50

/**
 * Per-ID document title cache namespace, intentionally outside `notificationKeys.forUser(userId)`
 * so notification invalidations never evict or refetch Pad titles.
 */
export const documentTitleKeys = {
  all: ['document-titles'] as const,
  forUser: (userId: string) => ['document-titles', userId] as const,
  byId: (userId: string, docId: string) => ['document-titles', userId, docId] as const
}

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Aborted', 'AbortError')
  }
  const err = new Error('Aborted')
  err.name = 'AbortError'
  return err
}

const defaultDocumentTitleFetcher: DocumentTitleFetcher = async (ids, signal) => {
  const { getDocumentTitles } = await import('@api')
  return getDocumentTitles(ids, signal)
}

type Waiter = {
  resolve: (value: DocumentTitleEntry | null) => void
  reject: (reason?: unknown) => void
  signal?: AbortSignal
  aborted: boolean
  cleanupAbort: () => void
}

type PendingBucket = {
  map: Map<string, PendingBucket>
  userId: string
  epoch: number
  entries: Map<string, Waiter[]>
  scheduled: boolean
}

let currentBatchEpoch = 0
const activeControllers = new Set<AbortController>()
const pendingBuckets = new Set<PendingBucket>()

export interface DocumentTitleBatcher {
  load(userId: string, docId: string, signal?: AbortSignal): Promise<DocumentTitleEntry | null>
}

export function createDocumentTitleBatcher(
  fetcher: DocumentTitleFetcher = defaultDocumentTitleFetcher
): DocumentTitleBatcher {
  const pendingByUser = new Map<string, PendingBucket>()

  const flushBucket = (userId: string, bucket: PendingBucket) => {
    pendingBuckets.delete(bucket)
    if (pendingByUser.get(userId) === bucket) {
      pendingByUser.delete(userId)
    }

    const activeEntries: Array<[string, Waiter[]]> = []
    for (const [docId, waiters] of bucket.entries) {
      const live = waiters.filter((w) => !w.aborted)
      if (live.length > 0) activeEntries.push([docId, live])
    }
    bucket.entries.clear()

    if (activeEntries.length === 0) return

    if (bucket.epoch !== currentBatchEpoch) {
      const abortErr = createAbortError()
      for (const [, waiters] of activeEntries) {
        for (const w of waiters) {
          w.cleanupAbort()
          if (!w.aborted) {
            w.aborted = true
            w.reject(abortErr)
          }
        }
      }
      return
    }

    for (let i = 0; i < activeEntries.length; i += MAX_TITLES_BATCH) {
      const chunk = activeEntries.slice(i, i + MAX_TITLES_BATCH)
      const chunkIds = chunk.map(([id]) => id)
      const sharedController = new AbortController()
      activeControllers.add(sharedController)

      let liveWaiterCount = 0
      for (const [, waiters] of chunk) {
        for (const w of waiters) {
          w.cleanupAbort()
          liveWaiterCount++
          if (w.signal) {
            const onInFlightAbort = () => {
              if (w.aborted) return
              w.aborted = true
              w.cleanupAbort()
              w.reject(w.signal?.reason ?? createAbortError())
              liveWaiterCount--
              if (liveWaiterCount <= 0 && !sharedController.signal.aborted) {
                sharedController.abort()
              }
            }
            if (w.signal.aborted) {
              onInFlightAbort()
            } else {
              w.signal.addEventListener('abort', onInFlightAbort, { once: true })
              w.cleanupAbort = () => w.signal?.removeEventListener('abort', onInFlightAbort)
            }
          }
        }
      }

      if (liveWaiterCount <= 0) {
        activeControllers.delete(sharedController)
        continue
      }

      void fetcher(chunkIds, sharedController.signal).then(
        (result) => {
          activeControllers.delete(sharedController)
          const isStaleEpoch = bucket.epoch !== currentBatchEpoch || sharedController.signal.aborted
          const abortErr = isStaleEpoch ? createAbortError() : null

          for (const [docId, waiters] of chunk) {
            const raw = !isStaleEpoch ? result?.[docId] : undefined
            const normalized: DocumentTitleEntry | null = raw
              ? { title: raw.title?.trim() || null, slug: raw.slug || '' }
              : null

            for (const w of waiters) {
              w.cleanupAbort()
              if (w.aborted) continue
              if (isStaleEpoch) {
                w.aborted = true
                w.reject(abortErr)
              } else {
                w.resolve(normalized)
              }
            }
          }
        },
        (error) => {
          activeControllers.delete(sharedController)
          for (const [, waiters] of chunk) {
            for (const w of waiters) {
              w.cleanupAbort()
              if (!w.aborted) {
                w.aborted = true
                w.reject(error)
              }
            }
          }
        }
      )
    }
  }

  return {
    load(userId: string, docId: string, signal?: AbortSignal): Promise<DocumentTitleEntry | null> {
      if (signal?.aborted) {
        return Promise.reject(signal.reason ?? createAbortError())
      }

      const epoch = currentBatchEpoch
      return new Promise<DocumentTitleEntry | null>((resolve, reject) => {
        let bucket = pendingByUser.get(userId)
        if (!bucket || bucket.epoch !== epoch) {
          bucket = { map: pendingByUser, userId, epoch, entries: new Map(), scheduled: false }
          pendingByUser.set(userId, bucket)
          pendingBuckets.add(bucket)
        }

        const waiter: Waiter = {
          resolve,
          reject,
          signal,
          aborted: false,
          cleanupAbort: () => {}
        }

        if (signal) {
          const onPreFlushAbort = () => {
            if (waiter.aborted) return
            waiter.aborted = true
            waiter.cleanupAbort()
            const list = bucket?.entries.get(docId)
            if (list) {
              const idx = list.indexOf(waiter)
              if (idx !== -1) list.splice(idx, 1)
              if (list.length === 0) bucket?.entries.delete(docId)
            }
            reject(signal.reason ?? createAbortError())
          }
          signal.addEventListener('abort', onPreFlushAbort, { once: true })
          waiter.cleanupAbort = () => signal.removeEventListener('abort', onPreFlushAbort)
        }

        const existing = bucket.entries.get(docId)
        if (existing) existing.push(waiter)
        else bucket.entries.set(docId, [waiter])

        if (!bucket.scheduled) {
          bucket.scheduled = true
          const scheduledBucket = bucket
          queueMicrotask(() => flushBucket(userId, scheduledBucket))
        }
      })
    }
  }
}

const defaultBatcher = createDocumentTitleBatcher(defaultDocumentTitleFetcher)
const batcherByFetcher = new WeakMap<DocumentTitleFetcher, DocumentTitleBatcher>()

function getBatcher(fetcher?: DocumentTitleFetcher): DocumentTitleBatcher {
  if (!fetcher) return defaultBatcher
  let batcher = batcherByFetcher.get(fetcher)
  if (!batcher) {
    batcher = createDocumentTitleBatcher(fetcher)
    batcherByFetcher.set(fetcher, batcher)
  }
  return batcher
}

/**
 * Coalesces concurrent per-ID document title loads in the same microtask into one batched fetch.
 * Missing or inaccessible document IDs resolve to `null` (negative caching).
 */
export function batchLoadDocumentTitle(
  userId: string,
  docId: string,
  signal?: AbortSignal,
  fetcher?: DocumentTitleFetcher
): Promise<DocumentTitleEntry | null> {
  return getBatcher(fetcher).load(userId, docId, signal)
}

/**
 * Advances the batch epoch and aborts all in-flight shared title requests so late responses
 * from a previous signed-in account can never populate the next session's cache.
 */
export function resetDocumentTitleBatcher(): void {
  currentBatchEpoch++
  for (const controller of Array.from(activeControllers)) {
    if (!controller.signal.aborted) controller.abort()
  }
  activeControllers.clear()

  const abortErr = createAbortError()
  for (const bucket of Array.from(pendingBuckets)) {
    if (bucket.map.get(bucket.userId) === bucket) {
      bucket.map.delete(bucket.userId)
    }
    for (const waiters of bucket.entries.values()) {
      for (const w of waiters) {
        w.cleanupAbort()
        if (!w.aborted) {
          w.aborted = true
          w.reject(abortErr)
        }
      }
    }
    bucket.entries.clear()
  }
  pendingBuckets.clear()
}
