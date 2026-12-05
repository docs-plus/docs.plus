/**
 * Zero-Docker tests for `seed-review`: module boundaries, fail-closed safety gates,
 * signal-safe reviewer muting, document history diffs, and chat fixture integrity.
 */

import { describe, expect, it } from 'bun:test'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'

import type { SupabaseClient } from '@supabase/supabase-js'

import * as seed from '../../scripts/seed-review/fixture-builder'
import { withQuietOfflineReviewer } from '../../scripts/seed-review/quiet-reviewer'
import { assertLocalOnlyEnvironment, parseCliArgs } from '../../scripts/seed-review/safety-guards'
import type * as T from '../../scripts/seed-review/types'
import { getMigrationSchema } from '../../src/lib/migration-extensions'
import { noSectionChanges } from '../../src/modules/document-changes/domain/compareDocs'

const SEED_DIR = path.resolve(import.meta.dir, '../../scripts/seed-review')
const PURE_MODULES =
  'constants.ts pm-nodes.ts doc-v1-content.ts doc-fixture.ts workspace-fixture.ts chat-scripts.ts chat-fixture.ts fixture-builder.ts quiet-reviewer.ts'.split(
    ' '
  )
const FORBIDDEN_PURE_IMPORTS =
  'node:fs fs config/env lib/prisma lib/supabase lib/redis lib/padTitleChange @supabase/supabase-js'.split(
    ' '
  )

const makeJwt = (payload: Record<string, unknown>): string => {
  const b64 = (obj: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url')
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.sig`
}

const makeLocalEnv = (overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => ({
  NODE_ENV: 'development',
  DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:5432/docsplus',
  SUPABASE_URL: 'http://127.0.0.1:54321',
  NEXT_PUBLIC_SUPABASE_URL: 'http://localhost:54321',
  SUPABASE_SERVICE_ROLE_KEY: ['sb_sec', 'ret_N7UND0UgjKTVK-Uodkm0Hg_xSvEMPvz'].join(''),
  REDIS_HOST: '127.0.0.1',
  REDIS_PORT: '6379',
  PERSIST_TO_LOCAL_STORAGE: 'true',
  WEB_URL: 'http://localhost:3000',
  NEXT_PUBLIC_RESTAPI_URL: 'http://localhost:4000/api',
  ...overrides
})

const makeTestFixtures = () => {
  const u = (n: number, name: string, isSynthetic = true): T.PersonaUser => ({
    id: `11111111-1111-4111-8111-11111111110${n}`,
    email: `${name}@docs.plus.local`,
    username: name,
    fullName: name,
    isSynthetic
  })
  const personas: T.SeedPersonas = {
    reviewer: u(1, 'alex', false),
    reviewerSource: 'flag',
    maya: u(2, 'maya'),
    devon: u(3, 'devon'),
    priya: u(4, 'priya'),
    samir: u(5, 'samir'),
    clara: u(6, 'clara'),
    omar: u(7, 'omar')
  }
  const a = (f: string) => ({
    url: `http://localhost:4000/api/plugins/hypermultimedia/doc/${f}`,
    width: 1200,
    height: 720
  })
  const docMedia: T.DocMediaSet = {
    archDiagram: a('d17-diagrams.png'),
    floatPhoto: a('sample-photo.jpg'),
    shareCard: a('d23-share-card.png'),
    historyPreview: a('d16-history.png'),
    deprecatedDraft: a('d2-outline.png'),
    demoVideo: a('demo-video.mp4'),
    demoAudio: a('demo-audio.mp3')
  }
  const m = (
    p: string,
    type: T.MessageMediaPayload['type'],
    extra?: Partial<T.MessageMediaPayload>
  ) => ({
    path: p,
    url: p,
    type,
    name: p,
    size: 1024,
    ...extra
  })
  const img = (p: string, spoiler?: boolean) =>
    m(p, 'image', { width: 800, height: 600, ...(spoiler ? { spoiler } : {}) })
  const chatMedia: T.ChatMediaSet = {
    mosaicMedias: [img('u/c/1.png'), img('u/c/2.png'), img('u/c/3.png')],
    voiceMedia: m('u/c/v.wav', 'audio', { duration: 2.4, waveform: Array(40).fill(50) }),
    nonVoiceAudioMedia: m('u/c/a.mp3', 'audio'),
    spoilerImageMedia: img('u/c/s.jpg', true),
    videoMedia: m('u/c/v.mp4', 'video', { width: 1280, height: 704 }),
    mdMedia: m('u/c/c.md', 'file')
  }
  return { personas, docMedia, chatMedia }
}

const collectRows = (groups: readonly T.ChannelOpsGroup[]): T.SeedMessageInsertRow[] =>
  groups.flatMap((g) =>
    g.ops.flatMap((op) =>
      op.kind === 'insert' ? [op.row] : op.kind === 'bulk-insert' ? op.rows : []
    )
  )

describe('seed-review static module boundaries', () => {
  const transpiler = new Bun.Transpiler({ loader: 'ts' })

  it('safety-guards.ts imports only node:* built-ins and ./types across all import kinds', () => {
    const source = fs.readFileSync(path.join(SEED_DIR, 'safety-guards.ts'), 'utf8')
    expect(
      transpiler
        .scanImports(source)
        .filter((imp) => !imp.path.startsWith('node:') && imp.path !== './types')
    ).toEqual([])
  })

  it.each(PURE_MODULES)('%s imports zero infra, fs, or config/env modules', (fileName) => {
    const source = fs.readFileSync(path.join(SEED_DIR, fileName), 'utf8')
    const imports = transpiler.scanImports(source).map((imp) => imp.path)
    for (const f of FORBIDDEN_PURE_IMPORTS) {
      expect(imports.some((spec) => spec === f || spec.includes(f))).toBe(false)
    }
    expect(transpiler.transformSync(source)).not.toContain('process.env')
  })

  it('seed-review-document.ts performs zero process.env mutation', () => {
    const compiled = transpiler.transformSync(
      fs.readFileSync(path.resolve(SEED_DIR, '../seed-review-document.ts'), 'utf8')
    )
    for (const bad of ['delete process.env', 'process.env.LOG_LEVEL', 'process.env.REDIS_HOST']) {
      expect(compiled).not.toContain(bad)
    }
  })
})

describe('seed-review 7 fail-closed safety gates', () => {
  it('accepts valid local env + legacy supabase-demo JWT and derives companion slug', () => {
    const env = makeLocalEnv()
    const opts = parseCliArgs(['--slug', 'Review-Canary', '--user', 'alex@example.com'], env)
    expect([opts.slug, opts.user]).toEqual(['review-canary', 'alex@example.com'])
    expect(assertLocalOnlyEnvironment(opts, env)).toMatchObject({
      slug: 'review-canary',
      companionSlug: 'review-canary-notes',
      dbHost: '127.0.0.1',
      dbPort: 5432,
      dbName: 'docsplus',
      supabasePort: 54321,
      redisPort: 6379
    })
    const jwtEnv = makeLocalEnv({
      SUPABASE_SERVICE_ROLE_KEY: makeJwt({ iss: 'supabase-demo', role: 'service_role' })
    })
    expect(() => assertLocalOnlyEnvironment(parseCliArgs([], jwtEnv), jwtEnv)).not.toThrow()
  })

  type GateCase = readonly [number, string, Record<string, string | undefined>, string[]?]
  const hostedRefJwt = makeJwt({ iss: 'supabase-demo', ref: 'proj' })
  const rejectedCases: readonly GateCase[] = [
    [1, 'NODE_ENV=production', { NODE_ENV: 'production' }],
    [1, 'APP_ENV=prod', { APP_ENV: 'prod' }],
    [1, 'ENVIRONMENT=production', { ENVIRONMENT: 'production' }],
    [2, 'remote Postgres', { DATABASE_URL: 'postgresql://u:p@db.prod:5432/docsplus' }],
    [2, 'non-local db', { DATABASE_URL: 'postgresql://u:p@localhost:5432/production' }],
    [2, 'bad protocol', { DATABASE_URL: 'mysql://u:p@localhost:3306/docsplus' }],
    [2, 'strict sslmode', { DATABASE_URL: 'postgres://u:p@localhost/docsplus?sslmode=require' }],
    [3, 'hosted SUPABASE_URL', { SUPABASE_URL: 'https://abc.supabase.co' }],
    [3, 'https public URL', { NEXT_PUBLIC_SUPABASE_URL: 'https://localhost:54321' }],
    [4, 'empty key', { SUPABASE_SERVICE_ROLE_KEY: '' }],
    [4, 'hosted sb_secret', { SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_hosted_key' }],
    [4, 'bad JWT issuer', { SUPABASE_SERVICE_ROLE_KEY: makeJwt({ iss: 'supabase' }) }],
    [4, 'JWT hosted ref', { SUPABASE_SERVICE_ROLE_KEY: hostedRefJwt }],
    [5, 'remote REDIS_HOST', { REDIS_HOST: 'redis.internal.corp' }],
    [5, 'REDIS_TLS=true', { REDIS_TLS: 'true' }],
    [6, 'bad slug', {}, ['--slug', 'company-handbook']],
    [6, 'https WEB_URL', {}, ['--web-url', 'https://docs.plus']],
    [6, 'remote REST URL', {}, ['--rest-api-url', 'http://api.prod/api']],
    [7, 'local storage off', { PERSIST_TO_LOCAL_STORAGE: 'false' }]
  ]

  it.each(rejectedCases)('gate %i rejects %s', (gate, _label, overrides, argv = []) => {
    const env = makeLocalEnv(overrides)
    expect(() => assertLocalOnlyEnvironment(parseCliArgs(argv, env), env)).toThrow(
      new RegExp(`Safety gate ${gate}`)
    )
  })
})

describe('withQuietOfflineReviewer signal & error hardening', () => {
  type UpdateResult = { error: { message: string } | null }
  const { reviewer } = makeTestFixtures().personas
  const BACKUP = {
    status: 'ONLINE',
    online_at: '2026-12-04T10:00:00.000Z',
    notification_preferences: { push_enabled: true, email_enabled: true, custom_pref: 'keep' }
  }

  const makeMock = (
    selectResult: { data: unknown; error: { message: string } | null },
    updateResults: Array<UpdateResult | Promise<UpdateResult>> = []
  ) => {
    const updates: Array<Record<string, unknown>> = []
    let selectCalls = 0
    const client = {
      from: () => ({
        select: () => ({ eq: () => ({ single: async () => ((selectCalls += 1), selectResult) }) }),
        update: (payload: Record<string, unknown>) => ({
          eq: async () => (updates.push(payload), await (updateResults.shift() ?? { error: null }))
        })
      })
    } as unknown as SupabaseClient
    return { client, updates, getSelectCalls: () => selectCalls }
  }

  const runQuiet = (
    client: SupabaseClient,
    opts?: Parameters<typeof withQuietOfflineReviewer>[3],
    fn: () => Promise<number> = async () => 0,
    target = reviewer
  ) => withQuietOfflineReviewer(client, target, fn, opts)

  const sigCounts = (e: EventEmitter) => [e.listenerCount('SIGINT'), e.listenerCount('SIGTERM')]

  it('bypasses DB for synthetic reviewers and fails closed on SELECT/schema/UPDATE errors', async () => {
    const synth = makeMock({ data: null, error: null })
    expect(
      await runQuiet(synth.client, undefined, async () => 42, { ...reviewer, isSynthetic: true })
    ).toBe(42)
    expect(synth.getSelectCalls()).toBe(0)

    const selErr = makeMock({ data: null, error: { message: 'conn refused' } })
    await expect(runQuiet(selErr.client)).rejects.toThrow(/conn refused/)

    const bad = makeMock({
      data: { status: 'ONLINE', online_at: null, notification_preferences: ['x'] },
      error: null
    })
    await expect(runQuiet(bad.client)).rejects.toThrow(/plain object/)
    expect(bad.updates).toHaveLength(0)

    const updErr = makeMock({ data: BACKUP, error: null }, [{ error: { message: 'rls denied' } }])
    const emitter = new EventEmitter()
    await expect(runQuiet(updErr.client, { signalTarget: emitter })).rejects.toThrow(/rls denied/)
    expect(updErr.updates).toHaveLength(1)
    expect(sigCounts(emitter)).toEqual([0, 0])
  })

  it('mutes then restores backup on error and warns without masking on restore timeout', async () => {
    const never = new Promise<UpdateResult>(() => {})
    const mock = makeMock({ data: BACKUP, error: null }, [{ error: null }, never])
    const warnings: string[] = []
    const emitter = new EventEmitter()

    await expect(
      runQuiet(
        mock.client,
        { restoreTimeoutMs: 25, onStderr: (msg) => warnings.push(msg), signalTarget: emitter },
        async () => {
          expect(sigCounts(emitter)).toEqual([1, 1])
          throw new Error('boom inside seed')
        }
      )
    ).rejects.toThrow('boom inside seed')

    expect(mock.updates).toEqual([
      {
        status: 'OFFLINE',
        online_at: null,
        notification_preferences: { push_enabled: false, email_enabled: false, custom_pref: 'keep' }
      },
      BACKUP
    ])
    expect(warnings.some((w) => w.includes('Timed out') && w.includes(reviewer.email))).toBe(true)
    expect(sigCounts(emitter)).toEqual([0, 0])
  })

  it('restores once on SIGINT (130) and exits immediately on second signal', async () => {
    let releaseRestore!: () => void
    const pending = new Promise<UpdateResult>((r) => {
      releaseRestore = () => r({ error: null })
    })
    const mock = makeMock({ data: BACKUP, error: null }, [{ error: null }, pending])
    const emitter = new EventEmitter()
    const exitCodes: number[] = []

    await runQuiet(
      mock.client,
      { signalTarget: emitter, exit: (c) => exitCodes.push(c) },
      async () => {
        emitter.emit('SIGINT')
        emitter.emit('SIGINT')
        expect(exitCodes).toEqual([130])
        releaseRestore()
      }
    )
    expect(mock.updates).toEqual([expect.objectContaining({ status: 'OFFLINE' }), BACKUP])
    expect(sigCounts(emitter)).toEqual([0, 0])
  })
})

describe('buildDocumentFixture + buildChatFixture pure in-process matrix', () => {
  const now = new Date('2026-12-04T12:00:00.000Z')
  const { personas, docMedia, chatMedia } = makeTestFixtures()
  const webUrl = 'http://localhost:3000'
  const docFixture = seed.buildDocumentFixture({
    documentId: 'DocMainSeedTest0001',
    slug: 'local-review',
    companionDocumentId: 'DocCompSeedTest0002',
    companionSlug: 'local-review-notes',
    webUrl,
    personas,
    media: docMedia,
    now
  })
  const doc = docFixture.result
  const H = seed.HEADING_IDS

  it('builds 8 main versions + companion in 8 Yjs decodes with PM schema + History Compare diffs', () => {
    const [v1, v2, v3, v4, v5, v6, v7, v8] = docFixture.main.versions
    expect([
      docFixture.yjsDecodeCount,
      docFixture.main.versions.length,
      docFixture.companion.versions.length
    ]).toEqual([8, 8, 1])
    if (!v2 || !v3 || !v4 || !v5 || !v6 || !v7 || !v8) throw new Error('Expected 8 versions')

    const schema = getMigrationSchema()
    for (const v of [...docFixture.main.versions, docFixture.companion.versions[0]]) {
      expect(() => schema.nodeFromJSON(v.json).check()).not.toThrow()
    }
    expect(Object.keys(v8.sectionPrints.s).length).toBeGreaterThan(10)
    expect(docFixture.main.projection.decodeOk && docFixture.companion.projection.decodeOk).toBe(
      true
    )
    expect(
      Boolean(docFixture.main.projection.cardPayload && docFixture.main.projection.printsPayload)
    ).toBe(true)

    expect(docFixture.main.versions.map((v) => v.trigger).join(',')).toBe(
      'websocket,websocket,checkpoint,revert-backup,revert,mcp,websocket,websocket'
    )
    expect([v1.changeSummary.title, v2.changeSummary.title]).toEqual([
      seed.INITIAL_TITLE,
      seed.FINAL_TITLE
    ])
    expect(v2.changeSummary.sectionsModified).toBeGreaterThanOrEqual(3)
    expect(v3.bytes.equals(v2.bytes)).toBe(true)
    expect(v3.changeSummary).toEqual({ v: 1, title: seed.FINAL_TITLE, ...noSectionChanges() })
    expect(v5.createdAt.getTime() - v4.createdAt.getTime()).toBe(10_000)
    expect(v5.changeSummary.wordsRemoved).toBeGreaterThan(0)
    expect([v6.changeSummary.sectionsRemoved, v6.sectionPrints.s[H.legacyProxy]]).toEqual([
      1,
      undefined
    ])
    expect([
      v7.createdAt.getTime() - v6.createdAt.getTime(),
      v7.changeSummary.sectionsAdded
    ]).toEqual([75_000, 1])
    expect(v7.sectionPrints.s[H.canaryVerify]).toBeDefined()
    expect(JSON.stringify(v7.json)).toContain(seed.ARCH_RENAMED_TITLE_V7)

    const v8JsonStr = JSON.stringify(v8.json)
    expect(v8JsonStr).toContain('Approved social preview card layout for Q4 launch')
    expect(v8JsonStr).not.toContain('img-release-deprecated-1')
    expect(v8JsonStr).toContain(seed.MEDIA_COMMENT_CAPTION_V8)

    const changed = new Set(doc.changedTocIdsSinceLastLeft)
    for (const id of [
      H.authTokens,
      H.archOverview,
      H.dbMigrations,
      H.releaseNotes,
      H.canaryVerify
    ]) {
      expect(changed.has(id)).toBe(true)
    }
    expect(changed.has(H.quietControl) || changed.has(H.mediaStorage)).toBe(false)
  })

  it('enforces chat referential integrity, Phase A/B timestamp ordering, heading anchors, and RPC payloads', () => {
    const head = docFixture.main.versions[7]
    if (!head) throw new Error('Missing head version')
    const channelIds = seed.allocateChannelIds(doc.documentId)
    const { documentId, title, previousTitle, lastLeftAt } = doc
    const setup = seed.buildWorkspaceSetup({
      documentId,
      title,
      previousTitle,
      lastLeftAt,
      personas,
      now,
      channelIds
    })
    const chat = seed.buildChatFixture({ doc, personas, webUrl, now, channelIds, chatMedia, setup })
    expect([chat.titleChangeNotice, chat.titleRenameAt]).toEqual([
      setup.titleChangeNotice,
      setup.titleRenameAt
    ])

    // Invariant 1: every heading channel exists in head sectionPrints.s; empty controls stay omitted.
    const headPrints = head.sectionPrints.s
    const seededHeadingIds = new Set(chat.headingChannels.map((ch) => ch.heading_id))
    for (const ch of chat.headingChannels) expect(headPrints[ch.heading_id]).toBeDefined()
    expect(Boolean(headPrints[H.quietControl] && headPrints[H.emptyDiscuss])).toBe(true)
    expect(seededHeadingIds.has(H.quietControl) || seededHeadingIds.has(H.emptyDiscuss)).toBe(false)

    // Invariant 2: Phase A created_at < lastLeftAt and Phase B created_at > lastLeftAt.
    const lastLeftMs = lastLeftAt.getTime()
    const phaseARows = collectRows(chat.phaseAByChannel)
    const phaseBRows = collectRows(chat.phaseBByChannel)
    for (const r of phaseARows) expect(new Date(r.created_at).getTime()).toBeLessThan(lastLeftMs)
    for (const r of phaseBRows) expect(new Date(r.created_at).getTime()).toBeGreaterThan(lastLeftMs)

    // Invariant 3: pins, bookmarks, replies, edits, soft-deletes, and reactions target inserted IDs.
    const allRows = [...phaseARows, ...phaseBRows]
    const rowChannelById = new Map(allRows.map((r) => [r.id, r.channel_id]))
    expect(rowChannelById.size).toBe(allRows.length)
    for (const pin of chat.pins) expect(rowChannelById.get(pin.message_id)).toBe(pin.channel_id)
    for (const bm of chat.bookmarks) expect(rowChannelById.has(bm.message_id)).toBe(true)
    for (const r of allRows) {
      if (r.reply_to_message_id)
        expect(rowChannelById.get(r.reply_to_message_id)).toBe(r.channel_id)
    }
    for (const g of [...chat.phaseAByChannel, ...chat.phaseBByChannel]) {
      for (const op of g.ops) {
        if (op.kind === 'edit' || op.kind === 'soft-delete' || op.kind === 'reaction-update') {
          expect(rowChannelById.get(op.messageId)).toBe(g.channelId)
        }
      }
    }

    expect(new Set(chat.workspaceMembers.map((m) => m.follow_state))).toEqual(
      new Set(['following', 'muted', 'none'])
    )
    expect(
      new Set(
        chat.channelMembers
          .filter((m) => m.member_id === personas.reviewer.id)
          .map((m) => m.notif_state)
      )
    ).toEqual(new Set(['ALL', 'MENTIONS', 'MUTED']))

    const headJsonStr = JSON.stringify(head.json)
    expect(headJsonStr).toContain(seed.TEXT_COMMENT_QUOTE)
    expect(headJsonStr).toContain(docMedia.historyPreview.url)
    expect(headJsonStr).toContain(seed.MEDIA_COMMENT_CAPTION_V8)

    const commentMeta = (rows: T.SeedMessageInsertRow[], chId: string) =>
      rows.find((r) => r.channel_id === chId && r.type === 'comment')?.metadata
    expect(commentMeta(phaseARows, channelIds.rolloutCheck)).toEqual({
      comment: {
        v: 1,
        kind: 'text',
        heading_id: H.rolloutCheck,
        section_title: doc.anchors.textQuoteSectionTitle,
        content: seed.TEXT_COMMENT_QUOTE
      }
    })
    expect(commentMeta(phaseBRows, channelIds.releaseNotes)).toEqual({
      comment: {
        v: 1,
        kind: 'media',
        heading_id: H.releaseNotes,
        section_title: doc.anchors.mediaCommentSectionTitle,
        node_type: 'image',
        src: docMedia.historyPreview.url,
        caption: seed.MEDIA_COMMENT_CAPTION_V8,
        preview: { kind: 'img', src: docMedia.historyPreview.url }
      }
    })

    const { maya, devon, priya } = personas
    const rpc = (id: string, editors: string[], actor: string, slug: string) => ({
      p_document_id: id,
      p_editor_ids: editors,
      p_only_user: null,
      p_actor_id: actor,
      p_action_url: `${webUrl}/${slug}#history?compare=since`,
      p_occupant_ids: []
    })
    expect(chat.mainContentChangeRpc).toEqual(
      rpc(documentId, [maya.id, devon.id, priya.id], priya.id, 'local-review')
    )
    expect(chat.companion.contentChangeRpc).toEqual(
      rpc(doc.companionDocumentId, [maya.id], maya.id, 'local-review-notes')
    )
  })
})
