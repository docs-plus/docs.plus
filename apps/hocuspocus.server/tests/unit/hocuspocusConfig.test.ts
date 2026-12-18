import { beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'

import type { EnqueueStoreDocumentParams, StoreDocumentContext } from '../../src/types'

import { Database } from '@hocuspocus/extension-database'
import * as Y from 'yjs'

import { type DocumentAccessEvent, handleDocumentAccessEvent } from '../../src/lib/accessRealtime'
import { recordContributor } from '../../src/lib/contributors'
import { documentStoreRejectionsTotal } from '../../src/lib/metrics/ws'

// `src/lib/queue.ts` opens Redis lazily, so the store hook's queue collaborators
// are injected via HocuspocusConfig options instead of a process-global mock.module.
// The stub job id stays a pure function of the bytes for dedupe assertions.
const enqueued: EnqueueStoreDocumentParams[] = []
const jobIdFor = (documentName: string, state: Uint8Array) =>
  `doc-${documentName.replaceAll(':', '_')}-${state.byteLength}-${Bun.hash(state).toString(36)}`

// Armed by the wedge test to drive the store hook down its fallback path and
// then out the far side. Null everywhere else, so the other suites see a queue
// and a database that behave.
let enqueueFailure: Error | null = null
let transactionFailure: Error | null = null
let dbHealthy = true
let dbHealthChecks = 0

// `mock.module` is process-global and outlives this file, so every remaining
// export is stubbed to throw by name. Omitting them hands a later-loaded suite
// `undefined` and a "not a function" thrown nowhere near the cause.
const notStubbed = (name: string, module: string) => () => {
  throw new Error(`src/lib/${module}.${name} is mocked out by tests/unit/hocuspocusConfig.test.ts`)
}

// The Prisma client is a Proxy, so spyOn cannot reach $transaction — the module
// is replaced instead. Only the store hook's fallback path uses it here.
mock.module('../../src/lib/prisma', () => ({
  prisma: {
    $transaction: async () => {
      if (transactionFailure) throw transactionFailure
      throw new Error('prisma.$transaction is mocked out by tests/unit/hocuspocusConfig.test.ts')
    }
  },
  checkDatabaseHealth: async () => {
    dbHealthChecks += 1
    return dbHealthy
  },
  shutdownDatabase: notStubbed('shutdownDatabase', 'prisma')
}))

const DOCUMENT_NAME = 'aB3dEfGhIjKlMnOpQrS'
const BYTES = Buffer.from([1, 2, 3, 4])
const OTHER_BYTES = Buffer.from([9, 8, 7, 6, 5])

let HocuspocusConfigFactory: typeof import('../../src/config/hocuspocus.config').default
let store: (
  document: Y.Doc,
  context: StoreDocumentContext,
  state?: Buffer
) => Promise<void | undefined>

beforeAll(async () => {
  const { default: HocuspocusConfig } = await import('../../src/config/hocuspocus.config')
  HocuspocusConfigFactory = HocuspocusConfig
  const database = HocuspocusConfig({
    buildStoreJobId: jobIdFor,
    enqueueStoreDocument: async (params: EnqueueStoreDocumentParams) => {
      if (enqueueFailure) throw enqueueFailure
      enqueued.push(params)
    }
  }).extensions.find((extension: unknown) => {
    return extension instanceof Database
  }) as { configuration: { store: (data: unknown) => Promise<void> } }

  store = (document, context, state = BYTES) =>
    database.configuration.store({ documentName: DOCUMENT_NAME, state, context, document })
})

beforeEach(() => {
  enqueued.length = 0
  enqueueFailure = null
  transactionFailure = null
  dbHealthy = true
  dbHealthChecks = 0
})

const liveDoc = (metadata: Record<string, unknown> = {}) => {
  const document = new Y.Doc()
  const meta = document.getMap('metadata')
  for (const [key, value] of Object.entries(metadata)) meta.set(key, value)
  // The two Document methods the access handler calls. The room has no sockets.
  return Object.assign(document, { broadcastStateless: () => {}, getConnections: () => [] })
}

const accessEvent = (
  document: Y.Doc,
  event: Pick<DocumentAccessEvent, 'deleted' | 'purged'>
): void =>
  handleDocumentAccessEvent(
    document as unknown as Parameters<typeof handleDocumentAccessEvent>[0],
    DOCUMENT_NAME,
    {
      documentId: DOCUMENT_NAME,
      ownerId: 'owner-1',
      timestamp: new Date().toISOString(),
      ...event
    }
  )

const rejectionsFor = async (reason: string): Promise<number> => {
  const { values } = await documentStoreRejectionsTotal.get()
  return values.find((entry) => entry.labels.reason === reason)?.value ?? 0
}

describe('store hook — version name', () => {
  test('a context name wins and never touches the live metadata map', async () => {
    const document = liveDoc({ commitMessage: 'from the map' })

    await store(document, { versionName: 'Before restore of version 3' })

    expect(enqueued[0]?.commitMessage).toBe('Before restore of version 3')
    expect(document.getMap('metadata').get('commitMessage')).toBe('from the map')
  })

  test('the metadata label is used and consumed when the context carries no name', async () => {
    const document = liveDoc({ commitMessage: 'Restored version 3' })

    await store(document, { user: { sub: 'owner-1' } })

    expect(enqueued[0]?.commitMessage).toBe('Restored version 3')
    expect(document.getMap('metadata').get('commitMessage')).toBeUndefined()
  })
})

describe('store hook — attribution', () => {
  test('a live save defaults to websocket and credits the connected user', async () => {
    await store(liveDoc(), { user: { sub: 'owner-1' } })

    expect(enqueued[0]?.trigger).toBe('websocket')
    expect(enqueued[0]?.triggeredBy).toBe('owner-1')
  })

  test('an explicit null triggeredBy is not re-derived from the connection user', async () => {
    await store(liveDoc(), { user: { sub: 'owner-1' }, versionTriggeredBy: null })

    expect(enqueued[0]?.triggeredBy).toBeNull()
  })

  test('contributors recorded since the previous save ride the job once', async () => {
    const document = liveDoc()
    recordContributor(document, { user: { sub: 'alice' } })
    recordContributor(document, { user: { sub: 'bob' } })

    await store(document, { user: { sub: 'alice' } })
    await store(document, { user: { sub: 'alice' } }, OTHER_BYTES)

    expect(enqueued[0]?.contributors).toEqual(['alice', 'bob'])
    expect(enqueued[1]?.contributors).toEqual([])
  })
})

describe('store hook — job id', () => {
  test('a force key suffixes the job id and keeps it colon-free', async () => {
    await store(liveDoc(), { versionForceKey: 'k1a2b3' })

    expect(enqueued[0]?.jobId).toBe(`${jobIdFor(DOCUMENT_NAME, BYTES)}-k1a2b3`)
    expect(enqueued[0]?.jobId).not.toContain(':')
  })

  test('the same context and bytes dedupe, and the kept force key survives the one-shot', async () => {
    const context: StoreDocumentContext = {
      user: { sub: 'owner-1' },
      versionName: 'Checkpoint',
      versionTrigger: 'checkpoint',
      versionTriggeredBy: 'actor-9',
      versionForceKey: 'k1a2b3'
    }

    await store(liveDoc(), context)
    await store(liveDoc(), context)
    expect(enqueued[1]?.jobId).toBe(enqueued[0]!.jobId)

    // What the applier leaves behind once the checkpoint transaction resolves:
    // name and trigger absent, triggeredBy present-but-null, force key kept.
    delete context.versionName
    delete context.versionTrigger
    context.versionTriggeredBy = null
    await store(liveDoc(), context, OTHER_BYTES)

    const flush = enqueued[2]!
    expect(flush.commitMessage).toBe('')
    expect(flush.trigger).toBe('websocket')
    expect(flush.triggeredBy).toBeNull()
    expect(flush.jobId).not.toBe(enqueued[0]!.jobId)
    expect(flush.jobId).toBe(`${jobIdFor(DOCUMENT_NAME, OTHER_BYTES)}-k1a2b3`)
    expect(flush.jobId).not.toBe(jobIdFor(DOCUMENT_NAME, OTHER_BYTES))
  })
})

describe('store hook — a failed save must not wedge the debouncer', () => {
  test('a dead queue plus a dead database still resolves, and the next save lands', async () => {
    const before = await rejectionsFor('fallback-save-failed')
    enqueueFailure = new Error('queue unavailable')
    transactionFailure = new Error('database unavailable')

    // Hocuspocus caches the store promise per document and never clears a
    // rejected one. Throwing here would stop this room saving — and unloading —
    // for the process lifetime.
    expect(await store(liveDoc(), {})).toBeUndefined()
    expect(await rejectionsFor('fallback-save-failed')).toBe(before + 1)

    enqueueFailure = null
    transactionFailure = null
    await store(liveDoc(), {}, OTHER_BYTES)

    expect(enqueued).toHaveLength(1)
    expect(enqueued[0]?.jobId).toBe(jobIdFor(DOCUMENT_NAME, OTHER_BYTES))
  })
})

describe('store hook — sealed room', () => {
  test('a purge seals the room, so the close-time flush enqueues nothing', async () => {
    const document = liveDoc()
    accessEvent(document, { deleted: true, purged: true })

    await store(document, {})

    expect(enqueued).toHaveLength(0)
  })

  // Trash keeps every Documents row, so dropping this flush would only lose the last edits.
  test('a soft delete closes the room but still flushes', async () => {
    const document = liveDoc()
    accessEvent(document, { deleted: true })

    await store(document, {})

    expect(enqueued).toHaveLength(1)
  })

  test('a restore after a purge unseals the same room', async () => {
    const document = liveDoc()
    accessEvent(document, { deleted: true, purged: true })
    accessEvent(document, { deleted: false })

    await store(document, {})

    expect(enqueued).toHaveLength(1)
  })
})

describe('onRequest — draining health probes (#709)', () => {
  const probe = async (onRequest: (data: unknown) => Promise<unknown>, url: string) => {
    let statusCode = 0
    let body = ''
    const response = {
      writeHead: (code: number) => {
        statusCode = code
      },
      end: (chunk: string) => {
        body = chunk
      }
    }
    const instance = { documents: new Map() }
    // Hocuspocus short-circuits default HTTP handling when onRequest rejects.
    await onRequest({ request: { url }, response, instance }).catch(() => {})
    return { statusCode, body: JSON.parse(body) as Record<string, unknown> }
  }

  test('/health and /health/ready return 503 immediately while draining without querying Postgres', async () => {
    let draining = false
    const { onRequest } = HocuspocusConfigFactory({ isDraining: () => draining })

    const liveHealth = await probe(onRequest, '/health')
    expect(liveHealth.statusCode).toBe(200)
    expect(liveHealth.body.status).toBe('ok')

    const liveReady = await probe(onRequest, '/health/ready')
    expect(liveReady.statusCode).toBe(200)
    expect(liveReady.body.status).toBe('ready')
    expect(dbHealthChecks).toBe(1)

    draining = true

    const drainingHealth = await probe(onRequest, '/health')
    expect(drainingHealth.statusCode).toBe(503)
    expect(drainingHealth.body).toEqual({ status: 'draining' })

    const drainingReady = await probe(onRequest, '/health/ready')
    expect(drainingReady.statusCode).toBe(503)
    expect(drainingReady.body).toEqual({ status: 'draining' })
    expect(dbHealthChecks).toBe(1)
  })
})
