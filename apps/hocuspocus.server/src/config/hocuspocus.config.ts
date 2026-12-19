import type { Extension, fetchPayload, Hocuspocus, storePayload } from '@hocuspocus/server'
import { TiptapTransformer } from '@hocuspocus/transformer'
import * as Y from 'yjs'
import { Database } from '@hocuspocus/extension-database'
import { Throttle } from '@hocuspocus/extension-throttle'
import { Redis as RedisExtension } from '@hocuspocus/extension-redis'
import { Logger } from '@hocuspocus/extension-logger'

import { Prisma } from '../generated/prisma/client'
import { checkEnvBoolean, generateRandomId } from '../utils'
import { config } from './env'
import { isRoomSealed } from '../lib/accessRealtime'
import { fanOutContentChange } from '../lib/contentChangeFanout'
import { drainContributorsAcrossReplicas } from '../lib/contributors'
import { firstEditOwner } from '../lib/documentAccess'
import { mirrorOwnedDocumentAccessBestEffort as defaultMirrorOwnedDocumentAccess } from '../lib/documentAccessMirror'
import { resolveBaseSaveSlug, upsertFirstSaveMetadata } from '../lib/firstSaveMetadata'
import { sectionCaches } from '../lib/historySectionCache'
import {
  buildStoreJobId as defaultBuildStoreJobId,
  enqueueStoreDocument as defaultEnqueueStoreDocument
} from '../lib/queue'
import { getRedisClient } from '../lib/redis'
import { lockDocumentStore } from '../lib/lockDocumentStore'
import {
  isDocumentPurged,
  type PersistSnapshotResult,
  persistSnapshot
} from '../lib/persistSnapshot'
import { withUniqueSlug } from '../lib/slug'
import { resolveStoreAttribution } from '../lib/versionAttribution'
import { loadedStateBytes } from '../lib/loadedStateBytes'
import { documentHeadBytes, documentStoreOutcomeTotal } from '../lib/metrics/registry'
import {
  documentPersistFallbackTotal,
  documentSnapshotBytes,
  documentStoreRejectionsTotal
} from '../lib/metrics/ws'
import { createWsHealthHandler } from '../lib/bunHocuspocusServer'
import { RedisSubscriberExtension } from '../extensions/redis-subscriber.extension'
import { DocumentOccupancyExtension } from '../extensions/document-occupancy.extension'
import { DocumentViewsExtension } from '../extensions/document-views.extension'
import { TokenExpiryExtension } from '../extensions/token-expiry.extension'
import { checkDatabaseHealth, prisma } from '../lib/prisma'
import { captureDegraded, captureUnknown } from '../lib/instrument'
import { dbLogger } from '../lib/logger'
import {
  hasLegacyMediaNodes,
  isOldSchema,
  renameMediaNodes,
  transformNestedToFlat
} from '../lib/schema-migration'
import { migrationExtensions } from '../lib/migration-extensions'
import { toBufferView, toUint8ArrayView, withYdoc } from '../lib/ydoc'
import type { MachineVersionTrigger, StoreDocumentContext } from '../types'

const getServerName = () => `${config.app.name}_${generateRandomId(4)}`

// Both run on the load and save paths. A metric that throws there must not fail a load
// or wedge the store debouncer, so each one swallows its own error.
const noteLoadedBytes = (document: object, bytes: number) => {
  try {
    loadedStateBytes.set(document, bytes)
  } catch {
    // The gauge reads 0 for this room instead.
  }
}

const noteFallbackHead = (saved: PersistSnapshotResult) => {
  try {
    documentStoreOutcomeTotal.inc({ outcome: saved.outcome })
    // Kept heads and purged drops write no new version row.
    if (saved.outcome !== 'unchanged' && saved.outcome !== 'purged') {
      documentHeadBytes.observe(saved.versionData.byteLength)
    }
  } catch {
    // The save is durable; only its count and size sample are lost.
  }
}

const generateDefaultState = () =>
  withYdoc(null, (ydoc) => {
    const ymeta = ydoc.getMap('metadata')
    ymeta.set('needsInitialization', true)
    ymeta.set('isDraft', true)
    return Y.encodeStateAsUpdate(ydoc)
  })

// A rebuilt CRDT has fresh item identities. Serving that CRDT without persisting
// lets a returning client (IndexedDB cache of a previous rebuild) merge two
// independent rebuilds and duplicate the document. Exactly one rebuild may
// ever exist. The store lock and the FOR UPDATE re-read make replicas agree on it.
async function persistMigratedSnapshot(
  documentName: string,
  baseVersion: number,
  migrated: Buffer<ArrayBuffer>
): Promise<Uint8Array> {
  try {
    let inserted = false
    const result = await prisma.$transaction(async (tx) => {
      await lockDocumentStore(tx, documentName)
      const rows = await tx.$queryRaw<{ version: number; data: Uint8Array }[]>`
        SELECT version, data FROM "Documents"
        WHERE "documentId" = ${documentName}
        ORDER BY version DESC
        LIMIT 1
        FOR UPDATE
      `
      const head = rows[0] ?? null
      // Drop racing cold migrations on a permanently purged document (#362).
      if (!head && (await isDocumentPurged(tx, documentName))) return migrated
      // Someone advanced the doc first (another replica's migration or a live
      // save): serve THEIR bytes and retry migration on a later load.
      if (head && head.version > baseVersion) return toUint8ArrayView(head.data)

      await tx.documents.create({
        data: {
          documentId: documentName,
          commitMessage: 'Schema migration',
          // Named but nobody asked for it, so retention is allowed to thin it.
          trigger: 'schema-migration' satisfies MachineVersionTrigger,
          version: (head?.version ?? 0) + 1,
          data: migrated
        },
        select: { version: true }
      })
      inserted = true
      return migrated
    })
    if (inserted) sectionCaches.evictDocument(documentName)
    return result
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const winner = await prisma.documents.findFirst({
        where: { documentId: documentName },
        orderBy: { version: 'desc' },
        select: { data: true }
      })
      if (winner?.data) return toUint8ArrayView(winner.data)
    }
    throw err
  }
}

export interface HocuspocusConfigOptions {
  isDraining?: () => boolean
  enqueueStoreDocument?: typeof defaultEnqueueStoreDocument
  buildStoreJobId?: typeof defaultBuildStoreJobId
  mirrorOwnedDocumentAccess?: typeof defaultMirrorOwnedDocumentAccess
}

const configureExtensions = ({
  enqueueStoreDocument = defaultEnqueueStoreDocument,
  buildStoreJobId = defaultBuildStoreJobId,
  mirrorOwnedDocumentAccess = defaultMirrorOwnedDocumentAccess
}: Pick<
  HocuspocusConfigOptions,
  'enqueueStoreDocument' | 'buildStoreJobId' | 'mirrorOwnedDocumentAccess'
> = {}): {
  extensions: Extension[]
  redisWired: boolean
} => {
  const extensions: Extension[] = []
  // Stated here, never found by scanning the array: a dependency that renames its
  // exported class must break the import, not flip a probe to 'disabled'.
  let redisWired = false

  if (config.hocuspocus.throttle.enabled) {
    extensions.push(
      new Throttle({
        throttle: config.hocuspocus.throttle.attempts,
        banTime: config.hocuspocus.throttle.banTime
      })
    )
  }

  if (config.hocuspocus.logger.enabled) {
    const log = config.hocuspocus.logger
    extensions.push(
      new Logger({
        onLoadDocument: log.onLoadDocument,
        onChange: log.onChange,
        onConnect: log.onConnect,
        onDisconnect: log.onDisconnect,
        onUpgrade: log.onUpgrade,
        onRequest: log.onRequest,
        onDestroy: log.onDestroy,
        onConfigure: log.onConfigure
      })
    )
  }

  if (config.app.env === 'production' && config.redis.enabled) {
    // @hocuspocus/extension-redis opens its own connection. Mirror db, password
    // and tls from buildRedisConfig (lib/redis.ts), or the sync layer and the
    // queues reach a different DB or authenticate differently.
    const redisOptions: any = {
      host: config.redis.host || 'localhost',
      port: config.redis.port,
      // Native option in extension-redis 4.10+ (#726): skip the 1 s sleep after each
      // direct-connection store. The unload grace stays at disconnectDelay (1000 ms).
      storeDelay: 0,
      options: {
        db: config.redis.db,
        password: config.redis.password,
        tls: config.redis.tls ? {} : undefined
      }
    }

    extensions.push(new RedisExtension(redisOptions))
    redisWired = true
  }

  extensions.push(
    new Database({
      async fetch({ documentName, document }: fetchPayload) {
        try {
          const doc = await prisma.documents.findFirst({
            where: { documentId: documentName },
            orderBy: { version: 'desc' },
            select: { data: true, version: true }
          })

          const rawState = doc?.data ?? generateDefaultState()

          // Controlled by ENABLE_SCHEMA_MIGRATION env var — remove after all docs migrated.
          if (doc?.data && checkEnvBoolean(process.env.ENABLE_SCHEMA_MIGRATION)) {
            try {
              const pmJson = withYdoc(
                rawState,
                (ydoc) =>
                  TiptapTransformer.fromYdoc(ydoc, 'default') as Record<string, unknown> | null
              )

              if (pmJson && (isOldSchema(pmJson) || hasLegacyMediaNodes(pmJson))) {
                dbLogger.info(
                  { documentName },
                  'On-load schema migration: nested→flat + media node rename'
                )
                const migrated = renameMediaNodes(transformNestedToFlat(pmJson))
                const newYdoc = TiptapTransformer.toYdoc(migrated, 'default', migrationExtensions)
                let migratedState: Buffer<ArrayBuffer>
                try {
                  migratedState = toBufferView(Y.encodeStateAsUpdate(newYdoc))
                } finally {
                  newYdoc.destroy()
                }
                const served = await persistMigratedSnapshot(
                  documentName,
                  doc.version,
                  migratedState
                )
                noteLoadedBytes(document, served.byteLength)
                return served
              }
            } catch (migrationErr) {
              dbLogger.warn(
                { err: migrationErr, documentName },
                'Schema migration failed, serving original'
              )
            }
          }

          noteLoadedBytes(document, rawState.byteLength)
          return rawState
        } catch (err) {
          dbLogger.error({ err }, 'Error fetching document data')
          captureUnknown(err)
          // Never $disconnect() the shared pool here — one document's transient
          // fetch error would tear the pool out from under every concurrent
          // query. `pg` evicts broken clients per-connection on its own.
          throw err
        }
      },

      async store(data: storePayload) {
        const { documentName, state, lastContext, document } = data
        const versionContext: StoreDocumentContext = lastContext ?? {}

        // Dropping here avoids enqueueing a flush after the seal lands. Queued or
        // fallback saves that race the seal drop on the tombstone in persistSnapshot (#362).
        if (isRoomSealed(document)) {
          dbLogger.info({ documentName }, 'Dropped store for a sealed (deleted) room')
          return
        }

        // Metadata rides the live doc — read it O(1). Decoding the snapshot
        // here (the old path) rebuilt the whole CRDT on the WS event loop and
        // stalled every connection on the instance. The worker strips the
        // metadata keys off the snapshot instead.
        const meta = document.getMap('metadata')

        if (meta.get('isDraft')) return

        // A named save carried on the context leaves the doc's bytes alone, so
        // the flush that follows it re-encodes to the same jobId and dedupes.
        let commitMessage: string
        if (typeof versionContext.versionName === 'string') {
          commitMessage = versionContext.versionName
        } else {
          const commitMessageValue = meta.get('commitMessage')
          commitMessage = typeof commitMessageValue === 'string' ? commitMessageValue : ''
          // Consume the one-shot restore label. Left on the live doc, the label
          // would stamp every later autosave as a named checkpoint (exempt from
          // pruning) until page reload. Runs before enqueue so the queue-down
          // fallback consumes it too; server-origin deletes don't re-trigger saves.
          if (commitMessage) meta.delete('commitMessage')
        }

        // Drain once, above the try: the fallback below must ship the same ids,
        // and a second drain there would find an empty set.
        const contributors = await drainContributorsAcrossReplicas(
          document,
          documentName,
          getRedisClient()
        )
        const attribution = resolveStoreAttribution(versionContext, commitMessage, contributors)
        const stateBuffer: Buffer = state
        noteLoadedBytes(document, stateBuffer.byteLength)
        // Observed above the try so the queue-down fallback is counted too. Both
        // arms persist these same bytes.
        documentSnapshotBytes.observe(stateBuffer.byteLength)

        try {
          await enqueueStoreDocument({
            jobId: buildStoreJobId(documentName, stateBuffer, attribution.forceKey),
            documentName,
            state: stateBuffer,
            context: lastContext,
            commitMessage: attribution.commitMessage,
            trigger: attribution.trigger ?? undefined,
            triggeredBy: attribution.triggeredBy,
            viaApp: attribution.viaApp,
            contributors: attribution.contributors
          })
        } catch (err) {
          // Fallback: direct DB save when the enqueue fails while the redlock
          // was held (Redis OOM window, producer command timeout). A hard
          // Redis outage never reaches here — extension-redis aborts the
          // store chain first and persistence pauses until Redis returns.
          try {
            // Everything here is inside the try, metric and logger included. A
            // throw from any of them escapes store() and wedges the debouncer
            // exactly like a failed save would.
            documentPersistFallbackTotal.inc()
            dbLogger.warn({ err, documentName }, 'Queue unavailable, falling back to direct save')
            captureDegraded('queue-fallback', err, { extra: { documentName } })

            const baseSlug = resolveBaseSaveSlug(versionContext.slug, documentName)
            const owner = firstEditOwner(versionContext.user)

            // Multiple Hocuspocus instances may hit this fallback simultaneously
            // (redlock can lapse mid-store), so it merges with the locked head through
            // the worker's own write. A plain insert of divergent state would clobber.
            const saveMergedVersion = () =>
              withUniqueSlug(baseSlug, (candidateSlug) =>
                persistSnapshot(prisma, {
                  documentId: documentName,
                  incoming: toUint8ArrayView(stateBuffer),
                  commitMessage: attribution.commitMessage,
                  trigger: attribution.trigger,
                  triggeredBy: attribution.triggeredBy,
                  viaApp: attribution.viaApp,
                  contributors: attribution.contributors,
                  forced: Boolean(attribution.forceKey),
                  skipUnchanged: config.docStore.skipUnchanged,
                  onFirstSave: (tx) =>
                    upsertFirstSaveMetadata(tx, {
                      documentId: documentName,
                      slug: candidateSlug,
                      title: baseSlug,
                      ...owner
                    })
                })
              )

            let saved: PersistSnapshotResult
            try {
              saved = await saveMergedVersion()
              noteFallbackHead(saved)
            } catch (raceErr) {
              // The advisory lock serializes every writer on this image, so a P2002
              // now comes from one that skips it, such as an older image in a rolling
              // deploy. Re-run ONCE, so the newer head re-merges this delta forward.
              // Re-merge, never serve-the-winner: that would drop this instance's edits.
              if (
                raceErr instanceof Prisma.PrismaClientKnownRequestError &&
                raceErr.code === 'P2002'
              ) {
                try {
                  saved = await saveMergedVersion()
                  noteFallbackHead(saved)
                } catch (retryErr) {
                  // A third writer landed between the retry's re-read and its
                  // insert. Give up on this flush rather than loop; the next
                  // debounced save carries the same cumulative state forward.
                  if (!(
                    retryErr instanceof Prisma.PrismaClientKnownRequestError &&
                    retryErr.code === 'P2002'
                  )) {
                    throw retryErr
                  }
                  documentStoreRejectionsTotal.inc({ reason: 'version-collision' })
                  dbLogger.warn(
                    { err: retryErr, documentName },
                    'Fallback save lost the version race twice - flush dropped'
                  )
                  // Nothing was written, so skip the success log below.
                  return
                }
              } else {
                throw raceErr
              }
            }

            if (saved.outcome === 'purged') {
              dbLogger.info({ documentName }, 'Dropped fallback save for a purged document')
              return
            }

            dbLogger.info({ documentName }, 'Document saved via fallback (direct DB)')
            sectionCaches.evictDocument(documentName)
            if (saved.isFirst && saved.createdSlug && owner.ownerId) {
              void mirrorOwnedDocumentAccess({
                documentId: documentName,
                ownerId: owner.ownerId
              }).catch((mirrorErr) => {
                dbLogger.error(
                  { err: mirrorErr, documentName },
                  'Failed to mirror owned document access on fallback first save'
                )
              })
            }
            if (saved.outcome !== 'unchanged') {
              void fanOutContentChange({
                documentId: documentName,
                contributors: attribution.contributors,
                actorId: attribution.triggeredBy
              }).catch(() => {})
            }
          } catch (dbErr) {
            // Never rethrow. Hocuspocus's debouncer caches the rejected promise under
            // onStoreDocument-<docName> for the process lifetime, so this room stops saving
            // AND unloading, and its stuck Y.Doc holds up every other room's flush. The inner
            // try is here because a throw from the metric, logger or Sentry wedges it the same way.
            try {
              documentStoreRejectionsTotal.inc({ reason: 'fallback-save-failed' })
              dbLogger.error(
                { err: dbErr, documentName },
                'Fallback save failed - document may be lost'
              )
              captureUnknown(dbErr)
            } catch {
              // Reporting failed too. Returning quietly still beats a wedge.
            }
          }
        }
      }
    })
  )

  if (config.redis.enabled) {
    extensions.push(new RedisSubscriberExtension())
  }

  extensions.push(new TokenExpiryExtension())

  if (config.supabase.url && config.supabase.serviceRoleKey) {
    extensions.push(new DocumentViewsExtension())
    dbLogger.info('Document view tracking enabled')

    // Same gate: the Last left stamp is a service-role RPC, and without it the
    // occupancy set has nothing to mute.
    extensions.push(new DocumentOccupancyExtension())
    dbLogger.info('Document occupancy tracking enabled')
  }

  return { extensions, redisWired }
}

export default ({
  isDraining = () => false,
  enqueueStoreDocument,
  buildStoreJobId,
  mirrorOwnedDocumentAccess
}: HocuspocusConfigOptions = {}) => {
  // Build extensions ONCE. Re-invoking configureExtensions() (the old onListen did)
  // opens a second set of Redis/DB connections that are never closed — a leak.
  const { extensions, redisWired } = configureExtensions({
    enqueueStoreDocument,
    buildStoreJobId,
    mirrorOwnedDocumentAccess
  })
  return {
    hocuspocusConfig: {
      name: getServerName(),
      extensions,
      // Pin 30 s dead-socket timeout; Hocuspocus v4 defaults to 60 s.
      timeout: 30_000,
      debounce: 10_000, // 10 seconds - wait for user to stop typing
      maxDebounce: 60_000 // 60 seconds - force save even if user keeps typing (prevents data loss)
    },
    port: config.hocuspocus.port,
    redisWired,
    createHealthHandler: (hocuspocus: Hocuspocus) =>
      createWsHealthHandler({
        hocuspocus,
        redisWired,
        isDraining,
        checkDatabaseHealth
      })
  }
}
