import { describe, expect, test } from 'bun:test'
import type { SupabaseClient } from '@supabase/supabase-js'
import pino from 'pino'

import type { PrismaClient } from '../../generated/prisma/client'
import {
  collectMaskCheckAuthorIds,
  createLoadMaskedAiAuthorIds,
  projectVisibleViaApp
} from '../aiProvenanceMask'
import { createWsHistoryReadPort } from '../history-stateless'

const logger = pino({ level: 'silent' })

const ALICE = '11111111-1111-4111-8111-111111111111'
const BOB = '22222222-2222-4222-8222-222222222222'
const CAROL = '33333333-3333-4333-8333-333333333333'

describe('createLoadMaskedAiAuthorIds', () => {
  test('selects only mask_ai_app_name (never full notification_preferences) and fails closed on missing rows', async () => {
    let selected = ''
    const stubQuery = {
      select: (cols: string) => {
        selected = cols
        return stubQuery
      },
      in: async () => ({
        data: [
          { id: ALICE, mask_ai_app_name: 'true' },
          { id: BOB, mask_ai_app_name: null }
          // CAROL omitted -> missing row fails closed to masked
        ],
        error: null
      })
    }
    const load = createLoadMaskedAiAuthorIds({
      getClient: () => ({ from: () => stubQuery }) as unknown as SupabaseClient,
      logger
    })

    const masked = await load([ALICE, BOB, CAROL, ALICE])
    expect(selected).toBe('id, mask_ai_app_name:notification_preferences->>mask_ai_app_name')
    expect(masked.has(ALICE)).toBe(true)
    expect(masked.has(BOB)).toBe(false)
    expect(masked.has(CAROL)).toBe(true)
  })

  test('fails closed to masked on null client, PostgREST error, or thrown exception', async () => {
    const nullLoad = createLoadMaskedAiAuthorIds({ getClient: () => null, logger })
    expect([...(await nullLoad([ALICE]))]).toEqual([ALICE])

    const errLoad = createLoadMaskedAiAuthorIds({
      getClient: () =>
        ({
          from: () => ({
            select: () => ({
              in: async () => ({ data: null, error: { message: 'db timeout' } })
            })
          })
        }) as unknown as SupabaseClient,
      logger
    })
    expect([...(await errLoad([ALICE, BOB]))]).toEqual([ALICE, BOB])

    const throwLoad = createLoadMaskedAiAuthorIds({
      getClient: () =>
        ({
          from: () => ({
            select: () => ({
              in: async () => {
                throw new Error('socket hangup')
              }
            })
          })
        }) as unknown as SupabaseClient,
      logger
    })
    expect([...(await throwLoad([ALICE]))]).toEqual([ALICE])
  })
})

describe('collectMaskCheckAuthorIds and projectVisibleViaApp', () => {
  test('skips null, AI, and viewer-owned rows when collecting mask checks', () => {
    const rows = [
      { viaApp: null, triggeredBy: ALICE },
      { viaApp: 'AI', triggeredBy: ALICE },
      { viaApp: 'Claude', triggeredBy: ALICE },
      { viaApp: 'ChatGPT', triggeredBy: BOB },
      { viaApp: 'Claude', triggeredBy: null }
    ]

    expect(collectMaskCheckAuthorIds(rows, ALICE)).toEqual([BOB])
    expect(collectMaskCheckAuthorIds(rows, null).sort()).toEqual([ALICE, BOB])
  })

  test('lets authors see their own brand while masking opted-in authors for non-authors and guests', () => {
    const masked = new Set([ALICE])
    const aliceClaude = { viaApp: 'Claude', triggeredBy: ALICE }
    const carolChatGpt = { viaApp: 'ChatGPT', triggeredBy: CAROL }
    const unattributed = { viaApp: 'Claude', triggeredBy: null }

    expect(projectVisibleViaApp(aliceClaude, ALICE, masked)).toBe('Claude')
    expect(projectVisibleViaApp(aliceClaude, BOB, masked)).toBe('AI')
    expect(projectVisibleViaApp(aliceClaude, null, masked)).toBe('AI')
    expect(projectVisibleViaApp(carolChatGpt, BOB, masked)).toBe('ChatGPT')
    expect(projectVisibleViaApp(carolChatGpt, null, masked)).toBe('ChatGPT')
    expect(projectVisibleViaApp(unattributed, BOB, masked)).toBe('AI')
    expect(projectVisibleViaApp({ viaApp: 'AI', triggeredBy: ALICE }, BOB, masked)).toBe('AI')
    expect(projectVisibleViaApp({ viaApp: null, triggeredBy: ALICE }, BOB, masked)).toBeNull()
  })
})

describe('createWsHistoryReadPort.listVersions AI provenance masking', () => {
  const createdAt = new Date('2026-12-19T10:00:00.000Z')
  const makeFakePrisma = (
    rows: Array<{
      version: number
      commitMessage: string | null
      trigger: string | null
      triggeredBy: string | null
      viaApp: string | null
      contributors: string[]
      createdAt: Date
    }>,
    anchorRow?: (typeof rows)[number]
  ) =>
    ({
      documents: {
        findMany: async () => rows,
        findFirst: async () => anchorRow ?? null
      },
      documentClientAuthor: {
        findMany: async () => []
      }
    }) as unknown as PrismaClient

  test('author sees own brand, non-author and anonymous viewers see masked AI across both page rows and anchor', async () => {
    const pageRows = [
      {
        version: 4,
        commitMessage: '',
        trigger: 'mcp',
        triggeredBy: ALICE,
        viaApp: 'Claude',
        contributors: [],
        createdAt
      },
      {
        version: 3,
        commitMessage: '',
        trigger: 'mcp',
        triggeredBy: CAROL,
        viaApp: 'ChatGPT',
        contributors: [],
        createdAt
      },
      {
        version: 2,
        commitMessage: '',
        trigger: 'websocket',
        triggeredBy: BOB,
        viaApp: null,
        contributors: [BOB],
        createdAt
      }
    ]
    const anchorRow = {
      version: 1,
      commitMessage: '',
      trigger: 'mcp',
      triggeredBy: ALICE,
      viaApp: 'Claude',
      contributors: [],
      createdAt: new Date('2026-12-18T10:00:00.000Z')
    }

    const maskQueries: string[][] = []
    const port = createWsHistoryReadPort({
      prisma: makeFakePrisma(pageRows, anchorRow),
      resolveProfiles: async () => ({}),
      loadMaskedAiAuthorIds: async (ids) => {
        maskQueries.push(ids)
        return new Set(ids.filter((id) => id === ALICE))
      },
      logger
    })

    // Author Alice sees her own 'Claude' on both page and anchor; only Carol is checked for masking
    const asAlice = await port.listVersions({
      documentId: 'doc-1',
      since: '2026-12-18T12:00:00.000Z',
      viewerUserId: ALICE
    })
    expect(asAlice.versions.map((v) => v.viaApp)).toEqual(['Claude', 'ChatGPT', null])
    expect(asAlice.anchor?.viaApp).toBe('Claude')
    expect(maskQueries[0]).toEqual([CAROL])

    // Non-author Bob sees Alice masked to 'AI' (both page and anchor) and Carol unmasked as 'ChatGPT'
    const asBob = await port.listVersions({
      documentId: 'doc-1',
      since: '2026-12-18T12:00:00.000Z',
      viewerUserId: BOB
    })
    expect(asBob.versions.map((v) => v.viaApp)).toEqual(['AI', 'ChatGPT', null])
    expect(asBob.anchor?.viaApp).toBe('AI')
    expect([...maskQueries[1]].sort()).toEqual([ALICE, CAROL])

    // Anonymous / guest viewer (viewerUserId omitted) sees Alice masked to 'AI' and Carol as 'ChatGPT'
    const asAnon = await port.listVersions({
      documentId: 'doc-1',
      since: '2026-12-18T12:00:00.000Z'
    })
    expect(asAnon.versions.map((v) => v.viaApp)).toEqual(['AI', 'ChatGPT', null])
    expect(asAnon.anchor?.viaApp).toBe('AI')
  })

  test('fails closed to AI when loadMaskedAiAuthorIds throws without breaking version listing', async () => {
    const port = createWsHistoryReadPort({
      prisma: makeFakePrisma([
        {
          version: 1,
          commitMessage: '',
          trigger: 'mcp',
          triggeredBy: ALICE,
          viaApp: 'Claude',
          contributors: [],
          createdAt
        }
      ]),
      resolveProfiles: async () => ({}),
      loadMaskedAiAuthorIds: async () => {
        throw new Error('supabase down')
      },
      logger
    })

    const asBob = await port.listVersions({ documentId: 'doc-1', viewerUserId: BOB })
    expect(asBob.versions[0]?.viaApp).toBe('AI')

    // Author still sees own brand even while mask service is down (no lookup needed)
    const asAlice = await port.listVersions({ documentId: 'doc-1', viewerUserId: ALICE })
    expect(asAlice.versions[0]?.viaApp).toBe('Claude')
  })
})
