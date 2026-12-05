/** Pure 8-version review document and companion pad fixture builder (8 Yjs decodes, zero I/O). */

import { diffSectionPrints } from '@docs.plus/doc-diff'
import * as Y from 'yjs'

import { padLink } from '../../src/lib/padLink'
import { normalizeSlug } from '../../src/lib/slug'
import {
  computeDocumentSectionPrintsOutcome,
  extractSnapshotProjection
} from '../../src/lib/snapshotProjection'
import { noSectionChanges } from '../../src/modules/document-changes/domain/compareDocs'
import type { TiptapDocJson } from '../../src/modules/document-content/types'
import { titleOf } from '../../src/modules/social-card/domain/extract'
import { computeVersionChangeSummaryFromJson } from '../../src/modules/social-card/domain/versionChangeSummary'
import type { VersionTrigger } from '../../src/types/versionTrigger'
import * as c from './constants'
import { buildSloTable, buildV1DocumentJson, MERMAID_V7 } from './doc-v1-content'
import * as pm from './pm-nodes'
import type {
  BuildDocumentFixtureInput,
  BuiltClientAuthorRow,
  BuiltDocumentFixture,
  BuiltSeedDocument,
  BuiltVersionRow,
  SeedPersonas
} from './types'

const buildVersionRow = (input: {
  version: number
  raw: Uint8Array
  label: string
  prevJson: TiptapDocJson | null
  trigger: VersionTrigger
  triggeredBy: string | null
  commitMessage: string | null
  contributors: string[]
  createdAt: Date
}): BuiltVersionRow => {
  const { bytes, json } = pm.stripValidateAndDecode(input.raw, input.label)
  const printsOutcome = computeDocumentSectionPrintsOutcome(json, bytes.byteLength)
  if (!printsOutcome.prints) {
    throw new Error(
      `computeDocumentSectionPrintsOutcome skipped ${input.label}: ${printsOutcome.reason}`
    )
  }
  const changeSummary = computeVersionChangeSummaryFromJson(json, input.prevJson, (err, tocId) => {
    throw new Error(`changeSummary section error on ${input.label} (${tocId}): ${String(err)}`)
  })
  return {
    version: input.version,
    bytes,
    json,
    trigger: input.trigger,
    triggeredBy: input.triggeredBy,
    commitMessage: input.commitMessage,
    contributors: input.contributors,
    createdAt: input.createdAt,
    sectionPrints: printsOutcome.prints,
    changeSummary
  }
}

const authorRow = (
  documentId: string,
  clientId: number,
  userId: string,
  firstSeenAt: Date,
  isAnonymous = false
): BuiltClientAuthorRow => ({
  documentId,
  clientId: BigInt(clientId),
  userId,
  isAnonymous,
  firstSeenAt
})

const evolveMainSnapshots = (opts: {
  slug: string
  companionSlug: string
  webUrl: string
  media: BuildDocumentFixtureInput['media']
}) => {
  const H = c.HEADING_IDS
  const session = new pm.MultiAuthorYDocSession()
  try {
    const v1Blocks = pm.cloneBlocksFromPm(buildV1DocumentJson(opts).content ?? [])
    session.applyEdit('reviewer', (f) => f.insert(0, v1Blocks))
    const v1 = session.snapshot()

    session.applyEdit('reviewer', (f) => pm.replaceHeadingLabel(f, H.title, c.FINAL_TITLE))
    session.applyEdit('maya', (f) => {
      pm.withParagraphText(f, H.execSummary, 1, (xmlText) => {
        xmlText.insert(
          xmlText.length,
          ' Maya added multi-author rollout sign-off tracking across all sections.'
        )
      })
      pm.insertAfterHeading(f, H.archOverview, 2, [
        pm.p(
          'Desktop chatrooms now share one responsive shell across Bottom Dock, Right Dock, and Full Chat Mode while keeping heading-anchored unread counters synchronized in real time.'
        )
      ])
    })
    session.applyEdit('anonymous', (f) => {
      pm.insertAfterHeading(f, H.qaMatrixPlan, 2, [
        pm.p(
          'Guest QA note: verified anonymous public-pad read path, signed chat media previews, and dark-mode contrast on 1280 px screens.'
        )
      ])
    })
    const v2 = session.snapshot()

    session.applyEdit('devon', (f) => {
      pm.insertAfterHeading(f, H.execSummary, 3, [
        pm.p('Temporary draft experiment reverted during design review.')
      ])
    })
    const v4 = session.snapshot()

    session.applyEdit('reviewer', (f) => f.delete(pm.findHeadingIndex(f, H.execSummary) + 3, 1))
    const v5 = session.snapshot()

    session.applyEdit('priya', (f) => {
      pm.insertAfterHeading(f, H.authTokens, 2, [
        pm.p(
          'Magic-link sessions consume #token_hash client-side so auth tokens never appear in server access logs or Referer headers.'
        )
      ])
      pm.deleteSectionByHeadingId(f, H.legacyProxy)
      pm.withParagraphText(f, H.execSummary, 2, (xmlText) => {
        const target = 'every critical health probe turns green'
        const start = pm.requireSubstringIndex(xmlText.toString(), target, 'v6 execSummary format')
        xmlText.format(start, target.length, { bold: {}, highlight: { color: '#fef08a' } })
      })
    })
    const v6 = session.snapshot()

    session.applyEdit('maya', (f) => {
      pm.replaceHeadingLabel(f, H.archOverview, c.ARCH_RENAMED_TITLE_V7)
      const archIdx = pm.findHeadingIndex(f, H.archOverview)
      pm.replaceBlock(f, pm.findNextIndexByNodeName(f, archIdx, 'codeBlock'), [
        pm.codeBlock('mermaid', MERMAID_V7)
      ])
      pm.insertAfterHeading(f, H.yjsSnapshots, 2, [
        pm.p(
          'Section print hashing runs inside the persistence worker with an 8 MiB snapshot cap and a 64 KiB JSONB ceiling so TOC change indicators stay constant-time.'
        )
      ])
      f.insert(
        f.length,
        pm.cloneBlocksFromPm([
          pm.heading(2, H.canaryVerify, c.SECTION_TITLES.canaryVerify),
          pm.p(
            'Added after sign-off: monitor canary error budget, WebSocket reconnect count, and Supabase pgmq lag for 30 minutes before expanding to 100% traffic.'
          )
        ])
      )
    })
    session.applyEdit('devon', (f) => {
      const rolloutIdx = pm.findHeadingIndex(f, H.rolloutCheck)
      const bulletListNode = f.get(pm.findNextIndexByNodeName(f, rolloutIdx, 'bulletList'))
      if (!(bulletListNode instanceof Y.XmlElement) || bulletListNode.length < 3) {
        throw new Error(`Expected bulletList with >= 3 items under "${H.rolloutCheck}"`)
      }
      bulletListNode.delete(1, 1)

      pm.withParagraphText(f, H.apiRateLimit, 1, (xmlText) => {
        const cut =
          ' Legacy HTTP polling fallback stays active only until v7 removes the deprecated row.'
        xmlText.delete(
          pm.requireSubstringIndex(xmlText.toString(), cut, 'v7 SLO intro cut'),
          cut.length
        )
      })
      const sloIdx = pm.findHeadingIndex(f, H.apiRateLimit)
      pm.replaceBlock(f, pm.findNextIndexByNodeName(f, sloIdx, 'table'), [
        buildSloTable({
          p99SaveMs: '210 ms',
          chatRateLimit: '20 msg/min (RLS enforced)',
          includeDeprecatedPollingRow: false
        })
      ])
    })
    const v7 = session.snapshot()

    session.applyEdit('devon', (f) => {
      pm.insertAfterHeading(f, H.dbMigrations, 2, [
        pm.pInline(
          'Updated ',
          pm.inlineCode('20261204120000_harden_message_counter_batch_worker.sql'),
          ': ',
          pm.inlineCode('message_counter_batch_worker()'),
          ' now executes as SECURITY DEFINER restricted strictly to ',
          pm.inlineCode('service_role'),
          '.'
        )
      ])
    })
    session.applyEdit('priya', (f) => {
      const cardImage = pm.findImageInParagraph(f, 'img-release-card-1')
      cardImage.setAttribute('caption', 'Approved social preview card layout for Q4 launch')
      cardImage.setAttribute('alt', 'Approved social preview card layout for Q4 launch')

      const deprecatedIdx = pm.findImageParagraphByKeyId(f, 'img-release-deprecated-1')
      f.delete(deprecatedIdx, 1)
      f.insert(
        deprecatedIdx,
        pm.cloneBlocksFromPm([
          pm.imageParagraph({
            keyId: 'img-release-history-2',
            src: opts.media.historyPreview.url,
            alt: c.MEDIA_COMMENT_CAPTION_V8,
            caption: c.MEDIA_COMMENT_CAPTION_V8,
            width: 680,
            height: pm.scaledHeight(opts.media.historyPreview, 680)
          })
        ])
      )
    })
    const v8 = session.snapshot()
    session.assertAllClientsRegistered()
    return { v1, v2, v4, v5, v6, v7, v8 }
  } finally {
    session.destroy()
  }
}

const buildCompanionDocument = (
  companionDocumentId: string,
  companionSlug: string,
  mainSlug: string,
  webUrl: string,
  personas: SeedPersonas,
  nowMs: number
): BuiltSeedDocument => {
  const { reviewer, maya } = personas
  const createdAt = new Date(nowMs - 26 * c.HOUR_MS)
  const raw = pm.encodeSingleAuthorDoc(c.CLIENT_IDS.maya, [
    pm.heading(1, 'hdCmp00TitleNote', c.COMPANION_TITLE),
    pm.p(
      'Companion field log linked from Q4 Release Launch Playbook for cross-pad hovercard and All docs bell verification.',
      { paragraphStyle: 'subtitle' }
    ),
    pm.heading(2, 'hdCmp01CanaryLog', '1. Canary Observation Log'),
    pm.pInline(
      'Linked back to ',
      pm.link(c.FINAL_TITLE, padLink(mainSlug, { kind: 'document' }, webUrl), 'lnkCmpBackMain01'),
      ' and ',
      pm.link(
        '4. API Rate Limits & SLO Targets',
        padLink(mainSlug, { kind: 'heading', headingId: c.HEADING_IDS.apiRateLimit }, webUrl),
        'lnkCmpBackSlo001'
      ),
      '. Zero 5xx errors observed during dry-run traffic replay.'
    )
  ])

  const version = buildVersionRow({
    version: 1,
    raw,
    label: 'companion-v1',
    prevJson: null,
    trigger: 'websocket',
    triggeredBy: maya.id,
    commitMessage: null,
    contributors: [maya.id],
    createdAt
  })

  return {
    documentId: companionDocumentId,
    slug: companionSlug,
    title: c.COMPANION_TITLE,
    description:
      'Companion local review pad for All docs notifications and cross-pad link hovercards.',
    keywords: 'local-review,canary,notes',
    ownerId: reviewer.id,
    email: reviewer.email,
    createdAt,
    updatedAt: new Date(nowMs - 2 * c.HOUR_MS),
    lastOpenedAt: new Date(nowMs - 25 * c.HOUR_MS),
    versions: [version],
    clientAuthors: [authorRow(companionDocumentId, c.CLIENT_IDS.maya, maya.id, createdAt)],
    projection: extractSnapshotProjection({
      documentId: companionDocumentId,
      json: version.json,
      snapshotBytes: version.bytes.byteLength
    })
  }
}

type DocActor = 'reviewer' | 'maya' | 'devon' | 'priya'

/** Builds main 8-version history + companion pad in 8 Yjs decodes with zero I/O. */
export const buildDocumentFixture = (input: BuildDocumentFixtureInput): BuiltDocumentFixture => {
  const nowMs = (input.now ?? new Date()).getTime()
  const at = (hours: number, secs = 0) => new Date(nowMs - hours * c.HOUR_MS - secs * c.SECOND_MS)
  const slug = normalizeSlug(input.slug)
  const companionSlug = normalizeSlug(input.companionSlug)
  const { documentId, companionDocumentId, webUrl, media, personas } = input
  const { reviewer, maya, devon, priya } = personas
  const lastLeftAt = at(26)
  const v8CreatedAt = new Date(nowMs - 90 * c.MINUTE_MS)
  const snaps = evolveMainSnapshots({ slug, companionSlug, webUrl, media })

  const rawPlan: ReadonlyArray<
    readonly [number, Uint8Array | null, VersionTrigger, DocActor, DocActor[], Date, string?]
  > = [
    [1, snaps.v1, 'websocket', 'reviewer', ['reviewer'], at(32)],
    [2, snaps.v2, 'websocket', 'maya', ['reviewer', 'maya'], at(30)],
    [3, null, 'checkpoint', 'reviewer', ['reviewer'], at(29), 'Design review sign-off'],
    [4, snaps.v4, 'revert-backup', 'reviewer', ['devon'], at(27, 10)],
    [5, snaps.v5, 'revert', 'reviewer', ['reviewer'], at(27), 'Restored v3 sign-off draft'],
    [6, snaps.v6, 'mcp', 'priya', ['priya'], at(10)],
    [7, snaps.v7, 'websocket', 'devon', ['maya', 'devon'], at(10, -75)],
    [8, snaps.v8, 'websocket', 'priya', ['devon', 'priya'], v8CreatedAt]
  ]

  let yjsDecodeCount = 0
  const builtVersions: BuiltVersionRow[] = []
  for (const [version, raw, trigger, by, contribs, createdAt, commitMessage = null] of rawPlan) {
    const prev = builtVersions[builtVersions.length - 1] ?? null
    const triggeredBy = personas[by].id
    const contributors = contribs.map((k) => personas[k].id)
    if (raw === null) {
      if (!prev) throw new Error(`Checkpoint v${version} requires a predecessor version`)
      builtVersions.push({
        version,
        bytes: Buffer.from(prev.bytes),
        json: prev.json,
        trigger,
        triggeredBy,
        commitMessage,
        contributors,
        createdAt,
        sectionPrints: prev.sectionPrints,
        changeSummary: { v: 1, title: titleOf(prev.json), ...noSectionChanges() }
      })
      continue
    }
    yjsDecodeCount += 1
    builtVersions.push(
      buildVersionRow({
        version,
        raw,
        label: `v${version}`,
        prevJson: prev?.json ?? null,
        trigger,
        triggeredBy,
        commitMessage,
        contributors,
        createdAt
      })
    )
  }

  const [v1, v2, v3, v4, v5, v6] = builtVersions
  const headVersion = builtVersions[builtVersions.length - 1]
  if (!v1 || !v2 || !v3 || !v4 || !v5 || !v6 || !headVersion) {
    throw new Error('Expected 8 built main document versions')
  }

  yjsDecodeCount += 1
  const companion = buildCompanionDocument(
    companionDocumentId,
    companionSlug,
    slug,
    webUrl,
    personas,
    nowMs
  )

  return {
    main: {
      documentId,
      slug,
      title: c.FINAL_TITLE,
      description:
        'Local review seed document covering H1–H6 headings, 8 versions, History Compare diffs, multi-user authorship, uploaded media, contextual chats, and notifications.',
      keywords: 'local-review,launch,playbook,v2.4.1',
      ownerId: reviewer.id,
      email: reviewer.email,
      createdAt: v1.createdAt,
      updatedAt: headVersion.createdAt,
      lastOpenedAt: lastLeftAt,
      versions: [v1, ...builtVersions.slice(1)],
      clientAuthors: [
        authorRow(documentId, c.CLIENT_IDS.reviewer, reviewer.id, v1.createdAt),
        authorRow(documentId, c.CLIENT_IDS.maya, maya.id, v2.createdAt),
        authorRow(documentId, c.CLIENT_IDS.anonymous, c.ANONYMOUS_USER_ID, v2.createdAt, true),
        authorRow(documentId, c.CLIENT_IDS.devon, devon.id, v4.createdAt),
        authorRow(documentId, c.CLIENT_IDS.priya, priya.id, v6.createdAt)
      ],
      favoriteCreatedAt: v3.createdAt,
      projection: extractSnapshotProjection({
        documentId,
        json: headVersion.json,
        snapshotBytes: headVersion.bytes.byteLength
      })
    },
    companion,
    result: {
      documentId,
      slug,
      companionDocumentId,
      companionSlug,
      companionTitle: c.COMPANION_TITLE,
      title: c.FINAL_TITLE,
      previousTitle: c.INITIAL_TITLE,
      versionCount: builtVersions.length,
      versions: builtVersions.map((v) => ({
        version: v.version,
        trigger: v.trigger,
        commitMessage: v.commitMessage,
        createdAt: v.createdAt.toISOString(),
        sectionCount: Object.keys(v.sectionPrints.s).length
      })),
      headingCount: Object.keys(c.HEADING_IDS).length - 2,
      lastLeftAt,
      v8CreatedAt,
      changedTocIdsSinceLastLeft:
        diffSectionPrints(v5.sectionPrints, headVersion.sectionPrints) ?? [],
      uploadedDocMediaCount: 7,
      anchors: {
        textQuoteHeadingId: c.HEADING_IDS.rolloutCheck,
        textQuoteSectionTitle: c.SECTION_TITLES.rolloutCheck,
        textQuoteContent: c.TEXT_COMMENT_QUOTE,
        mediaCommentHeadingId: c.HEADING_IDS.releaseNotes,
        mediaCommentSectionTitle: c.SECTION_TITLES.releaseNotes,
        mediaCommentSrc: media.historyPreview.url,
        mediaCommentCaption: c.MEDIA_COMMENT_CAPTION_V8
      }
    },
    yjsDecodeCount
  }
}
