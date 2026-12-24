import { beforeEach, describe, expect, test } from 'bun:test'
import { Database } from '@hocuspocus/extension-database'
import { Hocuspocus } from '@hocuspocus/server'
import { TiptapTransformer } from '@hocuspocus/transformer'
import type { Logger } from 'pino'
import * as Y from 'yjs'

import { createMockPrisma, TestServer } from '../../../../../tests/helpers/test-server'
import { REQUIRE_LOADED_HEADER, ROOM_NOT_LOADED_CODE } from '../../../../lib/internalHop'
import { getMigrationSchema, migrationExtensions } from '../../../../lib/migration-extensions'
import { stripSnapshotMetadata } from '../../../../lib/snapshotMetadata'
import { createApplyContent } from '../../../document-content/infra/hocuspocusApply'
import { createInternalApp } from '../../http/internalApp'
import { createVersionOps } from '../../infra/versionOps'
import { appendBackupRow } from '../../infra/versionsStore'
import { MAX_VERSION_NUMBER } from '../../types'

const SERVICE_KEY = 'internal-versions-service-role-key'
const AUTH = { Authorization: `Bearer ${SERVICE_KEY}` }

const LIVE_DOC = 'liveVersionsDoc12AB'
const DRAFT_DOC = 'draftVersionsDoc1AB'
const REVERT_DOC = 'revertVersionsDocAB'
const INVALID_DOC = 'invalidTargetDocAB1'
const WEDGED_DOC = 'wedgedVersionsDocAB'
const MISSING_DOC = 'missingVersionsDocA'
const TOMBSTONED_DOC = 'tombstonedVersion1A'

const silentLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
  child: () => silentLogger
} as unknown as Logger

const heading = (text: string) => ({
  type: 'heading',
  attrs: { level: 1 },
  content: [{ type: 'text', text }]
})

const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })

const snapshotBytes = (content: Record<string, unknown>[]): Buffer<ArrayBuffer> =>
  Buffer.from(
    Y.encodeStateAsUpdate(
      TiptapTransformer.toYdoc({ type: 'doc', content }, 'default', migrationExtensions)
    )
  )

/** Mirrors the production Database `fetch` default for a document with no rows. */
const draftDefaultState = (): Uint8Array => {
  const ydoc = new Y.Doc()
  const meta = ydoc.getMap('metadata')
  meta.set('needsInitialization', true)
  meta.set('isDraft', true)
  return Y.encodeStateAsUpdate(ydoc)
}

const persistedState = (content: Record<string, unknown>[]): Uint8Array => {
  const ydoc = TiptapTransformer.toYdoc({ type: 'doc', content }, 'default', migrationExtensions)
  ydoc.getMap('metadata').set('isDraft', false)
  return Y.encodeStateAsUpdate(ydoc)
}

const decodeText = (state: Uint8Array): string => {
  const ydoc = new Y.Doc()
  Y.applyUpdate(ydoc, state)
  return JSON.stringify(TiptapTransformer.fromYdoc(ydoc, 'default'))
}

interface StoreCall {
  documentName: string
  state: Uint8Array
  context: Record<string, unknown>
}

// One ordered log for both write kinds. The backup is a Prisma insert and the
// restore is a Database store. Separate counters could not prove the order the
// whole "a dead worker still leaves the pre-restore state" claim rests on.
const events: string[] = []
const stores: StoreCall[] = []
const persisted = new Map<string, Uint8Array>()
const persistedVersions = new Map<string, number>()
const rejecting = new Set<string>()

const database = new Database({
  fetch: async ({ documentName }) => persisted.get(documentName) ?? draftDefaultState(),
  store: async ({ documentName, state, lastContext }) => {
    // The applier mutates this very object once transact resolves, so the
    // one-shot is only observable from a copy taken at store time.
    const snapshot = { ...(lastContext as Record<string, unknown>) }
    stores.push({ documentName, state, context: snapshot })
    events.push(`store:${typeof snapshot.versionName === 'string' ? snapshot.versionName : '-'}`)
    if (rejecting.has(documentName)) throw new Error('forced store failure')
    persisted.set(documentName, state)
    persistedVersions.set(documentName, (persistedVersions.get(documentName) ?? 0) + 1)
  }
})

// Production debounce values: `transact()` and `disconnect()` both store
// immediately, so nothing is left pending between tests.
const hocuspocus = new Hocuspocus({ extensions: [database], debounce: 10_000, maxDebounce: 60_000 })

/** The head-row read the commit wait polls, honouring `version: { gt }`. */
const headRowFrom =
  (read: (documentId: string) => { version: number; data: Uint8Array } | null) =>
  async (args: any) => {
    const head = read(args.where.documentId)
    const after = args.where.version?.gt
    if (!head || (after !== undefined && head.version <= after)) return null
    return { version: head.version, data: Buffer.from(head.data) }
  }

const metaRows = new Map<string, Record<string, unknown> | null>()
const versionRows = new Map<string, { version: number; data: Buffer }>()
const heads = new Map<string, { version: number; data: Buffer }>()
const backupRows: Record<string, any>[] = []

const prisma = createMockPrisma() as any
prisma.documentMetadata.findUnique = async (args: any) =>
  metaRows.get(args.where.documentId) ?? null
// A numeric version is a target-row read; anything else is a head read for the
// restore's commit wait, answered from what the store persisted.
const headRead = headRowFrom((documentId) => {
  const data = persisted.get(documentId)
  return data ? { version: persistedVersions.get(documentId) ?? 0, data } : null
})
prisma.documents.findFirst = async (args: any) =>
  typeof args.where.version === 'number'
    ? (versionRows.get(`${args.where.documentId}:${args.where.version}`) ?? null)
    : headRead(args)
// The head lock is the only raw query on this path; its single interpolation is
// the documentId.
prisma.$queryRaw = async (_strings: unknown, documentId: string) => {
  const head = heads.get(documentId)
  return head ? [head] : []
}
prisma.documents.create = async (args: any) => {
  backupRows.push(args.data)
  heads.set(args.data.documentId, { version: args.data.version, data: args.data.data })
  events.push(`backup:${args.data.version}`)
  return { version: args.data.version }
}

// The real strip runs here: it moved out of lib/queue, so importing it no
// longer boots BullMQ and Redis, and the test stopped carrying a copy.
const ops = createVersionOps({ hocuspocus, prisma, logger: silentLogger })

const app = createInternalApp({
  verifyServiceRole: (header) => header === `Bearer ${SERVICE_KEY}`,
  ops,
  hocuspocus,
  logger: silentLogger
})
const server = new TestServer(app)

/** The shape the WS process takes when its service-role key is unset. */
const closedServer = new TestServer(
  createInternalApp({ verifyServiceRole: () => false, ops, logger: silentLogger })
)

const checkpointPath = (documentId: string) => `/internal/documents/${documentId}/versions`
const restorePath = (documentId: string, version: number | string) =>
  `/internal/documents/${documentId}/versions/${version}/restore`

const liveMeta = (documentId: string, slug: string) => ({
  documentId,
  slug,
  ownerId: 'owner-9',
  email: 'owner@example.com',
  deletedAt: null
})

const named = (name: string) => stores.filter((call) => call.context.versionName === name)

beforeEach(() => {
  events.length = 0
  stores.length = 0
  backupRows.length = 0
})

describe('Internal version ops — authorization', () => {
  beforeEach(() => {
    metaRows.set(LIVE_DOC, liveMeta(LIVE_DOC, 'live-versions'))
    persisted.set(LIVE_DOC, persistedState([heading('Live')]))
  })

  test('the checkpoint route rejects a missing bearer and writes nothing', async () => {
    const response = await server.post(checkpointPath(LIVE_DOC), { name: 'nope' })

    expect(response.status).toBe(401)
    expect(events).toHaveLength(0)
  })

  test('the checkpoint route rejects a wrong bearer', async () => {
    const response = await server.post(
      checkpointPath(LIVE_DOC),
      { name: 'nope' },
      { Authorization: 'Bearer nope' }
    )

    expect(response.status).toBe(401)
    expect(events).toHaveLength(0)
  })

  test('the restore route rejects a missing bearer and writes nothing', async () => {
    const response = await server.post(restorePath(LIVE_DOC, 1), {})

    expect(response.status).toBe(401)
    expect(events).toHaveLength(0)
  })

  test('the restore route rejects a wrong bearer', async () => {
    const response = await server.post(restorePath(LIVE_DOC, 1), {}, { Authorization: 'nope' })

    expect(response.status).toBe(401)
    expect(events).toHaveLength(0)
  })

  test('both routes reject a bare user JWT', async () => {
    const jwt = { Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.user.jwt' }
    const checkpoint = await server.post(checkpointPath(LIVE_DOC), { name: 'nope' }, jwt)
    const restore = await server.post(restorePath(LIVE_DOC, 1), {}, jwt)

    expect([checkpoint.status, restore.status]).toEqual([401, 401])
    expect(events).toHaveLength(0)
  })

  test('both routes fail closed when the service-role key is unset', async () => {
    const checkpoint = await closedServer.post(checkpointPath(LIVE_DOC), { name: 'nope' }, AUTH)
    const restore = await closedServer.post(restorePath(LIVE_DOC, 1), {}, AUTH)

    expect([checkpoint.status, restore.status]).toEqual([401, 401])
    expect(events).toHaveLength(0)
  })

  test('an unknown internal path answers with the house 404 envelope', async () => {
    const response = await server.post('/internal/documents/nope/versions/x', {}, AUTH)
    const body = await response.json()

    expect(response.status).toBe(404)
    expect(body).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } })
  })
})

describe('Internal version ops — existence and validation', () => {
  beforeEach(() => {
    metaRows.set(MISSING_DOC, null)
    metaRows.set(TOMBSTONED_DOC, {
      ...liveMeta(TOMBSTONED_DOC, 'gone'),
      deletedAt: new Date()
    })
    metaRows.set(LIVE_DOC, liveMeta(LIVE_DOC, 'live-versions'))
  })

  test('a checkpoint on a document with no metadata row 404s', async () => {
    const response = await server.post(checkpointPath(MISSING_DOC), { name: 'nope' }, AUTH)

    expect(response.status).toBe(404)
    expect(events).toHaveLength(0)
  })

  test('a checkpoint on a tombstoned document 404s', async () => {
    const response = await server.post(checkpointPath(TOMBSTONED_DOC), { name: 'nope' }, AUTH)

    expect(response.status).toBe(404)
    expect(events).toHaveLength(0)
  })

  test('a restore on a tombstoned document 404s before it reads the target row', async () => {
    const response = await server.post(restorePath(TOMBSTONED_DOC, 1), {}, AUTH)

    expect(response.status).toBe(404)
    expect(events).toHaveLength(0)
  })

  test('a restore of a version the document does not have 404s', async () => {
    const response = await server.post(restorePath(LIVE_DOC, 99), {}, AUTH)

    expect(response.status).toBe(404)
    expect(events).toHaveLength(0)
  })

  test('a blank checkpoint name is a 400', async () => {
    const response = await server.post(checkpointPath(LIVE_DOC), { name: '  ' }, AUTH)
    const body = await response.json()

    expect(response.status).toBe(400)
    expect(body.error).toHaveProperty('code', 'VALIDATION_ERROR')
    expect(events).toHaveLength(0)
  })

  test('x-require-loaded: 1 refuses cold checkpoint and restore with 412 ROOM_NOT_LOADED without loading Y.Doc', async () => {
    const COLD_DOC = 'coldRequireLoaded1A'
    metaRows.set(COLD_DOC, liveMeta(COLD_DOC, 'cold-require-loaded'))
    persisted.set(COLD_DOC, persistedState([heading('Cold')]))
    versionRows.set(`${COLD_DOC}:1`, { version: 1, data: snapshotBytes([heading('Cold')]) })
    heads.set(COLD_DOC, { version: 1, data: snapshotBytes([heading('Cold')]) })

    const headers = { ...AUTH, [REQUIRE_LOADED_HEADER]: '1' }
    const cpCold = await server.post(checkpointPath(COLD_DOC), { name: 'Stale route' }, headers)
    const cpColdBody = await cpCold.json()
    expect(cpCold.status).toBe(412)
    expect(cpColdBody.error).toHaveProperty('code', ROOM_NOT_LOADED_CODE)

    const rsCold = await server.post(restorePath(COLD_DOC, 1), {}, headers)
    const rsColdBody = await rsCold.json()
    expect(rsCold.status).toBe(412)
    expect(rsColdBody.error).toHaveProperty('code', ROOM_NOT_LOADED_CODE)
    expect(events).toHaveLength(0)
    expect(hocuspocus.documents.has(COLD_DOC)).toBe(false)

    // Once the room is actually loaded on this replica, x-require-loaded: 1 succeeds.
    const held = await hocuspocus.openDirectConnection(COLD_DOC, { slug: 'cold-require-loaded' })
    try {
      const cpLoaded = await server.post(checkpointPath(COLD_DOC), { name: 'Live route' }, headers)
      expect(cpLoaded.status).toBe(200)
    } finally {
      await held.disconnect()
    }
  })

  test('a restore version past the int4 ceiling is a 400', async () => {
    const response = await server.post(restorePath(LIVE_DOC, MAX_VERSION_NUMBER + 1), {}, AUTH)

    expect(response.status).toBe(400)
    expect(events).toHaveLength(0)
  })
})

describe('Internal version ops — checkpoint', () => {
  beforeEach(() => {
    metaRows.set(LIVE_DOC, liveMeta(LIVE_DOC, 'live-versions'))
    persisted.set(LIVE_DOC, persistedState([heading('Live')]))
  })

  test('a live document mints exactly one store carrying the checkpoint name', async () => {
    const response = await server.post(checkpointPath(LIVE_DOC), { name: 'Release cut' }, AUTH)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.data).toEqual({ documentId: LIVE_DOC, name: 'Release cut' })
    expect(named('Release cut')).toHaveLength(1)
    expect(named('Release cut')[0].context).toMatchObject({
      versionTrigger: 'checkpoint',
      versionTriggeredBy: null,
      slug: 'live-versions',
      documentId: LIVE_DOC,
      deviceType: 'service'
    })
  })

  test('a checkpoint mints a single v4 store with a colon-free force key and no duplicate disconnect flush', async () => {
    await server.post(checkpointPath(LIVE_DOC), { name: 'Kept key' }, AUTH)

    expect(stores).toHaveLength(1)
    const stamped = named('Kept key')[0].context
    expect(stamped.versionTrigger).toBe('checkpoint')
    expect(stamped.versionTriggeredBy).toBeNull()
    expect(typeof stamped.versionForceKey).toBe('string')
    expect(stamped.versionForceKey as string).not.toContain(':')
  })

  test('a draft document is refused and no store carries the checkpoint stamp', async () => {
    metaRows.set(DRAFT_DOC, liveMeta(DRAFT_DOC, 'draft-versions'))
    persisted.delete(DRAFT_DOC)

    const response = await server.post(checkpointPath(DRAFT_DOC), { name: 'nope' }, AUTH)
    const body = await response.json()

    expect(response.status).toBe(422)
    expect(body.error).toHaveProperty('code', 'DRAFT_DOCUMENT')
    // The release disconnect still flushes the untouched draft here; production's
    // store() drops it on the isDraft guard. What must never happen is a stamped
    // store, because commit() is the only thing that names a row.
    expect(stores.every((call) => call.context.versionName === undefined)).toBe(true)
    expect(stores.every((call) => call.context.versionTrigger === undefined)).toBe(true)
    expect(backupRows).toHaveLength(0)
  })
})

describe('Internal version ops — restore', () => {
  beforeEach(() => {
    metaRows.set(REVERT_DOC, liveMeta(REVERT_DOC, 'revert-versions'))
    persisted.set(REVERT_DOC, persistedState([heading('Head'), paragraph('unsaved')]))
    heads.set(REVERT_DOC, { version: 2, data: snapshotBytes([heading('Head')]) })
    versionRows.set(`${REVERT_DOC}:2`, {
      version: 2,
      data: snapshotBytes([heading('Target'), paragraph('older body')])
    })
  })

  test('the pre-restore backup is committed before the restore store', async () => {
    const response = await server.post(restorePath(REVERT_DOC, 2), {}, AUTH)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.data).toEqual({ documentId: REVERT_DOC, restoredFrom: 2, backupVersion: 3 })

    const backupAt = events.indexOf('backup:3')
    const restoreAt = events.indexOf('store:Restored version 2')
    expect(backupAt).toBeGreaterThanOrEqual(0)
    expect(restoreAt).toBeGreaterThanOrEqual(0)
    expect(backupAt).toBeLessThan(restoreAt)
  })

  test('the backup row names the restore it precedes and is not a user checkpoint', async () => {
    await server.post(restorePath(REVERT_DOC, 2), {}, AUTH)

    expect(backupRows).toHaveLength(1)
    expect(backupRows[0]).toMatchObject({
      documentId: REVERT_DOC,
      version: 3,
      commitMessage: 'Before restore of version 2',
      trigger: 'revert-backup',
      triggeredBy: null,
      contributors: []
    })
  })

  test('the live document ends up holding the target version content', async () => {
    await server.post(restorePath(REVERT_DOC, 2), {}, AUTH)

    const text = decodeText(persisted.get(REVERT_DOC) as Uint8Array)
    expect(text).toContain('Target')
    expect(text).not.toContain('unsaved')
  })

  // A two-user merge leaves these behind. The pad fills them, so restore must too.
  const block = (type: string, ...content: Record<string, unknown>[]) => ({ type, content })
  const hollowShapes: [string, Record<string, unknown>][] = [
    ['an empty bullet list', block('bulletList')],
    ['an empty ordered list', block('orderedList')],
    ['an empty task list', block('taskList')],
    ['an empty blockquote', block('blockquote')],
    ['an empty table', block('table')],
    ['an empty list item', block('bulletList', block('listItem'))],
    ['an empty task item', block('taskList', block('taskItem'))],
    ['an empty table cell', block('table', block('tableRow', block('tableCell')))],
    ['an empty table header', block('table', block('tableRow', block('tableHeader')))],
    [
      'an item with only a sub-list',
      block(
        'bulletList',
        block('listItem', block('bulletList', block('listItem', paragraph('kept'))))
      )
    ],
    [
      'an item with only a quote',
      block('orderedList', block('listItem', block('blockquote', paragraph('kept'))))
    ],
    ['an empty list inside a quote', block('blockquote', block('bulletList'))]
  ]

  test.each(hollowShapes)('restores a version with %s', async (_shape, hollow) => {
    versionRows.set(`${REVERT_DOC}:2`, {
      version: 2,
      data: snapshotBytes([heading('Target'), hollow, paragraph('after')])
    })

    const response = await server.post(restorePath(REVERT_DOC, 2), {}, AUTH)

    expect(response.status).toBe(200)
    const text = decodeText(persisted.get(REVERT_DOC) as Uint8Array)
    expect(() => getMigrationSchema().nodeFromJSON(JSON.parse(text)).check()).not.toThrow()
    expect(text).toContain('after')
    if (JSON.stringify(hollow).includes('kept')) expect(text).toContain('kept')
  })

  // The table plugin removes a table with no cell from view, so the pad draws one.
  test('restores an empty table with the one cell the pad draws', async () => {
    versionRows.set(`${REVERT_DOC}:2`, {
      version: 2,
      data: snapshotBytes([heading('Target'), block('table')])
    })

    await server.post(restorePath(REVERT_DOC, 2), {}, AUTH)

    const restored = getMigrationSchema().nodeFromJSON(
      JSON.parse(decodeText(persisted.get(REVERT_DOC) as Uint8Array))
    )
    const table = restored.child(1)
    expect([table.childCount, table.child(0).childCount]).toEqual([1, 1])
    expect(table.child(0).child(0).type.name).toBe('tableCell')
  })

  test.each([
    [
      'a paragraph as a list child',
      [heading('Target'), block('bulletList', paragraph('stray'))],
      'Invalid content for node bulletList'
    ],
    [
      'text as a quote child, next to an empty list',
      [heading('Target'), block('bulletList'), block('blockquote', { type: 'text', text: 'x' })],
      'Invalid content for node blockquote'
    ],
    ['an empty list but no title', [block('bulletList')], 'level-1 heading']
  ])('still refuses a version with %s', async (_reason, content, detail) => {
    versionRows.set(`${REVERT_DOC}:2`, { version: 2, data: snapshotBytes(content) })

    const response = await server.post(restorePath(REVERT_DOC, 2), {}, AUTH)
    const body = await response.json()

    expect(response.status).toBe(422)
    expect(body.error.message).toContain(detail)
    expect(events).toHaveLength(0)
    expect(backupRows).toHaveLength(0)
  })

  test('a target the current schema cannot express is a 422 with zero writes', async () => {
    metaRows.set(INVALID_DOC, liveMeta(INVALID_DOC, 'invalid-target'))
    versionRows.set(`${INVALID_DOC}:1`, {
      version: 1,
      data: snapshotBytes([paragraph('no title heading')])
    })

    const response = await server.post(restorePath(INVALID_DOC, 1), {}, AUTH)
    const body = await response.json()

    expect(response.status).toBe(422)
    expect(body.error).toHaveProperty('code', 'UNPROCESSABLE_ENTITY')
    expect(body.error.message).toContain('level-1 heading')
    expect(events).toHaveLength(0)
    expect(backupRows).toHaveLength(0)
  })

  test('undecodable target bytes are a 422 with zero writes', async () => {
    metaRows.set(INVALID_DOC, liveMeta(INVALID_DOC, 'invalid-target'))
    versionRows.set(`${INVALID_DOC}:2`, { version: 2, data: Buffer.from([9, 9, 9, 9]) })

    const response = await server.post(restorePath(INVALID_DOC, 2), {}, AUTH)

    expect(response.status).toBe(422)
    expect(events).toHaveLength(0)
    expect(backupRows).toHaveLength(0)
  })
})

describe('Internal version ops — store failure & v4 recovery', () => {
  test('a rejecting store yields the crafted 500, lands the backup, and recovers once the fault clears', async () => {
    metaRows.set(WEDGED_DOC, liveMeta(WEDGED_DOC, 'wedged-versions'))
    persisted.set(WEDGED_DOC, persistedState([heading('Head')]))
    heads.set(WEDGED_DOC, { version: 1, data: snapshotBytes([heading('Head')]) })
    versionRows.set(`${WEDGED_DOC}:1`, { version: 1, data: snapshotBytes([heading('Target')]) })
    rejecting.add(WEDGED_DOC)

    const first = await server.post(restorePath(WEDGED_DOC, 1), {}, AUTH)
    const firstBody = await first.json()

    expect(first.status).toBe(500)
    expect(firstBody.error.code).toBe('INTERNAL_SERVER_ERROR')
    expect(firstBody.error.message).toContain('wedged')
    expect(backupRows[0]).toMatchObject({
      version: 2,
      commitMessage: 'Before restore of version 1'
    })

    // Hocuspocus v4 clears debouncer runningExecutions in finally, so clearing the
    // store fault lets the next restore succeed instead of staying wedged.
    rejecting.delete(WEDGED_DOC)
    const storesBefore = stores.length

    const second = await server.post(restorePath(WEDGED_DOC, 1), {}, AUTH)

    expect(second.status).toBe(200)
    expect(stores.length).toBeGreaterThan(storesBefore)
    expect(backupRows).toHaveLength(2)
  })
})

describe('Internal version ops — the store worker lags (#229)', () => {
  const WORKER_LAG_MS = 150

  /** One room host shared by restore and content apply, with a worker that commits late. */
  const laggingRoomHost = (documentId: string) => {
    const head: { version: number; data: Uint8Array } = {
      version: 2,
      data: stripSnapshotMetadata(snapshotBytes([heading('Title'), paragraph('current')]))
    }
    const oldRow = { version: 1, data: snapshotBytes([heading('Title'), paragraph('old')]) }

    // The store hook only enqueues; the worker merges raw onto the head later,
    // as production does. The unload then leaves a window where the next open
    // reads a head without the restore.
    const hocuspocus = new Hocuspocus({
      extensions: [
        new Database({
          fetch: async () => head.data,
          store: async ({ state }) => {
            setTimeout(() => {
              head.data = stripSnapshotMetadata(Y.mergeUpdates([head.data, state]))
              head.version += 1
            }, WORKER_LAG_MS)
          }
        })
      ],
      debounce: 10_000,
      maxDebounce: 60_000
    })
    const laggingPrisma = createMockPrisma() as any
    laggingPrisma.documentMetadata.findUnique = async () => liveMeta(documentId, 'lagging-doc')
    const headRead = headRowFrom(() => head)
    laggingPrisma.documents.findFirst = async (args: any) =>
      typeof args.where.version === 'number'
        ? args.where.version === oldRow.version
          ? oldRow
          : null
        : headRead(args)
    laggingPrisma.$queryRaw = async () => [{ version: head.version, data: Buffer.from(head.data) }]
    laggingPrisma.documents.create = async (args: any) => {
      head.version = args.data.version
      head.data = new Uint8Array(args.data.data)
      return { version: args.data.version }
    }

    const deps = { hocuspocus, prisma: laggingPrisma, logger: silentLogger }
    const applyContent = createApplyContent(deps)
    return {
      hocuspocus,
      revert: () => createVersionOps(deps).revertOp(documentId, oldRow.version, { actorId: 'a-1' }),
      replace: () =>
        applyContent({
          documentId,
          mode: 'replace',
          content: { type: 'doc', content: [heading('Title'), paragraph('after')] },
          version: { trigger: 'api', triggeredBy: null }
        }),
      settledTexts: async () => {
        await new Promise((resolve) => setTimeout(resolve, WORKER_LAG_MS * 3))
        const ydoc = new Y.Doc()
        Y.applyUpdate(ydoc, head.data)
        const json = TiptapTransformer.fromYdoc(ydoc, 'default') as {
          content: Record<string, any>[]
        }
        return json.content.map((node) => node.content?.[0]?.text)
      }
    }
  }

  test('a cold-room restore, then a replace, end with one body', async () => {
    const host = laggingRoomHost('laggingRestoreDocAB')

    const reverted = await host.revert()
    const applied = await host.replace()

    expect(reverted.status).toBe('reverted')
    expect(applied.status).toBe('applied')
    expect(await host.settledTexts()).toEqual(['Title', 'after'])
  })

  // The history.revert path: the requester holds the room, so the restore
  // cannot wait for its own commit. Only the shared pending record saves the
  // replace that opens cold after the holder leaves.
  test('a held-room restore, then a cold replace, end with one body', async () => {
    const documentId = 'laggingHeldRestoreA'
    const host = laggingRoomHost(documentId)

    const held = await host.hocuspocus.openDirectConnection(documentId, { slug: 'lagging-doc' })
    const reverted = await host.revert()
    await held.disconnect()
    const applied = await host.replace()

    expect(reverted.status).toBe('reverted')
    expect(applied.status).toBe('applied')
    expect(await host.settledTexts()).toEqual(['Title', 'after'])
  })
})

describe('appendBackupRow — purge guard & DocumentEditor upsert', () => {
  test('refuses to resurrect a purged document when head is missing (#362)', async () => {
    let created = 0
    const purgedPrisma = createMockPrisma() as any
    purgedPrisma.$queryRaw = async () => []
    purgedPrisma.documentPurgeTombstone.findUnique = async () => ({ documentId: 'purged-doc' })
    purgedPrisma.documents.create = async () => {
      created += 1
      return { version: 1, createdAt: new Date() }
    }

    const outcome = await appendBackupRow(purgedPrisma, {
      documentId: 'purged-doc',
      snapshot: snapshotBytes([heading('Ghost')]),
      name: 'Before restore of version 1',
      triggeredBy: null,
      contributors: []
    })

    expect(outcome.ok).toBe(false)
    expect(created).toBe(0)
  })

  test('records drained UUID contributors and actor in DocumentEditor', async () => {
    const editorSql: string[] = []
    const editorIds: unknown[][] = []
    const alice = '22222222-2222-4222-8222-222222222222'
    const bob = '33333333-3333-4333-8333-333333333333'
    const editorPrisma = createMockPrisma() as any
    editorPrisma.$queryRaw = async () => [{ version: 1, data: snapshotBytes([heading('Head')]) }]
    editorPrisma.$executeRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?')
      if (sql.includes('"DocumentEditor"')) {
        editorSql.push(sql)
        editorIds.push(values)
      }
      return 1
    }
    editorPrisma.documents.create = async () => ({
      version: 2,
      createdAt: new Date('2026-12-19T12:00:00Z')
    })

    const outcome = await appendBackupRow(editorPrisma, {
      documentId: 'backup-editors-doc',
      snapshot: snapshotBytes([heading('Head'), paragraph('unsaved')]),
      name: 'Before restore of version 1',
      triggeredBy: bob,
      contributors: [alice]
    })

    expect(outcome).toEqual({ ok: true, version: 2 })
    expect(editorSql).toHaveLength(1)
    expect(editorIds[0]).toContainEqual([alice, bob])
  })
})
