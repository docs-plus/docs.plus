import type { RedisClient, StoreDocumentContext } from '../types'

/** Raw room name key matching `doc-occupancy:${documentId}` so mixed-case ids match across replicas. */
export const contributorsKey = (documentId: string): string => `doc-contributors:${documentId}`

/** An abandoned room never leaks its contributor set forever. */
export const CONTRIBUTORS_TTL_S = 3600

/** Same fail-open budget as `documentOccupancy.ts`: a stalled Redis never blocks `store()`. */
export const CONTRIBUTORS_TIMEOUT_MS = 500

/** Throttle Redis SADD per `(document, userId)` so continuous typing does not fan out per keystroke. */
const CONTRIBUTORS_SYNC_THROTTLE_MS = 2_000

const TIMED_OUT = Symbol('contributors-timed-out')

// Keyed by the live Document, so the set is collected with the room and a room
// that never persists cannot leak it. Ids accumulate between saves; the store
// hook drains them onto the version row it is about to enqueue.
const contributorsByDocument = new WeakMap<object, Set<string>>()
const lastRedisSyncByDocument = new WeakMap<object, Map<string, number>>()

export interface RecordContributorOptions {
  documentId?: string
  redis?: RedisClient | null
  nowMs?: number
}

const syncContributorToRedis = (
  document: object,
  documentId: string,
  sub: string,
  redis: RedisClient,
  nowMs: number
): void => {
  let lastSynced = lastRedisSyncByDocument.get(document)
  if (!lastSynced) {
    lastSynced = new Map<string, number>()
    lastRedisSyncByDocument.set(document, lastSynced)
  }
  const previous = lastSynced.get(sub)
  if (previous !== undefined && nowMs - previous < CONTRIBUTORS_SYNC_THROTTLE_MS) return
  lastSynced.set(sub, nowMs)

  const key = contributorsKey(documentId)
  // Detached with catch: onChange must never reject and Redis is best-effort.
  void redis
    .multi()
    .sadd(key, sub)
    .expire(key, CONTRIBUTORS_TTL_S)
    .exec()
    .catch(() => {})
}

/**
 * Never throws: it runs inside the un-awaited onChange hook chain, where a
 * rejection surfaces as an unhandled rejection instead of a handled error.
 */
export const recordContributor = (
  document: object | null | undefined,
  context: StoreDocumentContext | null | undefined,
  options?: RecordContributorOptions
): void => {
  const sub = context?.user?.sub
  if (!document || !sub) return

  let ids = contributorsByDocument.get(document)
  if (!ids) {
    ids = new Set<string>()
    contributorsByDocument.set(document, ids)
  }
  ids.add(sub)

  if (options?.documentId && options?.redis) {
    syncContributorToRedis(
      document,
      options.documentId,
      sub,
      options.redis,
      options.nowMs ?? Date.now()
    )
  }
}

export const drainContributors = (document: object | null | undefined): string[] => {
  if (document) lastRedisSyncByDocument.delete(document)
  const ids = document ? contributorsByDocument.get(document) : undefined
  if (!ids || ids.size === 0) return []

  const drained = [...ids]
  ids.clear()
  return drained
}

/**
 * Drains local contributors and merges any cross-replica editors recorded in Redis
 * via atomic `SMEMBERS + DEL`. Always fails open to local ids on timeout or error
 * so `store()` can never throw or stall on Redis.
 */
export const drainContributorsAcrossReplicas = async (
  document: object | null | undefined,
  documentId: string,
  redis: RedisClient | null | undefined
): Promise<string[]> => {
  const localIds = drainContributors(document)
  if (!redis || !documentId) return localIds

  const key = contributorsKey(documentId)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const raced = await Promise.race([
      redis.multi().smembers(key).del(key).exec(),
      new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), CONTRIBUTORS_TIMEOUT_MS)
      })
    ])
    if (raced === TIMED_OUT || !Array.isArray(raced)) return localIds

    const [smembersErr, rawMembers] = raced[0] ?? [null, null]
    if (smembersErr || !Array.isArray(rawMembers)) return localIds

    const merged = new Set<string>(localIds)
    for (const member of rawMembers) {
      if (typeof member === 'string' && member.length > 0) merged.add(member)
    }
    return [...merged]
  } catch {
    return localIds
  } finally {
    clearTimeout(timer)
  }
}
