/** Pure initial document content, Mermaid diagrams, and SLO table for the review seed pad. */

import { padLink } from '../../src/lib/padLink'
import {
  COMPANION_TITLE,
  HEADING_IDS,
  INITIAL_TITLE,
  SECTION_TITLES,
  TEXT_COMMENT_QUOTE
} from './constants'
import * as pm from './pm-nodes'
import type { DocMediaSet, PMMark, PMNode, UploadedDocMedia } from './types'

export const MERMAID_V1 = `flowchart LR
  Browser["Webapp Editor"] -->|"Yjs WS"| HP["Hocuspocus WS"]
  HP -->|"BullMQ store"| Worker["Persistence Worker"]
  Worker -->|"Documents + sectionPrints"| PG["PostgreSQL"]
  Browser -->|"RLS + Realtime"| SB["Supabase Chat"]`

export const MERMAID_V7 = `flowchart LR
  Browser["Webapp Editor"] -->|"Yjs WS"| HP["Hocuspocus WS"]
  HP -->|"BullMQ store"| Worker["Persistence Worker"]
  Worker -->|"Documents + sectionPrints"| PG["PostgreSQL"]
  Worker -->|"notify_document_content_change"| SB["Supabase Chat & Bell"]
  Browser -->|"RLS + Realtime + Signed Media"| SB`

const sloRow = (c1: string | PMNode[], c2: string, c3: string | PMNode[], c4: string | PMNode[]) =>
  pm.tableRowSpec([{ content: c1 }, { content: c2 }, { content: c3 }, { content: c4 }])

export const buildSloTable = (opts: {
  p99SaveMs: string
  chatRateLimit: string
  includeDeprecatedPollingRow: boolean
}): PMNode => ({
  type: 'table',
  attrs: { 'toc-id': 'tbl08SloBudgets1' },
  content: [
    pm.tableRowSpec([
      {
        content: [pm.bold('Q4 Release Latency & Rate-Limit Budgets (Canary Gate)')],
        colspan: 4,
        isHeader: true
      }
    ]),
    pm.tableRowSpec(
      ['Endpoint / Flow', 'p50 Target', 'p99 Budget', 'Rate Limit'].map((content) => ({
        content,
        isHeader: true
      }))
    ),
    sloRow(
      [pm.inlineCode('WS Snapshot Persist')],
      '42 ms',
      [pm.bold(opts.p99SaveMs)],
      '10 s debounce / 60 s max'
    ),
    sloRow([pm.inlineCode('GET /api/documents/:slug')], '18 ms', '110 ms', '120 req/min per IP'),
    sloRow([pm.bold('Chat Message Send'), pm.text(' (RLS)')], '24 ms', '145 ms', [
      pm.hi(opts.chatRateLimit)
    ]),
    sloRow([pm.inlineCode('history.section')], '15 ms', '95 ms', '60 req/min per user'),
    ...(opts.includeDeprecatedPollingRow
      ? [
          sloRow(
            [pm.inlineCode('Legacy Polling Endpoint')],
            '95 ms',
            '480 ms',
            'Deprecated — removed before launch'
          )
        ]
      : [])
  ]
})

export const buildV1DocumentJson = (opts: {
  slug: string
  companionSlug: string
  webUrl: string
  media: DocMediaSet
}): PMNode => {
  const { slug, companionSlug, webUrl, media } = opts
  const { p, pInline: pi, inlineCode: code, link: lnk } = pm
  const padBase = padLink(slug, { kind: 'document' }, webUrl)
  const companionUrl = padLink(companionSlug, { kind: 'document' }, webUrl)
  const hLink = (label: string, headingId: string, tocId: string, extra?: PMMark[]) =>
    lnk(label, padLink(slug, { kind: 'heading', headingId }, webUrl), tocId, extra)
  const h = (level: 1 | 2 | 3 | 4 | 5 | 6, key: keyof typeof HEADING_IDS) =>
    pm.heading(level, HEADING_IDS[key], SECTION_TITLES[key])
  const sec = (level: 1 | 2 | 3 | 4 | 5 | 6, key: keyof typeof HEADING_IDS, body: string) => [
    h(level, key),
    p(body)
  ]
  const img = (keyId: string, asset: UploadedDocMedia, width: number, alt: string, caption = alt) =>
    pm.imageParagraph({
      keyId,
      src: asset.url,
      alt,
      caption,
      width,
      height: pm.scaledHeight(asset, width)
    })

  return {
    type: 'doc',
    content: [
      pm.heading(1, HEADING_IDS.title, INITIAL_TITLE),
      p(
        'Cross-functional launch guide for v2.4.1 covering collaborative editing, desktop chatroom layouts, migrations, and rollback checks.',
        { paragraphStyle: 'subtitle' }
      ),
      pi(
        'This playbook is the ',
        pm.bold('single source of truth'),
        ' for our Q4 release cutover. Review ',
        pm.text('every marked gate', [{ type: 'italic' }, { type: 'underline' }]),
        ' — ',
        pm.text('legacy manual checklists are retired', [{ type: 'strike' }]),
        ' — and verify ',
        pm.hi('zero-downtime parity'),
        ' plus ',
        pm.hi('key rollback paths', null),
        '. Jump straight to ',
        hLink('Rollout Checklist', HEADING_IDS.rolloutCheck, 'lnk00RolloutRef1', [
          { type: 'bold' },
          { type: 'inlineCode' }
        ]),
        ' or ',
        hLink('Rollback Runbook', HEADING_IDS.rollbRunbook, 'lnk00RollbRef001'),
        '. Target headroom is 2',
        pm.text('4', [{ type: 'superscript' }]),
        '× burst capacity at p',
        pm.text('99', [{ type: 'subscript' }]),
        ' latency.'
      ),
      pi(
        'Quick links: filter ',
        lnk('rollback sections', `${padBase}/rollback`, 'lnk00FilterSing1'),
        ' · combined ',
        lnk(
          'migration + rollback filter',
          `${padBase}/migration/rollback?mode=and`,
          'lnk00FilterAnd01'
        ),
        ' · open ',
        lnk(
          'Rollout chat',
          padLink(slug, { kind: 'chat', linkId: HEADING_IDS.rolloutCheck }, webUrl),
          'lnk00ChatJump001'
        ),
        ' · inspect ',
        lnk('v3 sign-off snapshot', `${padBase}?version=3#history?version=3`, 'lnk00HistJump001'),
        ' · companion pad ',
        lnk(COMPANION_TITLE, companionUrl, 'lnk00CompanRef01'),
        ' · ',
        lnk('create new pad', `${webUrl}/new`, 'lnk00NewPadRef01'),
        ' · ',
        lnk('oncall@example.com', 'mailto:oncall@example.com', 'lnk00MailtoRef01'),
        ' · external ',
        lnk('docs.plus', 'https://docs.plus', 'lnk00DocsPlus001'),
        ' and ',
        lnk('GitHub', 'https://github.com/docs-plus/docs.plus', 'lnk00GitHubRepo1'),
        '.'
      ),

      h(2, 'execSummary'),
      p(
        'Release v2.4.1 ships unified desktop chatroom layouts (Right Dock, Full Chat Mode, and Bottom Dock), hardened Supabase message-counter execution, and faster section-level change attribution.'
      ),
      p(
        'Canary rollout begins only after every critical health probe turns green and the release captain signs off the migration sequence.'
      ),
      {
        type: 'blockquote',
        content: [
          pi(
            pm.bold('Launch rule: '),
            'No production migration ships before ',
            code('check-grants.sql'),
            ' passes cleanly and pgTAP verifies all five policy suites.'
          ),
          p(
            '\tIndented blockquote addendum: preserve zero-downtime backwards compatibility during rolling deploys.'
          )
        ]
      },
      p(
        '\tPrimary launch window: Tuesday 14:00 UTC with a 45-minute canary bake before full traffic.'
      ),
      p(
        '\t\tEscalation note: Maya Chen holds release captain authority; Samir Haddad owns rollback execution.'
      ),
      { type: 'horizontalRule' },

      h(2, 'archOverview'),
      p(
        'docs.plus separates collaborative document persistence (Hocuspocus + PostgreSQL via Prisma) from real-time chat, presence, and notifications (Supabase Postgres + Realtime + private Storage).'
      ),
      pm.imageParagraph({
        keyId: 'img-arch-float-right',
        src: media.floatPhoto.url,
        alt: 'Right-floated field review photo beside architecture prose',
        caption: 'Floated right layout check (280 px)',
        width: 280,
        height: pm.scaledHeight(media.floatPhoto, 280),
        float: 'right',
        margin: '0.25in'
      }),
      p(
        'Keeping Yjs collaboration and Supabase chat decoupled guarantees that an editor reconnect storm never delays message delivery, while chat media uploads stay isolated inside signed private storage paths.'
      ),
      p(
        'This second paragraph wraps cleanly beside the right-floated image above, exercising HyperMultimedia float placement, figure caption layout, and responsive narrow-viewport stacking.'
      ),
      pm.codeBlock('mermaid', MERMAID_V1),
      img(
        'img-arch-diagram-1',
        media.archDiagram,
        680,
        'Interactive Mermaid diagram rendering inside a docs.plus pad',
        'Figure 1 — Live Mermaid architecture diagram rendered inline inside the pad'
      ),
      pm.youtubeBlock({
        keyId: 'yt-launch-walkthrough-1',
        src: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
        caption: 'Release walkthrough video embed (hypermultimedia YouTube node)',
        width: 640,
        height: 360
      }),

      h(3, 'rolloutCheck'),
      p(TEXT_COMMENT_QUOTE),
      pm.taskList([
        {
          checked: true,
          content: [
            p(
              'Verify desktop chatroom Bottom Dock, Right Dock, and Full Chat Mode at 1280 px and 1440 px'
            ),
            pm.taskList([
              {
                checked: true,
                content: 'Confirm sash drag resize persists per layout mode in localStorage'
              },
              {
                checked: false,
                content: 'Confirm keyboard shortcuts and Escape close order with floating popovers'
              }
            ])
          ]
        },
        {
          checked: true,
          content: [
            pi('Run ', code('bun run check'), ' across webapp, hocuspocus, admin, and extensions')
          ]
        },
        {
          checked: false,
          content: 'Sign off final production migration order with Devon and Samir'
        }
      ]),
      pm.bulletList([
        [
          p('Pre-flight verification tracks (nested mixed list):'),
          pm.orderedList([
            'Dry-run Prisma migrations against staging clone',
            'Push Supabase SQL migrations and run check-grants.sql read-only',
            'Smoke-test History Compare and TOC unread dots on a canary pad'
          ])
        ],
        'Legacy warm-up script check (obsolete — scheduled for removal in v7).',
        'Post-deploy checks stay open for 30 minutes before announcing the release.'
      ]),

      h(3, 'syncPipeline'),
      pi(
        'Each open browser tab synchronizes ProseMirror mutations over Yjs binary frames to Hocuspocus WS replicas. Replicas coalesce edits with a ',
        code('10 s'),
        ' idle debounce and a ',
        code('60 s'),
        ' hard ceiling before enqueueing a BullMQ persistence job.'
      ),
      pi(
        'The worker decodes the stripped snapshot once, computes canonical ',
        code('sectionPrints'),
        ' for TOC change indicators, derives ',
        code('changeSummary'),
        ' against the predecessor row, and updates both ',
        code('cardData'),
        ' and owner grid ',
        code('preview'),
        ' without bumping ',
        code('updatedAt'),
        '.'
      ),
      p(
        '\tProtocol invariant: transient Y.Map keys (commitMessage, isDraft) and accumulated position-migration maps are stripped before persistence so stored snapshots remain compact and deterministic.'
      ),
      pm.codeBlock(
        'ts',
        `export async function persistDocumentSnapshot(docId: string, rawState: Uint8Array) {
  const cleanBytes = stripSnapshotMetadata(rawState)
  const decoded = TiptapTransformer.fromYdoc(toYdoc(cleanBytes), 'default')
  const { prints } = computeDocumentSectionPrintsOutcome(decoded, cleanBytes.byteLength)
  return { cleanBytes, prints }
}`
      ),
      pm.codeBlock(
        'json',
        `{\n  "release": "v2.4.1",\n  "debounceMs": 10000,\n  "maxDebounceMs": 60000,\n  "sectionPrintsCapBytes": 65536\n}`
      ),
      p(
        'When a document is permanently purged, purgeDocumentFootprint deletes Supabase chat media, analytics, and workspace rows first, cleans local or bucket media second, broadcasts a Redis room-seal event third, and writes a DocumentPurgeTombstone in the same transaction as the metadata deletion so offline tabs can never resurrect erased content.'
      ),

      h(4, 'yjsSnapshots'),
      pi(
        'Yjs ',
        code('clientID'),
        ' values span the unsigned 32-bit integer range and persist as ',
        code('BigInt'),
        ' rows in ',
        code('DocumentClientAuthor'),
        '. Version diff attribution joins stored clientIDs to Supabase profiles while rendering unsigned guests with an anonymous badge.'
      ),
      ...sec(
        5,
        'yjsGcDetails',
        'Deleted ProseMirror ranges remain traceable across version snapshots while position-migration maps clear in place without rebuilding the document state vector.'
      ),
      ...sec(
        6,
        'yjsClockNote',
        'Each collaborator keeps a monotonic logical clock per clientID so multi-peer updates merge deterministically across reconnects.'
      ),

      h(4, 'mediaStorage'),
      pi(
        'Chat attachments live in the private Supabase ',
        code('media'),
        ' bucket under ',
        code('{userId}/{channelId}/{uuid}.{ext}'),
        '. The ',
        code('validate_message_medias'),
        ' trigger confirms storage object existence, MIME/extension allowlists, and per-message attachment limits before any row lands.'
      ),

      h(2, 'dbMigrations'),
      pi(
        'Apply Supabase SQL migrations before starting the new Hocuspocus workers. The batch worker hardening migration converts ',
        code('message_counter_batch_worker()'),
        ' to ',
        code('SECURITY DEFINER'),
        ' with ',
        code('service_role'),
        '-only execution.'
      ),
      pm.codeBlock(
        'bash',
        `# 1. Verify scripts/migrations/seed parity\nbun run --filter @docs.plus/supabase_back check\n# 2. Run local pgTAP policy suite (5 files, 86 assertions)\nbun run --filter @docs.plus/supabase_back test\n# 3. Verify zero unexpected definer grants\npsql "$SUPABASE_DB_URL" < packages/supabase/scripts/check-grants.sql`
      ),

      ...sec(
        2,
        'apiRateLimit',
        'Latency and rate-limit budgets are monitored in Prometheus and checked against canary traffic prior to full rollout. Legacy HTTP polling fallback stays active only until v7 removes the deprecated row.'
      ),
      buildSloTable({
        p99SaveMs: '280 ms',
        chatRateLimit: '20 msg/min per user',
        includeDeprecatedPollingRow: true
      }),

      h(2, 'secChecklist'),
      h(3, 'authTokens'),
      pi(
        'Every browser-facing chat query and notification trigger evaluates ',
        code('internal.can_open_document(workspace_id, user_id)'),
        ' against the ',
        code('public.document_access'),
        ' mirror so Private and trashed pads remain inaccessible.'
      ),
      ...sec(
        3,
        'legacyProxy',
        'Temporary v2.3 proxy header shim kept only during migration validation. Scheduled for removal once service-role grants land.'
      ),
      ...sec(
        1,
        'opsPartRoot',
        'This second top-level H1 starts a new HeadingScale section for launch execution, rollback runbooks, QA verification, and release media.'
      ),

      h(2, 'rollbRunbook'),
      pm.orderedList([
        'Freeze further deploys and pin Traefik routing to the prior backend digest.',
        'Drain in-flight BullMQ store jobs and confirm zero DLQ spikes.',
        'Notify on-call in Workspace Chat and post an incident timestamp in this runbook.'
      ]),
      p('\t\tDouble-indented reminder: never drop a migration column during an active rollback.'),
      pm.codeBlock(
        'bash',
        '# Inspect live production health and Traefik status\nmake status-prod\nmake logs-traefik'
      ),

      ...sec(
        2,
        'observability',
        'Dashboards track WebSocket room count, BullMQ queue depth, Supabase pgmq lag, and client-side Core Web Vitals (LCP and INP). Alert routing for non-critical threshold tweaks stays muted for reviewers unless escalated.'
      ),
      ...sec(
        2,
        'quietControl',
        'This appendix is intentionally left unchanged across all versions and carries no chat thread. Use it as a clean control section when checking TOC change dots and empty heading chat creation.'
      ),
      ...sec(
        2,
        'emptyDiscuss',
        'Capture post-launch observations here once the 48-hour bake completes. Opening chat on this heading tests first-time channel bootstrap from the webapp.'
      ),
      ...sec(
        2,
        'qaMatrixPlan',
        'Core QA covers Chromium desktop (1280 px, 1440 px, 1920 px), Safari macOS, and iOS Safari mobile drawer flows in both light and dark themes.'
      ),

      h(2, 'releaseNotes'),
      p(
        'Launch visuals and recordings below are uploaded directly to local document media storage so Documents grid thumbnails, inline players, and DOCX/ODT exports work offline.'
      ),
      img(
        'img-release-card-1',
        media.shareCard,
        640,
        'Draft social preview card layout for Q4 launch'
      ),
      p(
        'Keep the social card above separated from additional release assets so History Compare diffs attribute caption updates cleanly.'
      ),
      img(
        'img-release-deprecated-1',
        media.deprecatedDraft,
        560,
        'Deprecated v2.3 TOC draft wireframe (removed in v8)'
      ),
      pm.videoBlock({
        keyId: 'vid-release-demo-1',
        src: media.demoVideo.url,
        caption: 'Figure 2 — Local HTML5 video clip (demo-video.mp4)',
        width: 640,
        height: 352
      }),
      pm.audioBlock({
        keyId: 'aud-release-brief-1',
        src: media.demoAudio.url,
        caption: 'Figure 3 — Local HTML5 release audio note (demo-audio.mp3)'
      })
    ]
  }
}
