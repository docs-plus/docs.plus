import { afterEach, describe, expect, mock, test } from 'bun:test'

import * as realSupabase from '../../../../lib/supabase'
import * as realDocxImport from '../../domain/docxImport'

const realImportDocx = realDocxImport.importDocx
// Pass-through unless a test sets it, so other suites in this process keep the real parse.
let importDocxHook: typeof realImportDocx | null = null

mock.module('../../../../lib/supabase', () => ({
  ...realSupabase,
  getAnonClient: () => ({ auth: { getUser: stubGetUser } }),
  getServiceRoleClient: () => null
}))
mock.module('../../domain/docxImport', () => ({
  ...realDocxImport,
  importDocx: (...args: Parameters<typeof realImportDocx>) =>
    (importDocxHook ?? realImportDocx)(...args)
}))

import { Hono } from 'hono'
import type { Logger } from 'pino'

import { createMockPrisma, stubGetUser, TestServer } from '../../../../../tests/helpers/test-server'
import { createRouter } from '../../http/router'
import type { ImportResult } from '../../types'
import { minimalDocx } from '../fixtures'

const DOCUMENT_ID = 'abcdefghij123456789'
const OWNER = { Authorization: 'Bearer valid-test-token' }

const silentLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
  child: () => silentLogger
} as unknown as Logger

const createServer = () => {
  const prisma = createMockPrisma() as any
  prisma.documentMetadata.findUnique = async () => ({
    slug: 'garden',
    ownerId: 'user-123',
    deletedAt: null,
    isPrivate: false,
    readOnly: false
  })
  const app = new Hono()
  app.route(
    '/api/documents',
    createRouter({
      prisma,
      logger: silentLogger,
      mediaPublicBaseUrl: null,
      mediaCookieFor: () => null
    })
  )
  return new TestServer(app)
}

const upload = (server: TestServer, bytes: Buffer) =>
  server.upload(
    `/api/documents/${DOCUMENT_ID}/import`,
    new File([bytes], 'garden.docx'),
    'documentFile',
    OWNER
  )

const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`
// Deterministic varied ASCII paragraphs deflate reliably into (256 KiB, 400 KiB) across
// zlib implementations: crosses the 256 KiB large-import threshold without blowing test time.
const heavyDocx = () => {
  let state = 0x12345678
  const chunks: string[] = []
  for (let i = 0; i < 15_500; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    const a = state.toString(36).padStart(7, '0')
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    const b = state.toString(36).padStart(7, '0')
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    const c = state.toString(36).padStart(7, '0')
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    const d = state.toString(36).padStart(7, '0')
    chunks.push(paragraph(`${a} ${b} ${c} ${d}`))
  }
  return minimalDocx(chunks.join(''))
}

const result: ImportResult = {
  content: { type: 'doc', content: [{ type: 'heading', attrs: { level: 1 }, content: [] }] },
  title: 'Garden',
  warnings: []
}

describe('Document import — one at a time per process', () => {
  let pendingFinish: ((value: ImportResult) => void) | null = null
  let pendingRequest: Promise<unknown> | null = null

  afterEach(async () => {
    if (pendingFinish) {
      pendingFinish(result)
      pendingFinish = null
    }
    if (pendingRequest) {
      await pendingRequest.catch(() => {})
      pendingRequest = null
    }
    importDocxHook = null
  })

  test('a second import while one runs gets 503 IMPORT_BUSY, then the slot frees', async () => {
    let started!: () => void
    const running = new Promise<void>((resolve) => (started = resolve))
    importDocxHook = () => {
      started()
      return new Promise((resolve) => {
        pendingFinish = resolve
      })
    }
    const server = createServer()

    const first = upload(server, minimalDocx(paragraph('Garden')))
    pendingRequest = first
    await running

    const heavy = heavyDocx()
    expect(heavy.length).toBeGreaterThan(256 * 1024)
    expect(heavy.length).toBeLessThan(400 * 1024)
    const busy = await upload(server, heavy)
    expect(busy.status).toBe(503)
    expect(busy.headers.get('Retry-After')).toBe('10')
    expect((await busy.json()).error).toHaveProperty('code', 'IMPORT_BUSY')

    pendingFinish!(result)
    pendingFinish = null
    expect((await first).status).toBe(200)
    pendingRequest = null

    importDocxHook = async () => result
    expect((await upload(server, minimalDocx(paragraph('Garden')))).status).toBe(200)
  })

  test('an import that throws still frees the slot', async () => {
    importDocxHook = async () => {
      throw new Error('damaged')
    }
    const server = createServer()
    expect((await upload(server, minimalDocx(paragraph('Garden')))).status).toBe(422)

    importDocxHook = async () => result
    expect((await upload(server, minimalDocx(paragraph('Garden')))).status).toBe(200)
  })
})
