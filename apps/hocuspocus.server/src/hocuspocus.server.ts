import './lib/instrument'
import './config/env' // validate env first (fail-fast at boot)

import type {
  beforeHandleMessagePayload,
  onAuthenticatePayload,
  onStatelessPayload
} from '@hocuspocus/server'
import { Hocuspocus } from '@hocuspocus/server'

import { ensureDraftDocumentMetadata } from './api/services/documents.service'
import { config } from './config/env'
import HocuspocusConfig from './config/hocuspocus.config'
import { clientAuthorsExtension } from './extensions/client-authors.extension'
import { contributorsExtension } from './extensions/contributors.extension'
import { syncBytesExtension } from './extensions/syncBytes.extension'
import { createBaseInternalApp } from './http/internalApp'
import { isConnectionEvicted, isRoomSealed } from './lib/accessRealtime'
import { verifyServiceRole, verifySupabaseTokenOutcome } from './lib/auth'
import { startBunHocuspocusServer } from './lib/bunHocuspocusServer'
import { firstEditOwner } from './lib/documentAccess'
import { mirrorOwnedDocumentAccessBestEffort } from './lib/documentAccessMirror'
import { countActiveConnections } from './lib/health'
import { historySection, wsHistoryReadPort } from './lib/history-stateless'
import { captureUnknown } from './lib/instrument'
import { createLiveSnapshotApp } from './lib/liveSnapshotRoute'
import { loadedStateBytes } from './lib/loadedStateBytes'
import { wsLogger } from './lib/logger'
import {
  httpMetricsMiddleware,
  metricsContentType,
  metricsText,
  sizeClass
} from './lib/metrics/registry'
import {
  documentContentApplyTotal,
  documentLoadDuration,
  documentPersistDuration,
  seedWsAlertSeries,
  setActiveConnectionsProvider,
  setActiveDocumentsProvider,
  setLoadedStateProvider,
  statelessRelayDroppedTotal,
  wsAuthRejectionsTotal,
  wsAwarenessFramesDroppedTotal,
  wsAwarenessUpdatesTotal,
  wsBackpressureDropsTotal,
  wsCloseCodeLabel,
  wsConnectionsTotal,
  wsDisconnectsTotal,
  wsMessagesTotal,
  ydocUpdateBytes
} from './lib/metrics/ws'
import { prisma, shutdownDatabase } from './lib/prisma'
import { createProcessLifecycle } from './lib/processLifecycle'
import { closeQueues, refreshPendingStateKeyTtls } from './lib/queue'
import { disconnectRedis, getRedisClient } from './lib/redis'
import { createRevertCooldown } from './lib/revertCooldown'
import { TIMED_OUT, withinTimeout } from './lib/withinTimeout'
import { loadWsDocumentAccess } from './lib/wsAccess'
import * as documentContent from './modules/document-content'
import { MAX_WS_MESSAGE_BYTES } from './modules/document-content/types'
import * as documentVersions from './modules/document-versions'
import {
  createWsRoomProtocol,
  type WsRoomProtocol,
  type WsRoomProtocolPorts
} from './modules/ws-protocol'
import type { StoreDocumentContext } from './types/queue.types'

// Bracket load/store hooks keyed by the Document object. WeakMap means an aborted
// load that never reaches the `after` hook is GC'd instead of leaking a timer.
const loadStartedAt = new WeakMap<object, number>()
const storeStartedAt = new WeakMap<object, number>()

// Anchor a draft's slug->documentId row exactly once per loaded doc. The key is
// the Document object, so the entry GC's on unload (no manual cleanup, no
// unbounded growth).
const draftMetadataEnsured = new WeakSet<object>()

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
      const anchored = await ensureDraftDocumentMetadata(prisma, {
        documentId: documentName,
        slug,
        ownerId,
        email
      })
      if (anchored.created) {
        if (ownerId) {
          // Mirror every owned document into public.document_access for RLS parity.
          void mirrorOwnedDocumentAccessBestEffort({ documentId: documentName, ownerId })
          // Every peer in the room, the creator included, holds a stale ownerId null.
          document.broadcastStateless(JSON.stringify({ type: 'owner', ownerId }))
          wsLogger.info({ documentName, ownerId }, 'First edit stamped owner')
        }
        if (anchored.renamed && anchored.slug) {
          document.broadcastStateless(JSON.stringify({ type: 'draftSlug', slug: anchored.slug }))
          wsLogger.info(
            { documentName, requestedSlug: slug, assignedSlug: anchored.slug },
            'First edit reassigned held draft slug'
          )
        }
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

const roomRegistryExtension = roomRegistry
  ? {
      async afterLoadDocument({ documentName }: { documentName: string }) {
        if (lifecycle.isDraining()) return
        await roomRegistry.register(documentName)
      },
      async afterUnloadDocument({ documentName }: { documentName: string }) {
        await roomRegistry.unregister(documentName)
      }
    }
  : null

// Bound right after `initWsOps` (strictly before `startBunHocuspocusServer`) so
// `wsProtocol` can be constructed ahead of `hocuspocus` without a TDZ forward reference.
let revertOp: WsRoomProtocolPorts['revertVersion'] | null = null

const wsProtocol: WsRoomProtocol = createWsRoomProtocol({
  isProduction: config.app.env === 'production',
  sectionChangeLineEnabled: config.hocuspocus.sectionChangeLine,
  verifyToken: verifySupabaseTokenOutcome,
  loadDocumentAccess: (documentId, userId) => loadWsDocumentAccess(prisma, documentId, userId),
  roomState: { isRoomSealed, isConnectionEvicted },
  historyRead: wsHistoryReadPort,
  sectionReader: historySection,
  revertCooldown: createRevertCooldown(roomRegistryRedis),
  revertVersion: (documentId, targetVersion, params) => {
    if (!revertOp) {
      return Promise.reject(new Error('Document version ops not initialized'))
    }
    return revertOp(documentId, targetVersion, params)
  },
  metrics: {
    wsAuthRejectionsTotal,
    wsMessagesTotal,
    wsAwarenessFramesDroppedTotal,
    statelessRelayDroppedTotal
  },
  logger: wsLogger,
  captureUnknown
})

const base = HocuspocusConfig({ isDraining: () => lifecycle.isDraining() })
const hocuspocus = new Hocuspocus({
  ...base.hocuspocusConfig,
  extensions: [
    ...base.hocuspocusConfig.extensions,
    metricsExtension,
    syncBytesExtension,
    contributorsExtension,
    {
      onStateless: (payload: onStatelessPayload) => wsProtocol.onStateless(payload),
      beforeHandleMessage: (payload: beforeHandleMessagePayload) =>
        wsProtocol.beforeHandleMessage(payload)
    },
    // Must follow firstEditMetadataExtension: both act on the update that clears
    // isDraft, and the awaited chain anchors the metadata row the binding needs.
    firstEditMetadataExtension,
    clientAuthorsExtension,
    ...(roomRegistryExtension ? [roomRegistryExtension] : [])
  ],

  async onConnect() {
    wsConnectionsTotal.inc()
  },

  onAuthenticate: (payload: onAuthenticatePayload) => wsProtocol.onAuthenticate(payload)
})

// Content injection and version ops both have to run where the live Y.Doc is, so
// the WS process serves their internal endpoints beside /metrics. REST reaches
// them over the docker network via HOCUSPOCUS_INTERNAL_URL; Traefik never routes
// this port. Wired strictly before listening so `wsProtocol` holds a live revert
// op before the socket accepts its first connection.
const contentApply = documentContent.initWsApply({
  hocuspocus,
  prisma,
  redis: roomRegistryRedis,
  verifyServiceRole,
  logger: wsLogger.child({ module: 'document-content' }),
  onApplyMetric: (labels) => documentContentApplyTotal.inc(labels)
})

const documentVersionOps = documentVersions.initWsOps({
  hocuspocus,
  prisma,
  redis: roomRegistryRedis,
  verifyServiceRole,
  logger: wsLogger.child({ module: 'document-versions' })
})
revertOp = (documentId, targetVersion, params) =>
  documentVersionOps.ops.revertOp(documentId, targetVersion, params)

// Read live counts at scrape time rather than tracking inc/dec, which drifts up
// forever: a load that failed before unload, or a socket rejected pre-auth whose
// onDisconnect never fires. The count is shared, so ws_active_connections and
// /health/websocket can never report different numbers.
setActiveDocumentsProvider(() => hocuspocus.documents.size)
setActiveConnectionsProvider(() => countActiveConnections(hocuspocus))
// A room with no entry yet counts 0, so a load in flight never inflates the sum.
setLoadedStateProvider(function* () {
  for (const document of hocuspocus.documents.values()) {
    yield loadedStateBytes.get(document) ?? 0
  }
})
seedWsAlertSeries()

const wsServer = startBunHocuspocusServer({
  hocuspocus,
  port: base.port,
  maxPayloadLength: MAX_WS_MESSAGE_BYTES,
  healthHandler: base.createHealthHandler(hocuspocus),
  onClose: (code) => {
    wsDisconnectsTotal.inc({ code: wsCloseCodeLabel(code) })
  },
  onBackpressureDrop: () => {
    wsBackpressureDropsTotal.inc()
    wsLogger.warn('Closing WebSocket connection: send backpressure limit exceeded')
  }
})

if (!config.hocuspocus.sectionChangeLine) {
  wsLogger.info('Section change line reads disabled (DOC_SECTION_CHANGE_LINE=false)')
}

wsLogger.info({
  msg: '🚀 WebSocket Server started successfully',
  port: wsServer.port,
  environment: config.app.env,
  url: `ws://localhost:${wsServer.port}`,
  maxPayload: wsServer.maxPayloadLength,
  syncBudgetBytes: config.hocuspocus.syncBudgetBytes,
  bun: Bun.version
})

const liveSnapshotApp = createLiveSnapshotApp({
  hocuspocus,
  verifyServiceRole,
  logger: wsLogger.child({ module: 'live-snapshot' })
})

// Hono's route() copies a sub-app's routes but not its notFound handler;
// `createBaseInternalApp` declares the house 404/500 envelope once on the parent.
const internalApp = createBaseInternalApp({
  logger: wsLogger,
  errorLabel: 'Internal HTTP threw'
})
// These routes run in the WS process, beside the live Y.Doc, so they are the ones
// most able to stall other people's typing. Registered before the routes, or Hono
// never wraps them. The /metrics arm below stays ahead of this dispatch.
internalApp.use('*', httpMetricsMiddleware())
internalApp.route('/', contentApply.app)
internalApp.route('/', documentVersionOps.app)
internalApp.route('/', liveSnapshotApp)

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
      const loaded = [...hocuspocus.documents.keys()]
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

// One Traefik health-check interval (5s in docker-compose.prod.yml) plus 1s margin.
// /health returns 503 immediately on shutdown, so waiting here lets Traefik mark this
// replica down before server.destroy() closes sockets and stops the port (#709).
const DRAIN_WAIT_MS = 6_000
// server.destroy() waits for every room to unload, so one wedged room holds it
// past the 30s stop_grace_period. SIGKILL then takes the queue drain, the DB
// close and the Sentry flush with it. 6s drain + 20s destroy + 2s internal HTTP = 28s < 30s.
const SERVER_DESTROY_TIMEOUT_MS = 20_000
// Bounds in-flight internal HTTP requests (content apply / version ops) before
// closing queues, DB, and Redis inside the 30s stop_grace_period.
const INTERNAL_HTTP_DRAIN_TIMEOUT_MS = 2_000

// exitCode is 1 on a crash, so a crashed replica reports failure. Draining
// cleanly then exiting 0 hid every crash from Docker's restart policy and from
// `concurrently --kill-others-on-fail` in local development.
const lifecycle = createProcessLifecycle({
  name: 'WebSocket server',
  logger: wsLogger,
  onShutdown: async ({ exitCode }) => {
    wsLogger.info(
      {
        documentsLoaded: hocuspocus.getDocumentsCount(),
        activeConnections: countActiveConnections(hocuspocus)
      },
      'Draining WebSocket server...'
    )

    clearInterval(stateKeyTtlRefresh)
    if (roomRegistryHeartbeat) clearInterval(roomRegistryHeartbeat)

    // De-advertise live rooms immediately so REST stops routing new internal hops
    // to this draining replica while WS rooms flush and unload.
    if (roomRegistry) {
      await roomRegistry.unregisterMany([...hocuspocus.documents.keys()])
    }

    // Hold the port open while /health answers 503 so Traefik stops routing new
    // upgrades here before sockets close. Skip on crash (exitCode !== 0).
    if (exitCode === 0) {
      await new Promise((resolve) => setTimeout(resolve, DRAIN_WAIT_MS))
    }

    // Stop accepting new upgrades while active sockets stay open for flush and unload.
    wsServer.stopAccepting()

    // A rejection is caught here, not rethrown. The outer catch flushes Sentry
    // but skips the queue, DB and Redis close below — the tail this bound exists
    // to reach. A hang and a throw have to end the same way.
    const destroyOutcome = await withinTimeout(
      hocuspocus
        .destroy()
        .then(() => null)
        .catch((err: unknown) => err ?? new Error('hocuspocus.destroy() rejected')),
      SERVER_DESTROY_TIMEOUT_MS
    )

    await wsServer.closeAll()

    if (roomRegistry && hocuspocus.documents.size > 0) {
      await roomRegistry.unregisterMany([...hocuspocus.documents.keys()])
    }

    if (destroyOutcome === TIMED_OUT) {
      // Counts only, never pad ids: tells a room that never unloaded from a slow socket (#760, #709).
      wsLogger.error(
        {
          timeoutMs: SERVER_DESTROY_TIMEOUT_MS,
          documentsLoaded: hocuspocus.getDocumentsCount(),
          activeConnections: countActiveConnections(hocuspocus)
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

    // Stop accepting new internal requests and wait for in-flight content/version
    // hops to finish before tearing down queues, DB, and Redis.
    const internalDrainOutcome = await withinTimeout(
      internalServer.stop(),
      INTERNAL_HTTP_DRAIN_TIMEOUT_MS
    )
    if (internalDrainOutcome === TIMED_OUT) {
      wsLogger.warn(
        {
          timeoutMs: INTERNAL_HTTP_DRAIN_TIMEOUT_MS,
          pendingRequests: internalServer.pendingRequests
        },
        'Internal HTTP server did not drain in time — continuing shutdown'
      )
    }

    await closeQueues()
    await shutdownDatabase()
    await disconnectRedis()
  }
})
lifecycle.install()
