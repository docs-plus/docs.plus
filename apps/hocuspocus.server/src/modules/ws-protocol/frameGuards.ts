import {
  type BeforeHandleMessageDeps,
  type ConnectionCooldown,
  MAX_AWARENESS_FRAME_BYTES,
  MAX_STATELESS_RELAY_BYTES,
  RELAYABLE_STATELESS_TYPES,
  type RelayVerdict,
  SECTION_TIMELINE_COOLDOWN_ANON_MS,
  SECTION_TIMELINE_COOLDOWN_SIGNED_IN_MS,
  type SectionTimelineCooldown,
  WATCH_MAX,
  WATCH_MAX_BYTES,
  WATCH_WINDOW_MS,
  type WatchBudget,
  type WatchSpend,
  type WsBeforeHandleMessagePayload
} from './types'

// Hocuspocus wire MessageType enum values (kept inline so ws-protocol stays free
// of `@hocuspocus/server` runtime imports).
const MESSAGE_TYPE_AWARENESS = 1
const MESSAGE_TYPE_BROADCAST_STATELESS = 6

const DEFAULT_MAX_STR_LEN = 64

export const boundedString = (value: unknown, max = DEFAULT_MAX_STR_LEN): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value.slice(0, max) : undefined

const readVarUint = (bytes: Uint8Array, state: { pos: number }): number | null => {
  let num = 0
  let mult = 1
  const len = bytes.length
  while (state.pos < len) {
    const r = bytes[state.pos++]!
    num += (r & 0x7f) * mult
    mult *= 128
    if (r < 0x80) return num
    if (num > Number.MAX_SAFE_INTEGER) return null
  }
  return null
}

/**
 * Decodes the Hocuspocus wire message type (`varString(docName)` + `varUint(type)`)
 * without importing `@hocuspocus/server` or allocating a string. Returns `null` on
 * truncated frames so the caller leaves them to the library's own error path.
 */
export function decodeHocuspocusMessageType(update: Uint8Array): number | null {
  const state = { pos: 0 }
  const docNameLen = readVarUint(update, state)
  if (docNameLen === null || state.pos + docNameLen > update.length) return null
  state.pos += docNameLen
  return readVarUint(update, state)
}

/**
 * The type check runs before `JSON.stringify`, so a refused payload is never
 * serialised and an oversized forgery counts as `type-not-allowed` rather than
 * muddying the OOM signal. `msg` is refused outright: the named branches own
 * every legitimate one.
 */
export const decideStatelessRelay = (payload: Record<string, unknown>): RelayVerdict => {
  if (
    payload.msg ||
    typeof payload.type !== 'string' ||
    !RELAYABLE_STATELESS_TYPES.has(payload.type)
  ) {
    return { relay: false, reason: 'type-not-allowed' }
  }

  const body = JSON.stringify(payload)
  const bytes = Buffer.byteLength(body)
  if (bytes > MAX_STATELESS_RELAY_BYTES) return { relay: false, reason: 'oversized', bytes }
  return { relay: true, body, bytes }
}

/**
 * Type 6 never reaches `onStateless`: `MessageReceiver` relays it to every room
 * connection inline, so the allowlist cannot see it. Rejecting here drops this
 * document connection (a CLOSE frame, not the socket) — safe only because
 * `@hocuspocus/provider`'s `MessageType` has no 6, so nothing shipped sends one.
 */
export async function beforeHandleMessage(
  { update, documentName, socketId }: WsBeforeHandleMessagePayload,
  deps: BeforeHandleMessageDeps
): Promise<void> {
  const type = decodeHocuspocusMessageType(update)
  if (type === null) return

  if (type === MESSAGE_TYPE_AWARENESS && update.byteLength > MAX_AWARENESS_FRAME_BYTES) {
    deps.metrics.wsAwarenessFramesDroppedTotal.inc()
    deps.logger.warn(
      { documentName, socketId, bytes: update.byteLength, limit: MAX_AWARENESS_FRAME_BYTES },
      'Refused an awareness frame over the size budget'
    )
    throw Object.assign(new Error('Awareness frame exceeds the size budget'), {
      reason: 'awareness-oversized'
    })
  }

  if (type !== MESSAGE_TYPE_BROADCAST_STATELESS) return

  deps.metrics.statelessRelayDroppedTotal.inc({ reason: 'broadcast-frame' })
  deps.logger.warn({ documentName, socketId }, 'Refused a client BroadcastStateless frame')
  throw Object.assign(new Error('BroadcastStateless is not accepted from clients'), {
    reason: 'stateless-broadcast-refused'
  })
}

/**
 * Instance-scoped per-connection `history.watch` count and byte budget.
 * `admitBytes(connection, now, rawByteLength)` charges the exact base64 length
 * synchronously before encoding; the first frame in an empty window is always admitted.
 */
export function createWatchBudget(): WatchBudget {
  const spends = new WeakMap<object, WatchSpend>()

  const spendOf = (key: object): WatchSpend => {
    let spend = spends.get(key)
    if (!spend) {
      spend = { times: [], charges: [] }
      spends.set(key, spend)
    }
    return spend
  }

  return {
    overCountBudget(connection: object, now: number): boolean {
      const spend = spendOf(connection)
      spend.times = spend.times.filter((at) => now - at < WATCH_WINDOW_MS)
      if (spend.times.length >= WATCH_MAX) return true
      spend.times.push(now)
      return false
    },

    admitBytes(connection: object, now: number, rawByteLength: number): boolean {
      const encodedBytes = Math.ceil(rawByteLength / 3) * 4
      const spend = spendOf(connection)
      spend.charges = spend.charges.filter((charge) => now - charge.at < WATCH_WINDOW_MS)
      const spent = spend.charges.reduce((total, charge) => total + charge.bytes, 0)
      if (spent > 0 && spent + encodedBytes > WATCH_MAX_BYTES) return false
      spend.charges.push({ at: now, bytes: encodedBytes })
      return true
    }
  }
}

export function createConnectionCooldown(): ConnectionCooldown {
  const lastAt = new WeakMap<object, number>()
  return {
    coolingDown(connection: object, cooldownMs: number, now = Date.now()): boolean {
      const previous = lastAt.get(connection)
      if (previous !== undefined && now - previous < cooldownMs) return true
      lastAt.set(connection, now)
      return false
    }
  }
}

export function createSectionTimelineCooldown(options?: {
  signedInMs?: number
  anonMs?: number
}): SectionTimelineCooldown {
  const signedInMs = options?.signedInMs ?? SECTION_TIMELINE_COOLDOWN_SIGNED_IN_MS
  const anonMs = options?.anonMs ?? SECTION_TIMELINE_COOLDOWN_ANON_MS
  const cooldown = createConnectionCooldown()

  return {
    coolingDown(connection: object, isSignedIn: boolean, now = Date.now()): boolean {
      return cooldown.coolingDown(connection, isSignedIn ? signedInMs : anonMs, now)
    }
  }
}
