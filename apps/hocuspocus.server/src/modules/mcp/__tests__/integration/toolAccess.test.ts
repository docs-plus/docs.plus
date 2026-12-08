import { beforeEach, describe, expect, test } from 'bun:test'
import { createMcpHandler } from '@modelcontextprotocol/server'
import type { Logger } from 'pino'

import { createMockPrisma } from '../../../../../tests/helpers/test-server'
import { createServerFactory } from '../../http/serverFactory'
import { notFoundText } from '../../tools/toolContext'
import type { ChatStore, DocumentRecord } from '../../types'

const OWNER = 'owner-1'
const CALLER = 'caller-2'

const makeLogger = () => {
  const errors: Array<{ meta: Record<string, unknown>; msg: string }> = []
  const logger = {
    info: () => {},
    warn: () => {},
    error: (meta: Record<string, unknown>, msg: string) => {
      errors.push({ meta, msg })
    },
    debug: () => {},
    child: () => logger
  } as unknown as Logger
  return { logger, errors }
}

const sectionArgs = { section_id: 'h1', rev: '0123456789ab' }

// Every tool that opens a document, with arguments its input schema accepts.
const READ_TOOLS: Record<string, Record<string, unknown>> = {
  get_outline: {},
  read_document: {},
  get_changes: { since: '2026-10-01T00:00:00Z' },
  list_chat_rooms: {},
  read_chat_thread: { section_id: 'h1' }
}
const OWN_TOOLS: Record<string, Record<string, unknown>> = {
  append_to_document: { markdown: 'More text' },
  edit_blocks: { ...sectionArgs, after_block: 0, markdown: 'More text' },
  replace_text: { ...sectionArgs, old_text: 'old', new_text: 'new' },
  move_block: { ...sectionArgs, from: 1, after_block: 2 },
  rewrite_section: { ...sectionArgs, markdown: 'New text' },
  post_chat_message: { section_id: 'h1', text: 'Hello' }
}

const row = (overrides: Partial<DocumentRecord>): DocumentRecord => ({
  documentId: 'doc-1',
  slug: 'garden',
  isPrivate: false,
  readOnly: false,
  ownerId: OWNER,
  deletedAt: null,
  ...overrides
})

interface Harness {
  call: (
    name: string,
    args: Record<string, unknown>
  ) => Promise<{ httpStatus: number; isError?: boolean; text: string }>
  reads: string[]
  writes: number
  changesCalls: number
  lastVisitCalls: number
  grantLookups: number
  usageOutcomes: Array<{ tool: string; outcome: string }>
  errors: Array<{ meta: Record<string, unknown>; msg: string }>
  lastListWhere: Record<string, unknown> | null
}

const harness = (
  doc: DocumentRecord | null,
  options?: {
    callerId?: string
    isAnonymous?: boolean
    requestId?: string
    grantRole?: 'full' | 'edit' | 'comment' | 'view' | null
    grantLookupError?: Error
    findManyRows?: Array<{
      slug: string
      title: string | null
      updatedAt: Date
      generalAccess?: 'edit' | 'comment' | 'view' | 'invite'
      isPrivate: boolean
      readOnly: boolean
      ownerId: string | null
    }>
  }
): Harness => {
  const prisma = createMockPrisma() as any
  prisma.documentMetadata.findUnique = async () => doc
  const { logger, errors } = makeLogger()
  const state = {
    reads: [] as string[],
    writes: 0,
    changesCalls: 0,
    lastVisitCalls: 0,
    grantLookups: 0,
    usageOutcomes: [] as Array<{ tool: string; outcome: string }>,
    errors,
    lastListWhere: null as Record<string, unknown> | null
  }
  prisma.documentMetadata.findMany = async (args: { where: Record<string, unknown> }) => {
    state.lastListWhere = args.where
    return options?.findManyRows ?? []
  }
  prisma.documentGrant.findUnique = async () => {
    state.grantLookups++
    if (options?.grantLookupError) throw options.grantLookupError
    if (!options?.grantRole) return null
    return {
      role: options.grantRole,
      revokedAt: null,
      expiresAt: null
    }
  }
  const chat: ChatStore = {
    listRooms: async () => [],
    findRoom: async () => 'channel-1',
    readThread: async () => ({ messages: [], hasMore: false }),
    postMessage: async () => {
      state.writes++
      return { seq: 1 }
    },
    readLastVisit: async () => {
      state.lastVisitCalls++
      return null
    }
  }
  const handler = createMcpHandler(
    createServerFactory({
      prisma,
      logger,
      content: {
        read: async (documentId) => {
          state.reads.push(documentId)
          return {
            status: 'ok',
            content: {
              type: 'doc',
              content: [
                {
                  type: 'heading',
                  attrs: { 'toc-id': 'h1', level: 1 },
                  content: [{ type: 'text', text: 'Intro' }]
                }
              ]
            }
          }
        },
        apply: async () => {
          state.writes++
          return { status: 'applied' }
        }
      },
      budget: async () => ({ ok: true }),
      usage: ({ tool, outcome }) => {
        state.usageOutcomes.push({ tool, outcome })
      },
      chat,
      computeChanges: async () => {
        state.changesCalls++
        return {
          ok: true,
          result: {
            documentId: 'doc-1',
            since: new Date('2026-10-01T00:00:00.000Z'),
            until: new Date('2026-10-02T00:00:00.000Z'),
            baseline: null,
            head: null,
            changed: false,
            summary: {
              sectionsAdded: 0,
              sectionsRemoved: 0,
              sectionsModified: 0,
              sectionsMoved: 0,
              wordsAdded: 0,
              wordsRemoved: 0,
              versions: 0,
              triggers: [],
              contributors: []
            },
            sections: []
          }
        }
      },
      retentionDays: 30,
      publicBaseUrl: null,
      appUrl: 'https://docs.example',
      version: 'test'
    })
  )

  let id = 0
  const call: Harness['call'] = async (name, args) => {
    const response = await handler.fetch(
      new Request('http://localhost/api/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: ++id,
          method: 'tools/call',
          params: {
            name,
            arguments: name === 'find_documents' ? args : { slug: doc?.slug ?? 'garden', ...args }
          }
        })
      }),
      {
        authInfo: {
          token: 'unused',
          clientId: 'app',
          scopes: [],
          extra: {
            sub: options?.callerId ?? CALLER,
            isAnonymous: options?.isAnonymous === true,
            ...(options?.requestId ? { requestId: options.requestId } : {})
          }
        }
      }
    )
    const raw = await response.text()
    // The transport may answer as SSE; the JSON-RPC message is the data line.
    const json = raw.trimStart().startsWith('{')
      ? raw
      : (raw.split('\n').find((line) => line.startsWith('data:')) ?? '').slice(5)
    const message = JSON.parse(json)
    if (!message.result) throw new Error(`tools/call ${name} failed: ${json}`)
    return {
      httpStatus: response.status,
      isError: message.result.isError,
      text: message.result.content[0].text
    }
  }
  return Object.assign(state, { call })
}

// A wrong `read`/`own` choice or a broken owner check lets an agent read or write
// another person's document. wsAccess.test.ts covers the Private rule itself.
describe('MCP tool access', () => {
  describe('a Private document someone else owns', () => {
    let h: Harness
    beforeEach(() => {
      h = harness(row({ isPrivate: true }))
    })

    for (const [name, args] of Object.entries({ ...READ_TOOLS, ...OWN_TOOLS })) {
      test(`${name} refuses it with the same not-found message`, async () => {
        const result = await h.call(name, args)
        expect(result.isError).toBe(true)
        expect(result.text).toBe(notFoundText('garden'))
        expect(h.reads).toHaveLength(0)
        expect(h.writes).toBe(0)
        expect(h.changesCalls).toBe(0)
        expect(h.lastVisitCalls).toBe(0)
      })
    }
  })

  describe('missing and soft-deleted documents match Private refusal text', () => {
    for (const [label, doc] of [
      ['missing', null],
      ['soft-deleted', row({ deletedAt: new Date() })]
    ] as const) {
      test(`${label} document returns notFoundText across read and write tools`, async () => {
        const h = harness(doc)
        for (const [name, args] of Object.entries({ ...READ_TOOLS, ...OWN_TOOLS })) {
          const result = await h.call(name, args)
          expect(result.isError).toBe(true)
          expect(result.text).toBe(notFoundText('garden'))
        }
        expect(h.reads).toHaveLength(0)
        expect(h.writes).toBe(0)
        expect(h.changesCalls).toBe(0)
        expect(h.lastVisitCalls).toBe(0)
      })
    }
  })

  describe('an Open document with no owner', () => {
    let h: Harness
    beforeEach(() => {
      h = harness(row({ ownerId: null }))
    })

    for (const [name, args] of Object.entries(OWN_TOOLS)) {
      test(`${name} refuses to write and explains it has no owner`, async () => {
        const result = await h.call(name, args)
        expect(result.isError).toBe(true)
        expect(result.text).toContain('slug: "garden" has no owner.')
        expect(result.text).not.toContain('belongs to another person')
        expect(h.reads).toHaveLength(0)
        expect(h.writes).toBe(0)
      })
    }

    test('get_outline still reads it', async () => {
      const result = await h.call('get_outline', READ_TOOLS.get_outline)
      expect(result.isError).toBeUndefined()
      expect(h.reads).toEqual(['doc-1'])
    })
  })

  describe('a public document someone else owns', () => {
    let h: Harness
    beforeEach(() => {
      h = harness(row({}))
    })

    for (const [name, args] of Object.entries(OWN_TOOLS)) {
      test(`${name} refuses to write in it`, async () => {
        const result = await h.call(name, args)
        expect(result.isError).toBe(true)
        expect(result.text).toContain('slug: "garden" belongs to another person.')
        expect(h.reads).toHaveLength(0)
        expect(h.writes).toBe(0)
      })
    }

    // Control: the same caller and document pass the read tools, so the refusals
    // above come from the owner check and not from the harness.
    test('get_outline still reads it', async () => {
      const result = await h.call('get_outline', READ_TOOLS.get_outline)
      expect(result.isError).toBeUndefined()
      expect(h.reads).toEqual(['doc-1'])
    })
  })

  describe('per-document agentAccessPolicy tiers', () => {
    test('owner_only lets the owner write but blocks edit grantees with HTTP 200 isError', async () => {
      const ownerH = harness(row({ agentAccessPolicy: 'owner_only' }), { callerId: OWNER })
      const ownerWrite = await ownerH.call('post_chat_message', OWN_TOOLS.post_chat_message)
      expect(ownerWrite.httpStatus).toBe(200)
      expect(ownerWrite.isError).toBeUndefined()
      expect(ownerH.writes).toBe(1)

      const editorH = harness(row({ agentAccessPolicy: 'owner_only' }), {
        callerId: CALLER,
        grantRole: 'edit'
      })
      const editorRead = await editorH.call('get_outline', READ_TOOLS.get_outline)
      expect(editorRead.isError).toBeUndefined()

      const editorWrite = await editorH.call('append_to_document', OWN_TOOLS.append_to_document)
      expect(editorWrite.httpStatus).toBe(200)
      expect(editorWrite.isError).toBe(true)
      expect(editorH.writes).toBe(0)
    })

    test('collaborators_edit allows explicit edit/full grantees but blocks comment grantees and ungranted public visitors', async () => {
      for (const grantRole of ['edit', 'full'] as const) {
        const h = harness(
          row({
            generalAccess: 'invite',
            isPrivate: true,
            agentAccessPolicy: 'collaborators_edit'
          }),
          { callerId: CALLER, grantRole }
        )
        const post = await h.call('post_chat_message', OWN_TOOLS.post_chat_message)
        expect(post.httpStatus).toBe(200)
        expect(post.isError).toBeUndefined()
        expect(h.writes).toBe(1)
      }

      const commenterH = harness(
        row({ generalAccess: 'invite', isPrivate: true, agentAccessPolicy: 'collaborators_edit' }),
        { callerId: CALLER, grantRole: 'comment' }
      )
      const commenterPost = await commenterH.call('post_chat_message', OWN_TOOLS.post_chat_message)
      expect(commenterPost.httpStatus).toBe(200)
      expect(commenterPost.isError).toBe(true)
      expect(commenterH.writes).toBe(0)

      // Public generalAccess=edit without an explicit grant must NOT allow agent writes.
      const ungrantedPublicH = harness(
        row({ generalAccess: 'edit', isPrivate: false, agentAccessPolicy: 'collaborators_edit' }),
        { callerId: CALLER, grantRole: null }
      )
      const publicWrite = await ungrantedPublicH.call(
        'append_to_document',
        OWN_TOOLS.append_to_document
      )
      expect(publicWrite.httpStatus).toBe(200)
      expect(publicWrite.isError).toBe(true)
      expect(ungrantedPublicH.writes).toBe(0)
    })

    test('read_only lets owner read but blocks all writes and chat posts with HTTP 200 isError', async () => {
      const h = harness(row({ agentAccessPolicy: 'read_only' }), { callerId: OWNER })

      const read = await h.call('get_outline', READ_TOOLS.get_outline)
      expect(read.httpStatus).toBe(200)
      expect(read.isError).toBeUndefined()
      expect(h.reads).toEqual(['doc-1'])

      for (const [name, args] of Object.entries(OWN_TOOLS)) {
        const res = await h.call(name, args)
        expect(res.httpStatus).toBe(200)
        expect(res.isError).toBe(true)
        expect(res.text).toContain('read-only for connected AI apps')
      }
      expect(h.writes).toBe(0)
    })

    test('disabled blocks reads and writes for owner, hides existence from ungranted private callers, and filters find_documents', async () => {
      const ownerH = harness(row({ agentAccessPolicy: 'disabled' }), { callerId: OWNER })
      for (const [name, args] of Object.entries({ ...READ_TOOLS, ...OWN_TOOLS })) {
        const res = await ownerH.call(name, args)
        expect(res.httpStatus).toBe(200)
        expect(res.isError).toBe(true)
        expect(res.text).toContain('blocks connected AI apps')
      }
      expect(ownerH.reads).toHaveLength(0)
      expect(ownerH.writes).toBe(0)

      // Ungranted caller on private + disabled doc gets uniform notFoundText (no existence leak).
      const outsiderH = harness(
        row({ generalAccess: 'invite', isPrivate: true, agentAccessPolicy: 'disabled' }),
        { callerId: CALLER }
      )
      const outsiderRead = await outsiderH.call('read_document', READ_TOOLS.read_document)
      expect(outsiderRead.httpStatus).toBe(200)
      expect(outsiderRead.isError).toBe(true)
      expect(outsiderRead.text).toBe(notFoundText('garden'))

      // find_documents excludes agentAccessPolicy === 'disabled'.
      const listRes = await ownerH.call('find_documents', { scope: 'mine' })
      expect(listRes.httpStatus).toBe(200)
      expect(listRes.isError).toBeUndefined()
      expect(ownerH.lastListWhere).toMatchObject({ agentAccessPolicy: { not: 'disabled' } })
    })

    test('skips DocumentGrant query on public reads and non-collaborators_edit writes, but logs error on unavailable grant lookup', async () => {
      // Public read settles without touching DocumentGrant.
      const pubReadH = harness(row({ generalAccess: 'edit', agentAccessPolicy: 'owner_only' }), {
        callerId: CALLER
      })
      const pubRead = await pubReadH.call('get_outline', READ_TOOLS.get_outline)
      expect(pubRead.isError).toBeUndefined()
      expect(pubReadH.grantLookups).toBe(0)

      // Public write under owner_only settles without touching DocumentGrant.
      const pubWrite = await pubReadH.call('append_to_document', OWN_TOOLS.append_to_document)
      expect(pubWrite.isError).toBe(true)
      expect(pubReadH.grantLookups).toBe(0)

      // Invite-only + disabled still queries DocumentGrant for non-owners (no existence leak).
      const invDisabledH = harness(
        row({ generalAccess: 'invite', isPrivate: true, agentAccessPolicy: 'disabled' }),
        { callerId: CALLER }
      )
      const invDisabled = await invDisabledH.call('read_document', READ_TOOLS.read_document)
      expect(invDisabled.text).toBe(notFoundText('garden'))
      expect(invDisabledH.grantLookups).toBe(1)

      // Grant DB failure logs once with requestId and returns outcome='error' with retry guidance.
      const failingH = harness(row({ generalAccess: 'invite', isPrivate: true }), {
        callerId: CALLER,
        requestId: 'req-grant-fail',
        grantLookupError: new Error('db connection dropped')
      })
      const failedRead = await failingH.call('read_document', READ_TOOLS.read_document)
      expect(failedRead.isError).toBe(true)
      expect(failedRead.text).not.toBe(notFoundText('garden'))
      expect(failedRead.text).toContain('Retry in a moment.')
      expect(failingH.usageOutcomes.at(-1)).toEqual({ tool: 'read_document', outcome: 'error' })
      expect(failingH.errors).toHaveLength(1)
      expect(failingH.errors[0]?.meta).toMatchObject({
        documentId: 'doc-1',
        requestId: 'req-grant-fail'
      })
    })

    test('find_documents discovers shared Invite-only documents for grantees and formats canonical access tiers', async () => {
      const h = harness(null, {
        callerId: CALLER,
        findManyRows: [
          {
            slug: 'shared-secret',
            title: 'Team Roadmap',
            updatedAt: new Date('2026-11-01T00:00:00.000Z'),
            generalAccess: 'invite',
            isPrivate: true,
            readOnly: false,
            ownerId: OWNER
          },
          {
            slug: 'comment-doc',
            title: 'RFC',
            updatedAt: new Date('2026-11-02T00:00:00.000Z'),
            generalAccess: 'comment',
            isPrivate: false,
            readOnly: true,
            ownerId: CALLER
          },
          {
            slug: 'view-doc',
            title: 'Handbook',
            updatedAt: new Date('2026-11-03T00:00:00.000Z'),
            generalAccess: 'view',
            isPrivate: false,
            readOnly: true,
            ownerId: CALLER
          }
        ]
      })

      const res = await h.call('find_documents', { scope: 'mine' })
      expect(res.isError).toBeUndefined()
      expect(h.lastListWhere).toMatchObject({
        deletedAt: null,
        agentAccessPolicy: { not: 'disabled' },
        OR: [
          { ownerId: CALLER },
          {
            grants: {
              some: {
                userId: CALLER,
                revokedAt: null
              }
            }
          }
        ]
      })
      expect(res.text).toContain('shared-secret: Team Roadmap (shared with you, updated')
      expect(res.text).toContain(', Invite only)')
      expect(res.text).toContain(', Can comment)')
      expect(res.text).toContain(', Can view)')
      expect(res.text).not.toContain(', private)')
      expect(res.text).not.toContain(', read-only)')

      // Anonymous callers never query private/granted documents on scope=mine.
      const anonH = harness(null, { callerId: 'anon-1', isAnonymous: true })
      const anonRes = await anonH.call('find_documents', { scope: 'mine' })
      expect(anonRes.text).toBe('No documents matched.')
      expect(anonH.lastListWhere).toBeNull()
    })
  })
})
