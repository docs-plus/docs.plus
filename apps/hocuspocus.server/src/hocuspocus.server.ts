import './lib/instrument'
import './config/env' // validate env first (fail-fast at boot)

import type {
  beforeHandleMessagePayload,
  Connection,
  onAuthenticatePayload
} from '@hocuspocus/server'
import { IncomingMessage, MessageType, Server } from '@hocuspocus/server'
import { Hono } from 'hono'

import { ensureDraftDocumentMetadata } from './api/services/documents.service'
import { config } from './config/env'
import HocuspocusConfig from './config/hocuspocus.config'
import { clientAuthorsExtension } from './extensions/client-authors.extension'
import { contributorsExtension } from './extensions/contributors.extension'
import { READING_MSG } from './extensions/document-occupancy.extension'
import { decideStatelessRelay, MAX_STATELESS_RELAY_BYTES } from './extensions/statelessRelay'
import { syncBytesExtension } from './extensions/syncBytes.extension'
import { type SupabaseUser, verifyServiceRole, verifySupabaseTokenOutcome } from './lib/auth'
import { countActiveConnections } from './lib/health'
import {
  handleHistorySection,
  handleHistoryStateless,
  type HistorySectionReply,
  type HistorySectionRequest,
  sectionFallbackReply,
  sectionReadLimiter,
  toVersion,
  WATCH_RATE_LIMITED
} from './lib/history-stateless'
import { captureUnknown, flushObservability } from './lib/instrument'
import { isRecord } from './lib/isRecord'
import { decodeJwtClaims, isConnectedAppToken } from './lib/jwtClaims'
import { loadedStateBytes } from './lib/loadedStateBytes'
import { wsLogger } from './lib/logger'
import {
  documentLoadDuration,
  documentPersistDuration,
  httpMetricsMiddleware,
  metricsContentType,
  metricsText,
  seedWsAlertSeries,
  setActiveConnectionsProvider,
  setActiveDocumentsProvider,
  setLoadedStateProvider,
  sizeClass,
  statelessRelayDroppedTotal,
  wsAuthRejectionsTotal,
  wsAwarenessFramesDroppedTotal,
  wsAwarenessUpdatesTotal,
  wsCloseCodeLabel,
  wsConnectionsTotal,
  wsDisconnectsTotal,
  wsMessagesTotal,
  ydocUpdateBytes
} from './lib/metrics'
import { firstEditOwner } from './lib/ownerAccess'
import { prisma, shutdownDatabase } from './lib/prisma'
import { closeQueues, refreshPendingStateKeyTtls } from './lib/queue'
import { disconnectRedis, getRedisClient } from './lib/redis'
import { createRevertCooldown } from './lib/revertCooldown'
import { admitWatchBytes, watchOverBudget } from './lib/watchBudget'
import { TIMED_OUT, withinTimeout } from './lib/withinTimeout'
import { loadWsDocumentAccess, resolveWsAccess, type WsDocumentAccessState } from './lib/wsAccess'
import * as documentContent from './modules/document-content'
import { MAX_WS_MESSAGE_BYTES } from './modules/document-content/types'
import type { RevertOutcome, VersionFailureReason, VersionOps } from './modules/document-versions'
import * as documentVersions from './modules/document-versions'
import { documentIdField } from './schemas/document.schema'
import type { HistoryPayload } from './types/document.types'
import type { StoreDocumentContext } from './types/queue.types'

// An old provider sends the whole room's awareness back in one frame on join,
// about 500 B per person, so a big room must fit. A throw here closes the
// document connection, so the budget sits well above any real frame.
const MAX_AWARENESS_FRAME_BYTES = 64 * 1024

// Bracket load/store hooks keyed by the Document object. WeakMap means an aborted
// load that never reaches the `after` hook is GC'd instead of leaking a timer.
const loadStartedAt = new WeakMap<object, number>()
const storeStartedAt = new WeakMap<object, number>()

// Anchor a draft's slug->documentId row exactly once per loaded doc. The key is
// the Document object, so the entry GC's on unload (no manual cleanup, no
// unbounded growth).
const draftMetadataEnsured = new WeakSet<object>()

const HISTORY_FAILED = 'history_failed'

/** `error` stays the bare literal every client already branches on; `reason` is additive. */
type HistoryFailure = { error: typeof HISTORY_FAILED; reason?: VersionFailureReason }

function sendHistoryResponse(
  connection: Connection,
  type: string,
  response: unknown,
  failure?: HistoryFailure,
  echo: Pick<HistoryPayload, 'since' | 'version' | 'beforeVersion'> = {}
) {
  connection.sendStateless(
    JSON.stringify({
      msg: 'history.response',
      type,
      ...echo,
      response,
      ...(failure
        ? { error: failure.error, ...(failure.reason && { reason: failure.reason }) }
        : {})
    })
  )
}

// The ops need the Hocuspocus instance. That instance does not exist until the
// server is constructed from a config that already captured this extension.
// Hence a late ref rather than a closure.
let versionOps: VersionOps | null = null

const REVERT_TYPE = 'history.revert'
const LIST_TYPE = 'history.list'
const WATCH_TYPE = 'history.watch'
const SECTION_TYPE = 'history.section'

function sendHistorySectionResponse(
  connection: Connection,
  documentId: string,
  reply: HistorySectionReply,
  since?: string
) {
  connection.sendStateless(
    JSON.stringify({
      msg: 'history.response',
      type: SECTION_TYPE,
      documentId,
      ...(since !== undefined ? { since } : {}),
      ...reply
    })
  )
}

// A revert runs six whole-document traversals on this event loop and appends a
// permanent backup row. Unlike its REST twin, a revert is reachable by any
// registered user with write access. Anonymous sign-in is off, so a visitor cannot.
// `Throttle` only covers onConnect, so the cooldown lives here.
const revertCooldown = createRevertCooldown(getRedisClient())

// `history.list` reads one 50-row page, and the same unauthenticated frame can be
// looped. Keyed per CONNECTION, not per document, so one visitor cannot refuse
// another. A fast second Show older click can hit it; the client keeps its list.
const LIST_COOLDOWN_MS = 250
const lastListAt = new WeakMap<Connection, number>()

const listCoolingDown = (connection: Connection, now: number): boolean => {
  const previous = lastListAt.get(connection)
  if (previous !== undefined && now - previous < LIST_COOLDOWN_MS) return true
  lastListAt.set(connection, now)
  return false
}

async function handleHistoryRevert(
  connection: Connection,
  documentId: string,
  version: unknown
): Promise<void> {
  const refuse = (reason: VersionFailureReason) =>
    sendHistoryResponse(connection, REVERT_TYPE, null, { error: HISTORY_FAILED, reason })

  // Both gates live here because a DirectConnection write never passes through
  // MessageReceiver, where the readOnly drop is enforced. A viewer that reached
  // this op would otherwise rewrite the whole document with full privileges.
  const actorId: unknown = connection.context?.user?.sub
  if (typeof actorId !== 'string' || !actorId) return refuse('unauthorized')
  if (connection.readOnly !== false) return refuse('read-only')

  // `Documents.version` is int4: an out-of-range number would throw out of the
  // op before its own error handling and read back as a wedged persister.
  const validVersion = toVersion(version)
  if (validVersion === undefined) return refuse('not-found')

  // After validation so a malformed flood cannot burn the document's only slot,
  // and before the ops so a real flood never reaches the traversals.
  if (await revertCooldown.coolingDown(documentId)) return refuse('rate-limited')

  if (!versionOps) {
    wsLogger.error({ documentId }, 'history.revert arrived before version ops were wired')
    sendHistoryResponse(connection, REVERT_TYPE, null, { error: HISTORY_FAILED })
    return
  }

  let outcome: RevertOutcome
  try {
    outcome = await versionOps.revertOp(documentId, validVersion, { actorId })
  } catch (error) {
    wsLogger.error({ err: error, documentId, version: validVersion }, 'history.revert threw')
    captureUnknown(error)
    return refuse('persist-failed')
  }

  if (outcome.status !== 'reverted') {
    wsLogger.warn(
      { documentId, version: validVersion, status: outcome.status },
      'history.revert refused'
    )
    return refuse(documentVersions.versionFailureReason(outcome))
  }

  sendHistoryResponse(connection, REVERT_TYPE, {
    restoredFrom: outcome.restoredFrom,
    backupVersion: outcome.backupVersion
  })
}

/** Hocuspocus document name === provider `name` / room id; never trust client `documentId` for Prisma. */
function roomDocumentId(document: { name?: string }): string | null {
  const n = document?.name
  return typeof n === 'string' && n.length > 0 ? n : null
}

// A throw out of a load or store hook rejects that hook, and then the pad does not open
// or save. A metric must never cost that.
const observeHookSeconds = (
  histogram: typeof documentLoadDuration | typeof documentPersistDuration,
  document: object,
  started: number
) => {
  try {
    const size_class = sizeClass(loadedStateBytes.get(document) ?? 0)
    histogram.observe({ size_class }, (Date.now() - started) / 1000)
  } catch {
    // The hook outranks its metric.
  }
}

// Priority 1001 (#726 Decision 3): higher runs first, so both timers sit outside the
// Redis extension (1000) and the Database extension. The load timer then leaves out the
// Redis subscribe. The store timer gains the redlock acquire and loses the release and sleep.
const metricsExtension = {
  priority: 1001,

  async onLoadDocument({ document }: { document: object }) {
    loadStartedAt.set(document, Date.now())
  },

  async afterLoadDocument({ document }: { document: object }) {
    const started = loadStartedAt.get(document)
    if (started === undefined) return
    observeHookSeconds(documentLoadDuration, document, started)
    loadStartedAt.delete(document)
  },

  async onStoreDocument({ document }: { document: object }) {
    storeStartedAt.set(document, Date.now())
  },

  async afterStoreDocument({ document }: { document: object }) {
    const started = storeStartedAt.get(document)
    if (started === undefined) return
    observeHookSeconds(documentPersistDuration, document, started)
    storeStartedAt.delete(document)
  },

  async onChange({ update }: { update: Uint8Array }) {
    ydocUpdateBytes.observe(update.byteLength)
  },

  // Inbound sync messages are exactly 1:1 with this hook (verified at MessageReceiver).
  async beforeSync() {
    wsMessagesTotal.inc({ type: 'sync' })
  },

  async onAwarenessUpdate() {
    wsAwarenessUpdatesTotal.inc()
    wsMessagesTotal.inc({ type: 'awareness' })
  }
}

const statelessExtension = {
  async onStateless({
    payload,
    connection,
    document
  }: {
    payload: string
    connection: Connection
    document: { name?: string; broadcastStateless: (p: string) => void }
  }) {
    wsMessagesTotal.inc({ type: 'stateless' })

    let parsedPayload: {
      msg?: string
      type?: string
      mode?: string
      documentId?: string
      tocId?: string
      version?: number
      beforeVersion?: number
      since?: string
    }
    try {
      parsedPayload = JSON.parse(payload) as typeof parsedPayload
    } catch {
      return
    }

    if (
      parsedPayload.msg === SECTION_TYPE ||
      (parsedPayload.msg === 'history' && parsedPayload.type === SECTION_TYPE)
    ) {
      const canonicalId = roomDocumentId(document)
      if (!canonicalId) return
      const mode = parsedPayload.mode
      const since = typeof parsedPayload.since === 'string' ? parsedPayload.since : undefined
      if (mode !== 'changed-toc' && mode !== 'heading-status') {
        wsLogger.warn(
          { documentId: canonicalId, mode: String(mode).slice(0, 64) },
          'Refused invalid history.section mode'
        )
        sendHistoryResponse(
          connection,
          SECTION_TYPE,
          null,
          { error: HISTORY_FAILED },
          since !== undefined ? { since } : {}
        )
        return
      }

      const rawTocId = typeof parsedPayload.tocId === 'string' ? parsedPayload.tocId : undefined
      const fallbackReply = sectionFallbackReply(mode, rawTocId)

      if (parsedPayload.documentId != null && parsedPayload.documentId !== canonicalId) {
        wsLogger.warn(
          { clientDocumentId: parsedPayload.documentId, canonicalId, mode },
          'history.section documentId does not match connection room'
        )
        sendHistorySectionResponse(connection, canonicalId, fallbackReply, since)
        return
      }

      const rawUser = connection.context?.user as { sub?: unknown; is_anonymous?: unknown } | null
      const userId =
        typeof rawUser?.sub === 'string' && rawUser.sub.length > 0 && rawUser.is_anonymous !== true
          ? rawUser.sub
          : null
      const rawArrivedAt = connection.context?.occupancy?.arrivedAt ?? connection.context?.arrivedAt
      const arrivedAt =
        typeof rawArrivedAt === 'number' && Number.isFinite(rawArrivedAt) ? rawArrivedAt : null

      const sectionRequest: HistorySectionRequest =
        mode === 'changed-toc'
          ? { mode: 'changed-toc', documentId: canonicalId, since }
          : { mode: 'heading-status', documentId: canonicalId, tocId: rawTocId, since }

      try {
        const reply = await handleHistorySection(sectionRequest, {
          connection,
          userId,
          arrivedAt,
          enabled: config.hocuspocus.sectionChangeLine,
          limiter: sectionReadLimiter
        })
        sendHistorySectionResponse(connection, canonicalId, reply, since)
      } catch (error) {
        wsLogger.warn(
          { err: error, documentId: canonicalId, mode },
          'Error handling history.section'
        )
        sendHistorySectionResponse(connection, canonicalId, fallbackReply, since)
      }
      return
    }

    if (parsedPayload.msg === 'history') {
      const canonicalId = roomDocumentId(document)
      const type = parsedPayload.type
      const { since, version, beforeVersion } = parsedPayload
      const echo = {
        ...(typeof since === 'string' ? { since } : {}),
        ...(typeof version === 'number' ? { version } : {}),
        ...(typeof beforeVersion === 'number' ? { beforeVersion } : {})
      }

      if (!canonicalId || !type) {
        wsLogger.warn(
          { parsedPayload, hasRoomName: Boolean(canonicalId) },
          'history stateless missing room or type'
        )
        if (type) sendHistoryResponse(connection, type, null, { error: HISTORY_FAILED }, echo)
        return
      }

      if (parsedPayload.documentId != null && parsedPayload.documentId !== canonicalId) {
        wsLogger.warn(
          { clientDocumentId: parsedPayload.documentId, canonicalId },
          'history stateless documentId does not match connection room'
        )
        sendHistoryResponse(connection, type, null, { error: HISTORY_FAILED }, echo)
        return
      }

      // Revert keeps its own gates and envelope. The read ops share the rest,
      // and any other type is refused here, before dispatch.
      if (type === REVERT_TYPE) {
        await handleHistoryRevert(connection, canonicalId, version)
        return
      }

      if (type !== LIST_TYPE && type !== WATCH_TYPE) {
        sendHistoryResponse(connection, type, null, { error: HISTORY_FAILED }, echo)
        return
      }

      const sendRateLimited = () =>
        sendHistoryResponse(
          connection,
          type,
          null,
          { error: HISTORY_FAILED, reason: 'rate-limited' },
          echo
        )

      if (
        (type === LIST_TYPE && listCoolingDown(connection, Date.now())) ||
        (type === WATCH_TYPE && watchOverBudget(connection, Date.now()))
      ) {
        sendRateLimited()
        return
      }

      try {
        // Inline, so `type` keeps its narrowed literal union.
        const response = await handleHistoryStateless(
          { type, documentId: canonicalId, version, beforeVersion, since },
          { admitWatch: (encodedBytes) => admitWatchBytes(connection, Date.now(), encodedBytes) }
        )
        if (response === WATCH_RATE_LIMITED) {
          sendRateLimited()
          return
        }
        sendHistoryResponse(connection, type, response, undefined, echo)
      } catch (error) {
        wsLogger.error({ err: error }, 'Error handling history event')
        captureUnknown(error)
        sendHistoryResponse(connection, type, null, { error: HISTORY_FAILED }, echo)
      }
      return
    }

    // DocumentOccupancyExtension reads it; it is never relayed to the room.
    if (parsedPayload.msg === READING_MSG) return

    const verdict = decideStatelessRelay(parsedPayload)
    if (!verdict.relay) {
      statelessRelayDroppedTotal.inc({ reason: verdict.reason })
      wsLogger.warn(
        {
          documentName: document.name,
          // Attacker-controlled, and this arm exists to stop an amplifier.
          type: String(parsedPayload.type).slice(0, 64),
          ...(verdict.reason === 'oversized'
            ? { relayBytes: verdict.bytes, limit: MAX_STATELESS_RELAY_BYTES }
            : {})
        },
        'Refused stateless relay'
      )
      return
    }

    document.broadcastStateless(verdict.body)
  },

  // Type 6 never reaches onStateless: MessageReceiver relays it to every room
  // connection inline, so the allowlist above cannot see it. Rejecting here drops
  // this document connection (a CLOSE frame, not the socket) — safe only because
  // @hocuspocus/provider's MessageType has no 6, so nothing shipped sends one.
  async beforeHandleMessage({ update, documentName, socketId }: beforeHandleMessagePayload) {
    let type: number
    try {
      const message = new IncomingMessage(update)
      message.readVarString()
      type = message.readVarUint()
    } catch {
      return // a truncated frame stays the library's error path, not a new one
    }
    if (type === MessageType.Awareness && update.byteLength > MAX_AWARENESS_FRAME_BYTES) {
      wsAwarenessFramesDroppedTotal.inc()
      wsLogger.warn(
        { documentName, socketId, bytes: update.byteLength, limit: MAX_AWARENESS_FRAME_BYTES },
        'Refused an awareness frame over the size budget'
      )
      throw Object.assign(new Error('Awareness frame exceeds the size budget'), {
        reason: 'awareness-oversized'
      })
    }
    if (type !== MessageType.BroadcastStateless) return

    statelessRelayDroppedTotal.inc({ reason: 'broadcast-frame' })
    wsLogger.warn({ documentName, socketId }, 'Refused a client BroadcastStateless frame')
    throw Object.assign(new Error('BroadcastStateless is not accepted from clients'), {
      reason: 'stateless-broadcast-refused'
    })
  }
}

// First-edit identity anchor: when isDraft flips false, write the slug→documentId
// row so a reload resolves the same IndexedDB key + room. Bots that never edit
// stay row-less. Content still persists via the debounced store().
const firstEditMetadataExtension = {
  async onChange({
    document,
    documentName,
    context
  }: {
    document: {
      getMap: (name: string) => { get: (key: string) => unknown }
      broadcastStateless: (payload: string) => void
    }
    documentName: string
    context?: StoreDocumentContext
  }) {
    if (draftMetadataEnsured.has(document)) return
    if (document.getMap('metadata').get('isDraft')) return
    // Resolve the slug BEFORE claiming the once-guard. A slugless edit (a raw WS
    // client / dev token-parse edge — the webapp always sends one) must not poison
    // the guard. Otherwise a later slug-bearing edit on this doc could never anchor.
    const slug = context?.slug ?? ''
    if (!slug) return
    // Claimed before the await, so a failed anchor never retries. The worker's first
    // save then makes the row, owned by that save's editor and shown after a reload.
    draftMetadataEnsured.add(document)
    try {
      const { ownerId, email } = firstEditOwner(context?.user)
      const created = await ensureDraftDocumentMetadata(prisma, {
        documentId: documentName,
        slug,
        ownerId,
        email
      })
      if (created && ownerId) {
        // Every peer in the room, the creator included, holds a stale ownerId null.
        document.broadcastStateless(JSON.stringify({ type: 'owner', ownerId }))
        wsLogger.info({ documentName, ownerId }, 'First edit stamped owner')
      }
    } catch (err) {
      wsLogger.warn({ err, documentName }, 'First-edit metadata anchor failed')
    }
  }
}

// Multi-replica room-owner registry (#816): lets REST route live reads/writes
// straight to the collab replica holding a room. Disabled in single-replica dev
// unless an explicit advertise URL is configured.
const roomRegistryRedis = getRedisClient()
const roomRegistryEnabled =
  roomRegistryRedis !== null &&
  ((config.app.env === 'production' && config.redis.enabled) ||
    Boolean(config.hocuspocus.internalAdvertiseUrl))
const roomRegistryAdvertiseUrl = roomRegistryEnabled
  ? documentContent.resolveAdvertiseUrl({
      explicitUrl: config.hocuspocus.internalAdvertiseUrl,
      bindHost: config.hocuspocus.internalHttpHost,
      bindPort: config.hocuspocus.internalHttpPort
    })
  : null
const roomRegistry = roomRegistryAdvertiseUrl
  ? documentContent.createRoomRegistryWriter({
      redis: roomRegistryRedis,
      advertiseUrl: roomRegistryAdvertiseUrl,
      logger: wsLogger.child({ module: 'room-registry' })
    })
  : null

let shuttingDown = false
let shutdownExitCode = 0

const roomRegistryExtension = roomRegistry
  ? {
      async afterLoadDocument({ documentName }: { documentName: string }) {
        if (shuttingDown) return
        await roomRegistry.register(documentName)
      },
      async afterUnloadDocument({ documentName }: { documentName: string }) {
        await roomRegistry.unregister(documentName)
      }
    }
  : null

const baseConfig = HocuspocusConfig()
const serverConfig = {
  ...baseConfig,
  extensions: [
    ...baseConfig.extensions,
    metricsExtension,
    syncBytesExtension,
    contributorsExtension,
    statelessExtension,
    // Must follow firstEditMetadataExtension: both act on the update that clears
    // isDraft, and the awaited chain anchors the metadata row the binding needs.
    firstEditMetadataExtension,
    clientAuthorsExtension,
    ...(roomRegistryExtension ? [roomRegistryExtension] : [])
  ],

  async onConnect() {
    wsConnectionsTotal.inc()
  },

  async onAuthenticate({ token, documentName, connectionConfig }: onAuthenticatePayload) {
    // The first edit writes a row under this name, and a purge later deletes media by it.
    if (!documentIdField.safeParse(documentName).success) {
      wsAuthRejectionsTotal.inc({ reason: 'invalid-document-id' })
      throw new Error('Invalid document ID')
    }

    // The room id is the bare documentId. Resolve the user first, then deny
    // anonymous access to admin-set private documents at one choke point.
    const isProd = config.app.env === 'production'
    // Expired/invalid Supabase tokens on (re)connect are expected and high-volume:
    // reject them so the client refreshes, but don't capture them as errors.
    // Outside production the caller falls back to anonymous instead.
    const refuseInvalidToken = (): void => {
      if (!isProd) return
      wsLogger.info({ documentName }, 'Rejecting invalid/expired token')
      wsAuthRejectionsTotal.inc({ reason: 'invalid-token' })
      throw new Error('Invalid authentication token')
    }

    let user: SupabaseUser | null = null
    let slug = ''
    let deviceType = 'desktop'
    let tokenExp: number | undefined

    if (!token) {
      wsLogger.debug({ documentName }, 'No token provided - anonymous')
    } else {
      let tokenData: { slug?: string; deviceType?: string; accessToken?: string }
      try {
        const parsed: unknown = JSON.parse(token)
        if (!isRecord(parsed)) throw new Error('Token payload must be a JSON object')
        tokenData = parsed as { slug?: string; deviceType?: string; accessToken?: string }
        slug = typeof tokenData.slug === 'string' ? tokenData.slug : ''
        deviceType = typeof tokenData.deviceType === 'string' ? tokenData.deviceType : 'desktop'
      } catch (error) {
        // Malformed client tokens are client noise, not server faults — count without alerting GlitchTip.
        wsLogger.warn({ err: error, documentName }, 'Malformed WS auth token')
        refuseInvalidToken()
        user = null
        slug = ''
        deviceType = 'desktop'
        tokenData = {}
      }

      if (tokenData.accessToken) {
        const outcome = await verifySupabaseTokenOutcome(tokenData.accessToken)
        switch (outcome.kind) {
          case 'user': {
            // In every environment: the dev fallback below would admit it as anonymous.
            if (isConnectedAppToken(tokenData.accessToken)) {
              wsAuthRejectionsTotal.inc({ reason: 'connected-app' })
              throw new Error('Connected apps cannot open documents over WebSocket')
            }
            // The verify cache can return a token past its exp. Admitting it would arm
            // a zero-delay expiry close, and the tab would reconnect in a loop.
            const claimedExp = decodeJwtClaims(tokenData.accessToken)?.exp
            const exp = typeof claimedExp === 'number' ? claimedExp : undefined
            if (exp !== undefined && exp * 1000 <= Date.now()) {
              refuseInvalidToken()
              wsLogger.warn({ documentName }, 'Token already expired - allowing in dev')
              break
            }
            user = outcome.user
            tokenExp = exp
            wsLogger.debug({ userId: user.sub, documentName }, 'Token verified')
            break
          }
          case 'unavailable':
            // Keep slug/deviceType — only identity degrades to anonymous so a
            // transient auth outage cannot mint the wrong first-save slug.
            wsLogger.warn({ documentName }, 'Transient auth failure - degrading to anonymous')
            user = null
            break
          case 'invalid':
            user = null
            refuseInvalidToken()
            wsLogger.warn({ documentName }, 'Token verification failed - allowing in dev')
            break
          default: {
            const _exhaustive: never = outcome
            return _exhaustive
          }
        }
      }
    }

    // Privacy is read authoritatively from the DB (never trust the client). "Private"
    // means owner-only; anonymous and signed-in non-owners are rejected. A failed
    // lookup leaves `access` null and fails CLOSED (deny) rather than admitting as
    // public; a successful public-doc lookup still connects without auth.
    let access: WsDocumentAccessState | null = null
    try {
      // A tab that missed the purge close frame would reconnect on the old id and sync
      // its erased IndexedDB mirror back up. One SQL query reads both metadata and
      // tombstone, halving pool checkout pressure against DB_POOL_SIZE=5.
      access = await loadWsDocumentAccess(prisma, documentName)
    } catch (error) {
      wsLogger.warn({ err: error, documentName }, 'Private-doc lookup failed; denying connection')
    }

    const lookupFailed = access === null
    if (
      resolveWsAccess({
        isPrivate: access?.isPrivate ?? false,
        ownerId: access?.ownerId ?? null,
        user,
        lookupFailed,
        deleted: access?.deleted ?? false
      }) === 'deny'
    ) {
      // Same precedence as resolveWsAccess, so the label names the arm that denied.
      // `purged` splits out of `deleted` because a purged reconnect is a resurrection
      // attempt, not a visit to a trashed document.
      const reason = !access
        ? 'lookup-failed'
        : access.purged
          ? 'purged'
          : access.deleted
            ? 'deleted'
            : 'private'
      wsAuthRejectionsTotal.inc({ reason })
      wsLogger.info(
        {
          documentName,
          hasUser: Boolean(user),
          lookupFailed,
          deleted: access?.deleted ?? false,
          purged: access?.purged ?? false
        },
        'Denying WS connection to private/deleted/uncertain document'
      )
      throw new Error('Access denied for private document')
    }

    // Enforce the admin readOnly lock on the WRITE path. The client editor
    // honors it, but a raw WS client could otherwise write; owners keep edit
    // rights. v3 renamed the payload field: connectionConfig, NOT connection.
    if (access?.readOnly && user?.sub !== access.ownerId) {
      connectionConfig.readOnly = true
    }

    return { user, slug, documentId: documentName, deviceType, tokenExp, arrivedAt: Date.now() }
  }
}

const server = new Server(serverConfig, { maxPayload: MAX_WS_MESSAGE_BYTES })

// Hocuspocus 3.4.4 onDisconnect carries no close code, so read it on the socket (#729).
// Bun 1.4.4 sends 1009 over maxPayload but reports 1006 to the server's close event;
// the error code is the only trace. The ws package ships no types here.
type ClosableSocket = {
  once(event: 'close', listener: (code: number) => void): void
  once(event: 'error', listener: (error: { code?: unknown } | undefined) => void): void
}
server.webSocketServer.on('connection', (socket: ClosableSocket) => {
  let refusedCode: number | undefined
  socket.once('error', (error) => {
    if (error?.code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH') refusedCode = 1009
  })
  socket.once('close', (code) =>
    wsDisconnectsTotal.inc({ code: wsCloseCodeLabel(refusedCode ?? code) })
  )
})

// Read live counts at scrape time rather than tracking inc/dec, which drifts up
// forever: a load that failed before unload, or a socket rejected pre-auth whose
// onDisconnect never fires. The count is shared, so ws_active_connections and
// /health/websocket can never report different numbers.
setActiveDocumentsProvider(() => server.hocuspocus.documents.size)
setActiveConnectionsProvider(() => countActiveConnections(server.hocuspocus))
// A room with no entry yet counts 0, so a load in flight never inflates the sum.
setLoadedStateProvider(function* () {
  for (const document of server.hocuspocus.documents.values()) {
    yield loadedStateBytes.get(document) ?? 0
  }
})
seedWsAlertSeries()

server.listen()

if (!config.hocuspocus.sectionChangeLine) {
  wsLogger.info('Section change line reads disabled (DOC_SECTION_CHANGE_LINE=false)')
}

wsLogger.info({
  msg: '🚀 WebSocket Server started successfully',
  port: baseConfig.port,
  environment: config.app.env,
  url: `ws://localhost:${baseConfig.port}`,
  maxPayload: server.webSocketServer.options.maxPayload,
  bun: Bun.version
})

// Content injection and version ops both have to run where the live Y.Doc is, so
// the WS process serves their internal endpoints beside /metrics. REST reaches
// them over the docker network via HOCUSPOCUS_INTERNAL_URL; Traefik never routes
// this port.
const contentApply = documentContent.initWsApply({
  hocuspocus: server.hocuspocus,
  prisma,
  verifyServiceRole,
  logger: wsLogger.child({ module: 'document-content' })
})

const documentVersionOps = documentVersions.initWsOps({
  hocuspocus: server.hocuspocus,
  prisma,
  verifyServiceRole,
  logger: wsLogger.child({ module: 'document-versions' })
})
versionOps = documentVersionOps.ops

// Hono's route() copies a sub-app's routes but not its notFound handler. An
// unknown internal path would therefore fall to the framework default (plain
// text) unless the house envelope is re-declared on the parent.
const internalApp = new Hono()
// These routes run in the WS process, beside the live Y.Doc, so they are the ones
// most able to stall other people's typing. Registered before the routes, or Hono
// never wraps them. The /metrics arm below stays ahead of this dispatch.
internalApp.use('*', httpMetricsMiddleware())
internalApp.route('/', contentApply.app)
internalApp.route('/', documentVersionOps.app)
internalApp.notFound((c) =>
  c.json({ success: false, error: { message: 'Not found', code: 'NOT_FOUND' } }, 404)
)

// Dedicated internal port (NOT 4001 — that's the WS server's own port; a second
// listener there is a fatal EADDRINUSE). Off the Traefik route.
const INTERNAL_HTTP_PORT = config.hocuspocus.internalHttpPort
let internalServer: ReturnType<typeof Bun.serve>
try {
  internalServer = Bun.serve({
    port: INTERNAL_HTTP_PORT,
    hostname: config.hocuspocus.internalHttpHost,
    async fetch(req) {
      // Stays ahead of the Hono dispatch: Prometheus scrapes this cross-container
      // and the parent app now answers everything else with a 404 envelope.
      if (new URL(req.url).pathname === '/metrics') {
        return new Response(await metricsText(), {
          headers: { 'Content-Type': metricsContentType }
        })
      }
      return internalApp.fetch(req)
    }
  })
} catch (err) {
  // This listener binds AFTER server.listen(), so a mis-set port kills the
  // process once :4001 is already up — say why rather than dying on a raw throw.
  wsLogger.error(
    { err, port: INTERNAL_HTTP_PORT, hostname: config.hocuspocus.internalHttpHost },
    '❌ Failed to bind the internal HTTP listener (metrics, content apply, version ops)'
  )
  throw err
}

wsLogger.info({
  msg: '📊 Internal HTTP server started (metrics, content apply, version ops)',
  port: internalServer.port,
  url: `http://localhost:${internalServer.port}/metrics`,
  ...(roomRegistryAdvertiseUrl ? { roomRegistryAdvertiseUrl } : {})
})

const roomRegistryHeartbeat = roomRegistry
  ? setInterval(() => {
      const loaded = [...server.hocuspocus.documents.keys()]
      if (loaded.length === 0) return
      void roomRegistry.refreshMany(loaded)
    }, documentContent.ROOM_OWNER_HEARTBEAT_MS)
  : null

// Producer-side because enqueue lives here. The refresh keeps stranded
// claim-check payloads alive while their jobs wait out a worker outage (queue.ts
// refreshPendingStateKeyTtls). A 10 min interval against the 1h TTL leaves wide
// margin.
const STATE_KEY_TTL_REFRESH_INTERVAL_MS = 10 * 60 * 1000
const stateKeyTtlRefresh = setInterval(() => {
  refreshPendingStateKeyTtls()
    .then((refreshed) => {
      if (refreshed > 0) wsLogger.info({ refreshed }, 'Re-armed pending store-job state-key TTLs')
    })
    .catch((err) => wsLogger.warn({ err }, 'State-key TTL refresh failed'))
}, STATE_KEY_TTL_REFRESH_INTERVAL_MS)

// server.destroy() waits for every room to unload, so one wedged room holds it
// past the 30s stop_grace_period. SIGKILL then takes the queue drain, the DB
// close and the Sentry flush with it. The 25s leaves the tail room to finish.
const SERVER_DESTROY_TIMEOUT_MS = 25_000

// exitCode is 1 on a crash, so a crashed replica reports failure. Draining
// cleanly then exiting 0 hid every crash from Docker's restart policy and from
// `concurrently --kill-others-on-fail` in local development.
const shutdown = async (exitCode = 0) => {
  if (shuttingDown) {
    shutdownExitCode = Math.max(shutdownExitCode, exitCode)
    return
  }
  shuttingDown = true
  shutdownExitCode = Math.max(shutdownExitCode, exitCode)
  wsLogger.info('Shutting down WebSocket server gracefully...')

  try {
    clearInterval(stateKeyTtlRefresh)
    if (roomRegistryHeartbeat) clearInterval(roomRegistryHeartbeat)

    // Close WS and unload rooms cleanly before unregisterMany/internalServer.stop()
    // so no new room can load and re-register after unregister begins.
    // A rejection is caught here, not rethrown. The outer catch flushes Sentry
    // but skips the queue, DB and Redis close below — the tail this bound exists
    // to reach. A hang and a throw have to end the same way.
    const destroyOutcome = await withinTimeout(
      server
        .destroy()
        .then(() => null)
        .catch((err: unknown) => err ?? new Error('server.destroy() rejected')),
      SERVER_DESTROY_TIMEOUT_MS
    )

    if (roomRegistry) {
      await roomRegistry.unregisterMany([...server.hocuspocus.documents.keys()])
    }
    internalServer.stop()

    if (destroyOutcome === TIMED_OUT) {
      // A count only, never pad ids: it tells a room that never unloaded from a slow socket (#760).
      wsLogger.error(
        {
          timeoutMs: SERVER_DESTROY_TIMEOUT_MS,
          documentsLoaded: server.hocuspocus.getDocumentsCount()
        },
        'WebSocket server did not stop in time — continuing shutdown so queues, DB and Sentry still close'
      )
    } else if (destroyOutcome) {
      wsLogger.error(
        { err: destroyOutcome },
        'WebSocket server stop threw — continuing shutdown so queues, DB and Sentry still close'
      )
      captureUnknown(destroyOutcome)
    } else {
      wsLogger.info('WebSocket server stopped')
    }

    await closeQueues()
    await shutdownDatabase()
    await disconnectRedis()

    wsLogger.info('✅ WebSocket server shutdown complete')
    await flushObservability()
    process.exit(shutdownExitCode)
  } catch (err) {
    wsLogger.error({ err }, '❌ Error during shutdown')
    captureUnknown(err)
    await flushObservability()
    process.exit(1)
  }
}

// Wrapped: a bare handler receives the signal name, which would land in exitCode.
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())

process.on('unhandledRejection', (reason) => {
  wsLogger.error({ err: reason }, 'Unhandled promise rejection')
  captureUnknown(reason)
})
process.on('uncaughtException', (err) => {
  wsLogger.error({ err }, 'Uncaught exception — shutting down')
  captureUnknown(err)
  void shutdown(1)
})
