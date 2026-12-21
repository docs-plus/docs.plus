import { SEMANTIC_DOC_COLORS } from '@docs.plus/doc-diff/semanticColors'
import { TiptapTransformer } from '@hocuspocus/transformer'
import { describe, expect, test } from 'bun:test'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import type { Logger } from 'pino'
import * as Y from 'yjs'

import { createMockPrisma } from '../../../../../tests/helpers/test-server'
import { AppError } from '../../../../lib/errors'
import { LARGE_DECODE_BYTES, largeDecodeGate } from '../../../../lib/largeDecodeGate'
import type { ComputeDocumentChanges, ComputeOutcome } from '../../../document-changes'
import { encodeContent } from '../../../document-content/domain/encodeContent'
import type { WriteAccessMirror } from '../../../document-content/infra/contentStore'
import type {
  ApplyRequest,
  ContentReadOutcome,
  TiptapDocJson,
  WsApplyOutcome
} from '../../../document-content/types'
import { callerFrom, requestIdFrom } from '../../http/controller'
import { parseCommentQuote } from '../../domain/formatText'
import { registerChatTools } from '../../tools/chatTools'
import { registerDocumentTools } from '../../tools/documentTools'
import { createToolContext } from '../../tools/toolContext'
import {
  type ChatStore,
  type DocumentListing,
  type DocumentRecord,
  MAX_READ_CHARS,
  type ServerFactoryDeps,
  type ToolOutcome
} from '../../types'

const OWNER = 'owner-1'

const makeLogger = () => {
  const infos: Array<{ meta: Record<string, unknown>; msg: string }> = []
  const errors: unknown[] = []
  const logger = {
    info: (meta: Record<string, unknown>, msg: string) => {
      infos.push({ meta, msg })
    },
    warn: () => {},
    error: (...args: unknown[]) => {
      errors.push(args)
    },
    debug: () => {},
    child: () => logger
  } as unknown as Logger
  return { logger, infos, errors }
}

const emptyChangesOutcome = (): ComputeOutcome => ({
  ok: true,
  result: {
    documentId: 'doc-1',
    since: new Date('2026-10-01T00:00:00.000Z'),
    until: new Date('2026-10-02T00:00:00.000Z'),
    baseline: { version: 1, createdAt: new Date('2026-10-01T00:00:00.000Z') },
    head: { version: 2, createdAt: new Date('2026-10-02T00:00:00.000Z') },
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
})

const makeDoc = (overrides: Partial<DocumentRecord> = {}): DocumentRecord => ({
  documentId: 'doc-1',
  slug: 'garden',
  isPrivate: false,
  readOnly: false,
  ownerId: OWNER,
  deletedAt: null,
  ...overrides
})

const createToolHarness = (
  initialContent: TiptapDocJson,
  docOverrides: Partial<DocumentRecord> = {},
  options: {
    writeAccessMirror?: WriteAccessMirror
    readOutcome?: () => Promise<ContentReadOutcome>
    applyOutcome?: (request: ApplyRequest) => Promise<WsApplyOutcome>
    chatOverrides?: Partial<ChatStore> | null
    findManyRows?: (take: number) => DocumentListing[]
    readLastVisit?: ChatStore['readLastVisit'] | null
    computeChanges?: ComputeDocumentChanges
    retentionDays?: number
    requestId?: string
  } = {}
) => {
  const doc = makeDoc(docOverrides)
  const prisma = createMockPrisma() as any
  const createdMetadata: Array<
    { documentId: string; isPrivate?: boolean } & Record<string, unknown>
  > = []
  const createdSnapshots: Uint8Array[] = []
  prisma.documents.create = async (arg: {
    data: { data?: Uint8Array } & Record<string, unknown>
  }) => {
    if (arg.data.data) createdSnapshots.push(new Uint8Array(arg.data.data))
    return { id: 1, version: 1, ...arg.data }
  }
  prisma.documentMetadata.findUnique = async (arg?: {
    where?: { documentId?: string; slug?: string }
  }) => {
    if (!arg?.where) return doc
    if (arg.where.documentId !== undefined) {
      return arg.where.documentId === doc.documentId ? doc : null
    }
    if (arg.where.slug !== undefined) {
      return arg.where.slug === doc.slug ? doc : null
    }
    return doc
  }
  prisma.documentMetadata.findMany = async (arg?: { take?: number }) =>
    options.findManyRows
      ? options.findManyRows(arg?.take ?? 20)
      : [
          {
            slug: doc.slug,
            title: 'Title',
            updatedAt: new Date('2026-11-01T00:00:00.000Z'),
            isPrivate: doc.isPrivate,
            readOnly: doc.readOnly,
            ownerId: doc.ownerId
          }
        ]
  prisma.documentMetadata.create = async (arg: {
    data: { documentId: string; isPrivate?: boolean } & Record<string, unknown>
  }) => {
    createdMetadata.push(arg.data)
    return {
      documentId: arg.data.documentId ?? 'created-1',
      slug: arg.data.slug,
      title: arg.data.title,
      ownerId: OWNER,
      isPrivate: arg.data.isPrivate ?? false,
      createdAt: new Date()
    }
  }
  const applied: ApplyRequest[] = []
  const usageCalls: Array<{ tool: string; outcome: ToolOutcome }> = []
  const { logger, infos, errors } = makeLogger()
  const chat: ChatStore | null =
    options.chatOverrides === null || options.readLastVisit === null
      ? null
      : {
          listRooms: async () => [],
          findRoom: async () => 'channel-1',
          readThread: async () => ({ messages: [], hasMore: false }),
          postMessage: async () => ({ seq: 1 }),
          readLastVisit:
            options.readLastVisit ?? (async () => new Date('2026-10-01T00:00:00.000Z')),
          ...options.chatOverrides
        }

  const deps: ServerFactoryDeps = {
    prisma,
    logger,
    content: {
      read: options.readOutcome ?? (async () => ({ status: 'ok', content: initialContent })),
      apply: async (request) => {
        applied.push(request)
        if (options.applyOutcome) return options.applyOutcome(request)
        return {
          status: 'applied',
          version: 2,
          ...(request.mode === 'text' ? { rev: '111111111111' } : {})
        }
      }
    },
    budget: async () => ({ ok: true }),
    usage: ({ tool, outcome }) => {
      usageCalls.push({ tool, outcome })
    },
    chat,
    computeChanges: options.computeChanges ?? (async () => emptyChangesOutcome()),
    retentionDays: options.retentionDays ?? 30,
    publicBaseUrl: 'https://api.example',
    appUrl: 'https://docs.example',
    version: 'test'
  }

  const handler = createMcpHandler(({ authInfo }) => {
    const context = createToolContext(deps, callerFrom(authInfo), requestIdFrom(authInfo))
    const server = new McpServer({ name: 'docs.plus', version: deps.version })
    registerDocumentTools(server, deps, context, options)
    registerChatTools(server, deps, context)
    return server
  })

  let id = 0
  const rpc = async (method: string, params?: Record<string, unknown>) => {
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
          method,
          ...(params ? { params } : {})
        })
      }),
      {
        authInfo: {
          token: 'unused',
          clientId: 'app',
          scopes: [],
          extra: {
            sub: OWNER,
            isAnonymous: false,
            ...(options.requestId ? { requestId: options.requestId } : {})
          }
        }
      }
    )
    const raw = await response.text()
    const json = raw.trimStart().startsWith('{')
      ? raw
      : (raw.split('\n').find((line) => line.startsWith('data:')) ?? '').slice(5)
    const message = JSON.parse(json)
    if (!message.result) throw new Error(`${method} failed: ${json}`)
    return message.result
  }

  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await rpc('tools/call', { name, arguments: args })
    return {
      isError: result.isError as boolean | undefined,
      text: result.content[0].text as string,
      structuredContent: result.structuredContent as Record<string, unknown> | undefined
    }
  }

  const listTools = async () => {
    const result = await rpc('tools/list')
    return result.tools as Array<{
      name: string
      description?: string
      inputSchema?: { properties?: Record<string, { description?: string }> }
      outputSchema?: Record<string, unknown>
      annotations?: Record<string, unknown>
    }>
  }

  return {
    call,
    listTools,
    applied,
    infos,
    errors,
    usageCalls,
    createdMetadata,
    createdSnapshots
  }
}

const sectionRev = async (
  call: (name: string, args: Record<string, unknown>) => Promise<{ text: string }>,
  sectionId: string
) => {
  const res = await call('read_document', { slug: 'garden', section_id: sectionId })
  const match = res.text.match(/^rev: ([0-9a-f]{12})/m)
  if (!match) throw new Error(`No rev in read_document response:\n${res.text}`)
  return match[1]
}

const baseDoc: TiptapDocJson = {
  type: 'doc',
  content: [
    {
      type: 'heading',
      attrs: { level: 1, 'toc-id': 'title' },
      content: [{ type: 'text', text: 'Title' }]
    },
    {
      type: 'heading',
      attrs: { level: 2, 'toc-id': 'sec2' },
      content: [{ type: 'text', text: 'Sec' }]
    },
    { type: 'paragraph', content: [{ type: 'text', text: 'foo_bar' }] },
    {
      type: 'heading',
      attrs: { level: 6, 'toc-id': 'sec6' },
      content: [{ type: 'text', text: 'Deep' }]
    },
    { type: 'paragraph', content: [{ type: 'text', text: 'deep body' }] }
  ]
}

describe('MCP documentTools', () => {
  test('parseFragment refuses deep Markdown and > MAX_CONTENT_NODES tables cleanly without calling apply or largeDecodeGate', async () => {
    const { call, applied, errors } = createToolHarness(baseDoc)
    const rev = await sectionRev(call, 'sec2')

    const deep = `${'> '.repeat(5000)}hi`
    const deepCalls = [
      call('create_document', { title: 'Deep', markdown: deep }),
      call('append_to_document', { slug: 'garden', markdown: deep }),
      call('edit_blocks', {
        slug: 'garden',
        section_id: 'sec2',
        rev,
        after_block: 0,
        markdown: deep
      }),
      call('rewrite_section', { slug: 'garden', section_id: 'sec2', rev, markdown: deep }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `- a\nlazy\n  \`\`\`\n    \`\`\`\n  ${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `-\n  \`\`\`\n    \`\`\`\n  ${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `1. a\n   \`\`\`\n   2. b\n   ${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `- <div>\n  \`\`\`\n\n  ${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `- [ ] a\n\n  \`\`\`\n    \`\`\`\n  ${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `1. a\n\n\tx\n  \`\`\`\n    \`\`\`\n  ${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `1000. a\n\n     <pre>\n  \`\`\`\n     </pre>\n  ${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `para\n<custom-widget>\n\`\`\`\n\n\`\`\`\n${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `[a]: https://example.test "foo\n\`\`\`\n" extra\n\`\`\`\n${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `\`\`\`\n\`\`\`\n<custom>\n\`\`\`\n\n${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `- a\n---\t\n   \`\`\`\n${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `>     code\n<custom>\n\`\`\`\n\n${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `| a | b |\n| --- | --- |\n    code\n<custom>\n\`\`\`\n\n${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `<!DOCTYPE\n> \`\`\`\n   \`\`\`\n${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `<precustom>\n\`\`\`\t\n\n\`\`\`\`\n${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `</foo\n\n>\n\`\`\`\n\n${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `| a | b |\n| --- | --- |\n\t \n<custom>\n\`\`\`\n\n${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `| \`a|b\` | c |\n| --- | --- |\n| 1 | 2 |\n<custom>\n\`\`\`\n\n${deep}`
      }),
      call('edit_blocks', {
        slug: 'garden',
        section_id: 'sec2',
        rev,
        after_block: 0,
        markdown: `2. a\n\t\n[a]:\n~~~\n${deep}`
      }),
      call('edit_blocks', {
        slug: 'garden',
        section_id: 'sec2',
        rev,
        after_block: 0,
        markdown: `- [ ] a\n x\n<custom>\n\`\`\`\n\n${deep}`
      }),
      call('rewrite_section', {
        slug: 'garden',
        section_id: 'sec2',
        rev,
        markdown: `> - a\n>\t\tcode\n[a]:\n\`\`\`\`\n\`\`\`\`\n${deep}`
      }),
      call('create_document', {
        title: 'DeepBQList',
        markdown: `> 1. a\n> > - a\n[a]:\n\`\`\`ts\n${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `  x\n2. a\n--- | ---\n   \`\`\`\n-\t\n${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `  - [ ] a\n   \`\`\`\n\tx\n   ${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `| \` \`\` \`\`\` \`\`\`\` \`\`\`\`\` \`\`\`\`\`\` \`a|b\` \`c|d\` \`e|f\` | x |\n| --- | --- |\n\`\`\`\n\`\`\`\n\`\`\`\n${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `x | a | b |\n| --- | --- |\n    \u00A0\n<custom>\n\`\`\`\n\n${deep}`
      }),
      call('edit_blocks', {
        slug: 'garden',
        section_id: 'sec2',
        rev,
        after_block: 0,
        markdown: `x- [ ] a\n x\n<custom>\n\`\`\`\n\n${deep}`
      }),
      call('rewrite_section', {
        slug: 'garden',
        section_id: 'sec2',
        rev,
        markdown: `1.\n| \`a|b\` | c |\n| --- | --- |\n~~~~~\n${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `para\n> a\n<!DOCTYPE > ${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `    - a\n| \`a|b\` | c |\n| --- | --- |\n\`\`\`ts\n${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `- a\n</foo\n</foo\t\n>\n<!DOCTYPE ${deep}`
      }),
      call('append_to_document', {
        slug: 'garden',
        markdown: `- a\n<precustom>\n| \`a|b\` | c |\n| --- | --- |\n\`\`\`\n${deep}`
      }),
      call('create_document', {
        title: 'DeepContainerPre',
        markdown: `1000. a\n\n     <pre>\n[a]:\n\`\`\`\n${deep}`
      })
    ]
    for (const res of await Promise.all(deepCalls)) {
      expect(res.isError).toBe(true)
      expect(res.text).toContain('32 levels')
    }

    // < 64 KiB wide table exceeding MAX_CONTENT_NODES (50,000)
    const row = `${'|a'.repeat(100)}|\n`
    const wideTable = `${row}${'|-'.repeat(100)}|\n${row.repeat(260)}`
    expect(wideTable.length).toBeLessThan(64 * 1024)
    const wideRes = await call('append_to_document', { slug: 'garden', markdown: wideTable })
    expect(wideRes.isError).toBe(true)
    expect(wideRes.text).toContain('50000 nodes')

    expect(applied).toHaveLength(0)
    expect(errors).toHaveLength(0)
  })

  test('allows fenced deep quotes and normal MCP writes while largeDecodeGate is held', async () => {
    const { call, applied } = createToolHarness(baseDoc)
    let release!: () => void
    let holdDone!: Promise<unknown>
    const holdReady = new Promise<void>((resolveReady) => {
      holdDone = largeDecodeGate.runAsync(
        { bytes: LARGE_DECODE_BYTES, route: 'export', waitMs: 0 },
        () => {
          resolveReady()
          return new Promise<void>((resolveHold) => {
            release = resolveHold
          })
        }
      )
    })
    await holdReady

    try {
      const res = await call('append_to_document', {
        slug: 'garden',
        markdown: `\`\`\`\n${'> '.repeat(200)}hi\n\`\`\``
      })
      expect(res.isError).toBeUndefined()
      expect(applied).toHaveLength(1)
    } finally {
      release()
      await holdDone
    }
  })

  test('replace_text keeps literal backslashes in new_text when old_text triggers unescape fallback', async () => {
    const { call, applied } = createToolHarness(baseDoc)
    const rev = await sectionRev(call, 'sec2')

    const pathRes = await call('replace_text', {
      slug: 'garden',
      section_id: 'sec2',
      rev,
      old_text: 'foo\\_bar',
      new_text: 'C:\\Users\\docs\\d+\\.txt'
    })
    expect(pathRes.isError).toBeUndefined()
    expect(applied[0]).toMatchObject({
      mode: 'text',
      oldText: 'foo_bar',
      newText: 'C:\\Users\\docs\\d+\\.txt'
    })

    const slashRes = await call('replace_text', {
      slug: 'garden',
      section_id: 'sec2',
      rev,
      old_text: 'foo\\_bar',
      new_text: 'foo\\_bar'
    })
    expect(slashRes.isError).toBeUndefined()
    expect(applied[1]).toMatchObject({
      mode: 'text',
      oldText: 'foo_bar',
      newText: 'foo\\_bar'
    })
  })

  test('refuses nested H1 headings across all 4 Markdown write tools', async () => {
    const { call, applied } = createToolHarness(baseDoc)
    const rev = await sectionRev(call, 'sec2')

    for (const bad of ['> # Secret H1', '- item\n\n  # Secret H1']) {
      for (const res of await Promise.all([
        call('create_document', { title: 'Test', markdown: bad }),
        call('append_to_document', { slug: 'garden', markdown: bad }),
        call('edit_blocks', {
          slug: 'garden',
          section_id: 'sec2',
          rev,
          after_block: 0,
          markdown: bad
        }),
        call('rewrite_section', { slug: 'garden', section_id: 'sec2', rev, markdown: bad })
      ])) {
        expect(res.isError).toBe(true)
      }
    }

    const emptyDocHarness = createToolHarness({ type: 'doc', content: [] })
    const emptyRes = await emptyDocHarness.call('append_to_document', {
      slug: 'garden',
      markdown: '> # Secret H1'
    })
    expect(emptyRes.isError).toBe(true)
    expect(emptyDocHarness.applied).toHaveLength(0)
    expect(applied).toHaveLength(0)
  })

  test('rewrite_section allows standalone [1] in a media-free section', async () => {
    const { call, applied } = createToolHarness(baseDoc)
    const rev = await sectionRev(call, 'sec2')

    for (const markdown of ['\\[1\\]', '[1]']) {
      const res = await call('rewrite_section', {
        slug: 'garden',
        section_id: 'sec2',
        rev,
        markdown
      })
      expect(res.isError).toBeUndefined()
    }
    expect(applied).toHaveLength(2)
    expect(applied[0]).toMatchObject({
      mode: 'rewrite',
      keep: [],
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '[1]' }] }]
      }
    })
  })

  test('refuses new headings in an H6 section without saying level 7 or deeper', async () => {
    const { call, applied } = createToolHarness(baseDoc)
    const rev = await sectionRev(call, 'sec6')

    for (const res of await Promise.all([
      call('edit_blocks', {
        slug: 'garden',
        section_id: 'sec6',
        rev,
        after_block: 1,
        markdown: '###### Too deep'
      }),
      call('rewrite_section', {
        slug: 'garden',
        section_id: 'sec6',
        rev,
        markdown: '## Sub'
      })
    ])) {
      expect(res.isError).toBe(true)
      expect(res.text).toContain('level 6 is the deepest heading level')
      expect(res.text).not.toContain('level 7')
    }
    expect(applied).toHaveLength(0)
  })

  test('registers outputSchema on all 7 write tools, omits it on all 6 read tools, and marks move_block non-destructive', async () => {
    const mirrorCalls: unknown[] = []
    const multiBlockDoc: TiptapDocJson = {
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 1, 'toc-id': 'title' },
          content: [{ type: 'text', text: 'Title' }]
        },
        {
          type: 'heading',
          attrs: { level: 2, 'toc-id': 'sec2' },
          content: [{ type: 'text', text: 'Sec' }]
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'foo_bar' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'second block' }] }
      ]
    }
    const { call, listTools } = createToolHarness(
      multiBlockDoc,
      {},
      {
        writeAccessMirror: async (params) => {
          mirrorCalls.push(params)
        }
      }
    )

    const tools = await listTools()
    const byName = new Map(tools.map((tool) => [tool.name, tool]))

    const writeTools = [
      'create_document',
      'append_to_document',
      'edit_blocks',
      'replace_text',
      'move_block',
      'rewrite_section',
      'post_chat_message'
    ]
    const readTools = [
      'find_documents',
      'get_outline',
      'read_document',
      'get_changes',
      'list_chat_rooms',
      'read_chat_thread'
    ]

    for (const name of writeTools) {
      expect(byName.get(name)?.outputSchema).toBeDefined()
    }
    for (const name of readTools) {
      expect(byName.get(name)?.outputSchema).toBeUndefined()
    }
    expect(byName.get('move_block')?.annotations?.destructiveHint).toBe(false)
    expect(byName.get('get_changes')?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false
    })

    // #797: picture size hint is advertised on every Markdown write tool schema.
    for (const name of [
      'create_document',
      'append_to_document',
      'edit_blocks',
      'rewrite_section'
    ]) {
      expect(byName.get(name)?.inputSchema?.properties?.markdown?.description).toContain(
        '{width=830 height=467}'
      )
    }

    // Verify all 6 read tools omit structuredContent and all 7 write tools pass outputSchema validation.
    for (const [name, args] of [
      ['find_documents', {}],
      ['get_outline', { slug: 'garden' }],
      ['read_document', { slug: 'garden' }],
      ['get_changes', { slug: 'garden', since: '2026-10-01T00:00:00Z' }],
      ['list_chat_rooms', { slug: 'garden' }],
      ['read_chat_thread', { slug: 'garden', section_id: 'sec2' }]
    ] as const) {
      const res = await call(name, args)
      expect(res.isError).toBeUndefined()
      expect(res.structuredContent).toBeUndefined()
    }

    const rev = await sectionRev(call, 'sec2')
    const writeCalls = [
      ['create_document', { title: 'Schema Check' }],
      ['append_to_document', { slug: 'garden', markdown: 'Added paragraph' }],
      ['edit_blocks', { slug: 'garden', section_id: 'sec2', rev, after_block: 0, markdown: 'New' }],
      [
        'replace_text',
        { slug: 'garden', section_id: 'sec2', rev, old_text: 'foo_bar', new_text: 'baz' }
      ],
      ['move_block', { slug: 'garden', section_id: 'sec2', rev, from: 2, after_block: 0 }],
      ['rewrite_section', { slug: 'garden', section_id: 'sec2', rev, markdown: 'Rewritten' }],
      ['post_chat_message', { slug: 'garden', section_id: 'sec2', text: 'Hello' }]
    ] as const

    for (const [name, args] of writeCalls) {
      const res = await call(name, args)
      expect(res.isError).toBeUndefined()
      expect(res.structuredContent).toBeDefined()
    }
    expect(mirrorCalls).toHaveLength(1)
    expect(mirrorCalls[0]).toMatchObject({
      generalAccess: 'edit',
      isPrivate: false,
      ownerId: OWNER
    })
  })

  test('read_document outputs image alt, upload-in-progress, and file link markers', async () => {
    const mediaDoc: TiptapDocJson = {
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 1, 'toc-id': 'title' },
          content: [{ type: 'text', text: 'Media Doc' }]
        },
        {
          type: 'paragraph',
          content: [
            { type: 'image', attrs: { src: 'https://cdn.example/a.png', alt: 'Chart\nOne' } },
            { type: 'text', text: ' and ' },
            {
              type: 'text',
              text: 'deck.pdf',
              marks: [
                {
                  type: 'hyperlink',
                  attrs: { href: 'https://api.example/plugins/hypermultimedia/doc-1/deck.pdf' }
                }
              ]
            }
          ]
        },
        { type: 'mediaUploadPlaceholder' }
      ]
    }
    const { call } = createToolHarness(mediaDoc)
    const fullRes = await call('read_document', { slug: 'garden' })
    expect(fullRes.isError).toBeUndefined()
    expect(fullRes.text).toContain('\\[image: Chart One\\]')
    expect(fullRes.text).toContain('deck.pdf \\[file\\]')
    expect(fullRes.text).toContain('\\[upload in progress\\]')

    const sectionRes = await call('read_document', { slug: 'garden', section_id: 'title' })
    expect(sectionRes.isError).toBeUndefined()
    expect(sectionRes.text).toContain('[1] \\[image: Chart One\\] and deck.pdf \\[file\\]')
    expect(sectionRes.text).toContain('[2] \\[upload in progress\\]')
  })

  test('create_document defaults to public, supports private Invite only, and fails closed on 503 mirror error', async () => {
    const mirrorCalls: Array<Parameters<WriteAccessMirror>[0]> = []
    const okHarness = createToolHarness(
      baseDoc,
      {},
      {
        writeAccessMirror: async (params) => {
          mirrorCalls.push(params)
        }
      }
    )

    const pubRes = await okHarness.call('create_document', { title: 'Public Note' })
    expect(pubRes.isError).toBeUndefined()
    expect(pubRes.text).toContain('(public)')
    expect(pubRes.structuredContent).toMatchObject({
      slug: 'public-note',
      title: 'Public Note',
      version: 1,
      private: false
    })
    expect(mirrorCalls).toEqual([
      {
        documentId: okHarness.createdMetadata[0].documentId,
        generalAccess: 'edit',
        isPrivate: false,
        ownerId: OWNER,
        isDeleted: false
      }
    ])
    expect(okHarness.createdMetadata[0]?.isPrivate).toBe(false)

    const privRes = await okHarness.call('create_document', {
      title: 'Secret Note',
      private: true
    })
    expect(privRes.isError).toBeUndefined()
    expect(privRes.text).toContain('(Invite only)')
    expect(privRes.structuredContent).toMatchObject({
      slug: 'secret-note',
      title: 'Secret Note',
      version: 1,
      private: true
    })
    expect(mirrorCalls).toEqual([
      {
        documentId: okHarness.createdMetadata[0].documentId,
        generalAccess: 'edit',
        isPrivate: false,
        ownerId: OWNER,
        isDeleted: false
      },
      {
        documentId: okHarness.createdMetadata[1].documentId,
        generalAccess: 'invite',
        isPrivate: true,
        ownerId: OWNER,
        isDeleted: false
      }
    ])
    expect(okHarness.createdMetadata[1]?.isPrivate).toBe(true)

    const failHarness = createToolHarness(
      baseDoc,
      {},
      {
        writeAccessMirror: async () => {
          throw new AppError('Document access could not be saved', 503, 'SERVICE_UNAVAILABLE')
        }
      }
    )
    const failRes = await failHarness.call('create_document', {
      title: 'Blocked Note',
      private: true
    })
    expect(failRes.isError).toBe(true)
    expect(failRes.text).toContain('Invite only')
    expect(failRes.text).toContain('no document was created')
    expect(failHarness.createdMetadata).toHaveLength(0)
    expect(failHarness.errors).toHaveLength(0)
    expect(failHarness.usageCalls).toEqual([{ tool: 'create_document', outcome: 'error' }])
  })

  test('counts all server-fault arms as error and keeps caller/busy refusals as tool-error', async () => {
    // 1. loadContent unavailable -> outcome 'error', zero duplicate error log in run()
    const unavailable = createToolHarness(
      baseDoc,
      {},
      {
        readOutcome: async () => ({ status: 'unavailable' }),
        requestId: 'req-read-fail'
      }
    )
    const readRes = await unavailable.call('get_outline', { slug: 'garden' })
    expect(readRes.isError).toBe(true)
    expect(readRes.text).toContain('could not read the document right now')
    expect(unavailable.usageCalls).toEqual([{ tool: 'get_outline', outcome: 'error' }])
    expect(unavailable.errors).toHaveLength(0)
    expect(unavailable.infos.at(-1)?.meta.requestId).toBe('req-read-fail')

    // 2. All 6 writeResult server-fault arms -> outcome 'error'; upstream-unauthorized uses "nothing was saved" copy
    const serverFaults: WsApplyOutcome[] = [
      { status: 'rejected' },
      { status: 'open-failed' },
      { status: 'persist-failed' },
      { status: 'not-confirmed' },
      { status: 'unreachable' },
      { status: 'upstream-unauthorized' }
    ]
    for (const fault of serverFaults) {
      const h = createToolHarness(
        baseDoc,
        {},
        {
          applyOutcome: async () => fault,
          requestId: `req-${fault.status}`
        }
      )
      const res = await h.call('append_to_document', { slug: 'garden', markdown: 'Hello' })
      expect(res.isError).toBe(true)
      expect(h.usageCalls.at(-1)).toEqual({ tool: 'append_to_document', outcome: 'error' })
      expect(h.errors).toHaveLength(0)
      expect(h.applied[0]?.requestId).toBe(`req-${fault.status}`)
      if (fault.status === 'upstream-unauthorized') {
        expect(res.text).toContain('nothing was saved')
        expect(res.text).toContain('Do not retry now')
        expect(res.text).not.toContain('It may still be saved')
      }
    }

    // 3. Caller / contention refusals stay 'tool-error'
    const clientRefusals: WsApplyOutcome[] = [
      { status: 'conflict', detail: 'stale' },
      { status: 'invalid-content', detail: 'bad' },
      { status: 'not-found' },
      { status: 'busy' }
    ]
    for (const refusal of clientRefusals) {
      const h = createToolHarness(baseDoc, {}, { applyOutcome: async () => refusal })
      const res = await h.call('append_to_document', { slug: 'garden', markdown: 'Hello' })
      expect(res.isError).toBe(true)
      expect(h.usageCalls.at(-1)).toEqual({ tool: 'append_to_document', outcome: 'tool-error' })
    }

    // 4. post_chat_message Supabase insert error -> outcome 'error' + single error log with requestId
    const chatFail = createToolHarness(
      baseDoc,
      {},
      {
        chatOverrides: {
          postMessage: async () => {
            throw new Error('chat postMessage failed: 57014')
          }
        },
        requestId: 'req-chat-fail'
      }
    )
    const postRes = await chatFail.call('post_chat_message', {
      slug: 'garden',
      section_id: 'sec2',
      text: 'Hello'
    })
    expect(postRes.isError).toBe(true)
    expect(postRes.text).toContain('could not confirm the post')
    expect(chatFail.usageCalls.at(-1)).toEqual({ tool: 'post_chat_message', outcome: 'error' })
    expect(chatFail.errors).toHaveLength(1)
    expect((chatFail.errors[0] as [Record<string, unknown>])[0].requestId).toBe('req-chat-fail')
  })

  test('adds truncation notes for find_documents, get_outline, list_chat_rooms, and read_document plus >320k warnings', async () => {
    const makeRows = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        slug: `doc-${i + 1}`,
        title: `Doc ${i + 1}`,
        updatedAt: new Date('2026-11-01T00:00:00.000Z'),
        isPrivate: false,
        readOnly: false,
        ownerId: OWNER
      }))

    // find_documents at limit < 50 with more rows -> suggests raising limit up to 50
    const findMore = createToolHarness(baseDoc, {}, { findManyRows: (take) => makeRows(take) })
    const res20 = await findMore.call('find_documents', { limit: 20 })
    expect(res20.text).toContain(
      '[More documents exist. Narrow with query, or raise limit up to 50.]'
    )
    expect(res20.text.indexOf('[More documents exist.')).toBeGreaterThan(
      res20.text.indexOf('[End of document titles.]')
    )
    expect(res20.text).toContain('- doc-20:')
    expect(res20.text).not.toContain('- doc-21:')

    // find_documents at limit === 50 with more rows -> omits raise-limit suggestion
    const res50 = await findMore.call('find_documents', { limit: 50 })
    expect(res50.text).toContain('[More documents exist. Narrow with query.]')
    expect(res50.text).not.toContain('raise limit')

    // find_documents with exact count (no extra row) -> no truncation note
    const findExact = createToolHarness(baseDoc, {}, { findManyRows: () => makeRows(5) })
    const resExact = await findExact.call('find_documents', { limit: 5 })
    expect(resExact.text).not.toContain('[More documents exist.')

    // get_outline and read_document >320,000-char section warning + section truncation copy
    const hugeBody = 'w'.repeat(340_000)
    const hugeDoc: TiptapDocJson = {
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 1, 'toc-id': 'title' },
          content: [{ type: 'text', text: 'Big Pad' }]
        },
        {
          type: 'heading',
          attrs: { level: 2, 'toc-id': 'huge-sec' },
          content: [{ type: 'text', text: 'Huge Section' }]
        },
        { type: 'paragraph', content: [{ type: 'text', text: hugeBody }] }
      ]
    }
    const hugeHarness = createToolHarness(hugeDoc)
    const outlineRes = await hugeHarness.call('get_outline', { slug: 'garden' })
    expect(outlineRes.text).toContain('(very long: about 85,000 tokens)')
    expect(outlineRes.text).toContain('url: https://docs.example/garden?id=huge-sec')

    const partialRes = await hugeHarness.call('read_document', {
      slug: 'garden',
      section_id: 'huge-sec',
      max_chars: 1000
    })
    expect(partialRes.text).toContain(
      `Call again with a larger max_chars, up to ${MAX_READ_CHARS}.`
    )
    expect(partialRes.text).toContain(
      'This section is very long. Tell the person that only the first part was read.'
    )
    expect(partialRes.text).not.toContain('read one section at a time with section_id')

    const maxRes = await hugeHarness.call('read_document', {
      slug: 'garden',
      section_id: 'huge-sec'
    })
    expect(maxRes.text).toContain(`This section alone is longer than ${MAX_READ_CHARS}.`)
    expect(maxRes.text).toContain(
      'This section is very long. Tell the person that only the first part was read.'
    )
    expect(maxRes.text).not.toContain('read one section at a time with section_id')

    // get_outline & list_chat_rooms cap long lists to MAX_READ_CHARS with note outside frame
    const manyHeadings = Array.from({ length: 1200 }, (_, i) => ({
      type: 'heading',
      attrs: { level: 2, 'toc-id': `h-${i}` },
      content: [{ type: 'text', text: `Heading ${i} ${'x'.repeat(80)}` }]
    }))
    const manyDoc: TiptapDocJson = { type: 'doc', content: manyHeadings }
    const manyRooms = Array.from({ length: 1200 }, (_, i) => ({
      sectionId: `h-${i}`,
      messageCount: 1,
      lastActivityAt: '2026-11-01T00:00:00.000Z'
    }))
    const manyHarness = createToolHarness(
      manyDoc,
      {},
      {
        chatOverrides: { listRooms: async () => manyRooms }
      }
    )

    const cappedOutline = await manyHarness.call('get_outline', { slug: 'garden' })
    expect(cappedOutline.text).toMatch(/\[Truncated: showing [1-9]\d* of 1200 headings\.\]/)
    expect(cappedOutline.text.indexOf('[Truncated:')).toBeGreaterThan(
      cappedOutline.text.indexOf('[End of document data.]')
    )

    const cappedRooms = await manyHarness.call('list_chat_rooms', { slug: 'garden' })
    expect(cappedRooms.text).toMatch(/\[Truncated: showing [1-9]\d* of 1200 rooms\.\]/)
    expect(cappedRooms.text.indexOf('[Truncated:')).toBeGreaterThan(
      cappedRooms.text.indexOf('[End of chat data.]')
    )
  })

  test('includes padLink URLs on reads and sanitized Comment quotes in read_chat_thread', async () => {
    const docWithDupId: TiptapDocJson = {
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 1, 'toc-id': 'title' },
          content: [{ type: 'text', text: 'Title' }]
        },
        {
          type: 'heading',
          attrs: { level: 2, 'toc-id': 'sec2' },
          content: [{ type: 'text', text: 'First' }]
        },
        {
          type: 'heading',
          attrs: { level: 2, 'toc-id': 'sec2' },
          content: [{ type: 'text', text: 'Duplicate' }]
        }
      ]
    }
    const h = createToolHarness(
      docWithDupId,
      {},
      {
        chatOverrides: {
          listRooms: async () => [
            { sectionId: 'sec2', messageCount: 2, lastActivityAt: '2026-11-01T00:00:00Z' }
          ],
          readThread: async () => ({
            hasMore: false,
            messages: [
              {
                seq: 1,
                username: 'ada',
                createdAt: '2026-11-01T00:00:00Z',
                content: 'too high',
                type: 'comment',
                isReply: false,
                attachmentCount: 0,
                comment: parseCommentQuote('text', 'venue budget\n$10k')
              },
              {
                seq: 2,
                username: 'ben',
                createdAt: '2026-11-01T00:01:00Z',
                content: 'looks blurry',
                type: 'comment',
                isReply: true,
                attachmentCount: 0,
                comment: { kind: 'media' }
              }
            ]
          })
        }
      }
    )

    const outline = await h.call('get_outline', { slug: 'garden' })
    expect(outline.text).toContain('url: https://docs.example/garden?id=sec2')
    expect(outline.text).not.toContain('url: null')
    // Duplicate heading has section_id: none and no url field.
    expect(outline.text).toContain('- Duplicate [section_id: none, level 2, rev: none]')

    const docRead = await h.call('read_document', { slug: 'garden' })
    expect(docRead.text.startsWith('url: https://docs.example/garden\n\n[Document data')).toBe(true)

    const secRead = await h.call('read_document', { slug: 'garden', section_id: 'sec2' })
    expect(secRead.text).toContain('\nurl: https://docs.example/garden?id=sec2\n\n[Document data')

    const rooms = await h.call('list_chat_rooms', { slug: 'garden' })
    expect(rooms.text).toContain('url: https://docs.example/garden?chatroom=sec2')

    const thread = await h.call('read_chat_thread', { slug: 'garden', section_id: 'sec2' })
    expect(thread.text).toContain('(comment on: "venue budget $10k"): too high')
    expect(thread.text).toContain('(comment on media, reply): looks blurry')
    // Quotes stay inside the chat data frame.
    expect(thread.text.indexOf('comment on:')).toBeLessThan(
      thread.text.indexOf('[End of chat data.]')
    )
  })

  test('get_changes handles Last left, missing Last left, busy, anchor-missing, and undecodable outcomes', async () => {
    const noVisit = createToolHarness(baseDoc, {}, { readLastVisit: async () => null })
    const missing = await noVisit.call('get_changes', { slug: 'garden' })
    expect(missing.isError).toBe(true)
    expect(missing.text).toContain('no Last left time')
    expect(noVisit.usageCalls.at(-1)).toEqual({ tool: 'get_changes', outcome: 'tool-error' })

    const noSupabase = createToolHarness(baseDoc, {}, { readLastVisit: null })
    const noSupRes = await noSupabase.call('get_changes', { slug: 'garden' })
    expect(noSupRes.isError).toBe(true)
    expect(noSupRes.text).toContain('Pass an ISO 8601 since timestamp')

    const busy = createToolHarness(
      baseDoc,
      {},
      {
        computeChanges: async () => ({ ok: false, reason: 'busy' })
      }
    )
    const busyRes = await busy.call('get_changes', {
      slug: 'garden',
      since: '2026-10-01T00:00:00Z'
    })
    expect(busyRes.isError).toBe(true)
    expect(busyRes.text).toContain('busy')
    expect(busy.usageCalls.at(-1)).toEqual({ tool: 'get_changes', outcome: 'tool-error' })

    const anchorMissing = createToolHarness(
      baseDoc,
      {},
      {
        computeChanges: async () => ({ ok: false, reason: 'anchor-missing' })
      }
    )
    const anchorRes = await anchorMissing.call('get_changes', {
      slug: 'garden',
      since: '2026-10-01T00:00:00Z'
    })
    expect(anchorRes.isError).toBe(true)
    expect(anchorRes.text).toBe(
      'A saved version disappeared while reading history. Retry in a moment.'
    )
    expect(anchorMissing.usageCalls.at(-1)).toEqual({
      tool: 'get_changes',
      outcome: 'tool-error'
    })

    const undecodable = createToolHarness(
      baseDoc,
      {},
      {
        computeChanges: async () => ({
          ok: false,
          reason: 'undecodable',
          error: new Error('corrupt')
        }),
        requestId: 'req-decode-fail'
      }
    )
    const decodeRes = await undecodable.call('get_changes', {
      slug: 'garden',
      since: '2026-10-01T00:00:00Z'
    })
    expect(decodeRes.isError).toBe(true)
    expect(decodeRes.text).toContain('could not read the saved document history')
    expect(undecodable.usageCalls.at(-1)).toEqual({ tool: 'get_changes', outcome: 'error' })
    expect(undecodable.errors).toHaveLength(1)
    expect((undecodable.errors[0] as [Record<string, unknown>])[0].requestId).toBe(
      'req-decode-fail'
    )
  })

  test('advertises semantic inline formatting hints across all 4 Markdown write tools and replace_text', async () => {
    const { listTools } = createToolHarness(baseDoc)
    const tools = await listTools()
    const byName = new Map(tools.map((tool) => [tool.name, tool]))

    for (const name of [
      'create_document',
      'append_to_document',
      'edit_blocks',
      'rewrite_section'
    ]) {
      const desc = byName.get(name)?.inputSchema?.properties?.markdown?.description ?? ''
      expect(desc).toContain('==text==')
      expect(desc).toContain('<mark data-color="<hue>">text</mark>')
      expect(desc).toContain('<span data-text-color="<hue>">text</span>')
      expect(desc).toContain(SEMANTIC_DOC_COLORS.join(', '))
      expect(desc).toContain('<sup>text</sup>')
      expect(desc).toContain('<sub>text</sub>')
    }

    expect(byName.get('replace_text')?.inputSchema?.properties?.old_text?.description).toContain(
      'without Markdown symbols or inline tags'
    )
  })

  test('create_document, append_to_document, edit_blocks, rewrite_section, read_document, and replace_text handle semantic inline marks end-to-end', async () => {
    const richMarkdown =
      'Status <span data-text-color="red">blocked</span> <mark data-color="yellow">review</mark> ==note== E=mc<sup>2</sup> H<sub>2</sub>O'

    const { call, applied, createdSnapshots } = createToolHarness(
      baseDoc,
      {},
      { writeAccessMirror: async () => {} }
    )
    const rev = await sectionRev(call, 'sec2')

    // 1. create_document persists real marks through encodeContent into Yjs
    const created = await call('create_document', {
      title: 'Inline Colors',
      markdown: richMarkdown
    })
    expect(created.isError).toBeUndefined()
    expect(createdSnapshots).toHaveLength(1)
    type JsonMark = { type: string; attrs?: Record<string, unknown> }
    type JsonText = { marks?: JsonMark[] }
    type JsonBlock = { content?: JsonText[] }
    const marksOfBlocks = (blocks: readonly Record<string, unknown>[] | undefined): JsonMark[] =>
      ((blocks ?? []) as JsonBlock[])
        .flatMap((block) => block.content ?? [])
        .flatMap((node) => node.marks ?? [])

    const ydoc = new Y.Doc()
    Y.applyUpdate(ydoc, createdSnapshots[0])
    const storedDoc = TiptapTransformer.fromYdoc(ydoc, 'default') as TiptapDocJson
    const createdMarks = marksOfBlocks(storedDoc.content?.slice(1))
    expect(createdMarks).toContainEqual({ type: 'textStyle', attrs: { color: 'red' } })
    expect(createdMarks).toContainEqual({ type: 'highlight', attrs: { color: 'yellow' } })
    expect(createdMarks).toContainEqual({ type: 'highlight', attrs: { color: null } })
    expect(createdMarks.some((m) => m.type === 'superscript')).toBe(true)
    expect(createdMarks.some((m) => m.type === 'subscript')).toBe(true)

    // 2. append_to_document, edit_blocks, rewrite_section all produce valid marks passing encodeContent
    const appended = await call('append_to_document', { slug: 'garden', markdown: richMarkdown })
    expect(appended.isError).toBeUndefined()
    const edited = await call('edit_blocks', {
      slug: 'garden',
      section_id: 'sec2',
      rev,
      after_block: 0,
      markdown: richMarkdown
    })
    expect(edited.isError).toBeUndefined()
    const rewritten = await call('rewrite_section', {
      slug: 'garden',
      section_id: 'sec2',
      rev,
      markdown: richMarkdown
    })
    expect(rewritten.isError).toBeUndefined()

    expect(applied).toHaveLength(3)
    for (const req of applied) {
      if (req.mode === 'text' || req.mode === 'move') continue
      const encoded = encodeContent(req.content, { requireTitleHeading: false })
      expect(encoded.ok).toBe(true)
      const allMarks = marksOfBlocks(req.content.content)
      expect(allMarks.some((m) => m.type === 'textStyle' && m.attrs?.color === 'red')).toBe(true)
      expect(allMarks.some((m) => m.type === 'highlight' && m.attrs?.color === 'yellow')).toBe(true)
      expect(allMarks.some((m) => m.type === 'highlight' && !m.attrs?.color)).toBe(true)
      expect(allMarks.some((m) => m.type === 'superscript')).toBe(true)
      expect(allMarks.some((m) => m.type === 'subscript')).toBe(true)
    }

    // 3. read_document round-trips all inline tags cleanly and replace_text matches plain text inside them
    const richDoc: TiptapDocJson = {
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 1, 'toc-id': 'title' },
          content: [{ type: 'text', text: 'Inline Colors' }]
        },
        {
          type: 'heading',
          attrs: { level: 2, 'toc-id': 'sec2' },
          content: [{ type: 'text', text: 'Status' }]
        },
        ...(storedDoc.content?.slice(1) ?? [])
      ]
    }
    const richHarness = createToolHarness(richDoc)
    const fullRead = await richHarness.call('read_document', { slug: 'garden' })
    expect(fullRead.isError).toBeUndefined()
    expect(fullRead.text).toContain(richMarkdown)

    const richRev = await sectionRev(richHarness.call, 'sec2')
    const replaced = await richHarness.call('replace_text', {
      slug: 'garden',
      section_id: 'sec2',
      rev: richRev,
      old_text: 'Status blocked review note E=mc2 H2O',
      new_text: 'Status cleared review note E=mc2 H2O'
    })
    expect(replaced.isError).toBeUndefined()
    expect(richHarness.applied[0]).toMatchObject({
      mode: 'text',
      oldText: 'Status blocked review note E=mc2 H2O',
      newText: 'Status cleared review note E=mc2 H2O'
    })
  })

  test('MCP Markdown writes fail closed on adversarial inline HTML', async () => {
    const { call, applied } = createToolHarness(baseDoc)
    const hostile =
      '<span style="color:red">css</span> <mark data-color="bad">bad</mark> <mark data-color="red" onclick="alert(1)">xss</mark> <script>alert(1)</script>'

    const res = await call('append_to_document', { slug: 'garden', markdown: hostile })
    expect(res.isError).toBeUndefined()
    const appendReq = applied[0]
    expect(appendReq?.mode).toBe('append')
    if (appendReq && appendReq.mode === 'append') {
      const blocks = (appendReq.content.content ?? []) as Array<{
        content?: Array<{ marks?: unknown[] }>
      }>
      const marks = blocks
        .flatMap((block) => block.content ?? [])
        .flatMap((node) => node.marks ?? [])
      expect(marks).toEqual([])
      const encoded = encodeContent(appendReq.content, { requireTitleHeading: false })
      expect(encoded.ok).toBe(true)

      // Reading back escapes raw HTML tags rather than emitting executable markup
      const readBackHarness = createToolHarness({
        type: 'doc',
        content: [baseDoc.content![0], ...appendReq.content.content!]
      })
      const readBack = await readBackHarness.call('read_document', { slug: 'garden' })
      expect(readBack.text).toContain('&lt;script&gt;')
      expect(readBack.text).not.toContain('<script>')
      expect(readBack.text).not.toContain('<mark data-color="red" onclick')
    }
  })
})
