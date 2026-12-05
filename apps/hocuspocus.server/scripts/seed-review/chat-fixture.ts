/** Pure multi-channel chat Phase A/B op schedule, pins, bookmarks, and content-change RPCs. */

import { buildContentChangeRpcParams, padLink } from '../../src/lib/padLink'
import {
  SIMPLE_PHASE_A_CHANNELS,
  SIMPLE_PHASE_B_CHANNELS,
  SYNC_PHASE_A_SCRIPT,
  SYNC_PHASE_B_SCRIPT
} from './chat-scripts'
import { HEADING_IDS, HOUR_MS, MINUTE_MS } from './constants'
import type {
  BuildChatFixtureInput,
  BuiltChatFixture,
  ChannelOpsGroup,
  ChatAuthorKey
} from './types'
import {
  buildBulkMessages,
  buildCompanionChatFixture,
  buildMessageRow,
  buildWorkspaceSetup,
  channelOps,
  countInsertedMessages,
  everyoneSpan,
  linkHtml,
  mentionSpan,
  type MessageRowSpec,
  pHtml,
  reactionEntry
} from './workspace-fixture'

/** Builds multi-channel Phase A/B chat ops, anchors, pins, bookmarks, and companion workspace. */
export const buildChatFixture = (input: BuildChatFixtureInput): BuiltChatFixture => {
  const now = input.now ?? new Date()
  const nowMs = now.getTime()
  const ago = (hours: number, mins = 0): Date =>
    new Date(nowMs - hours * HOUR_MS - mins * MINUTE_MS)

  const { doc, personas, webUrl, channelIds, chatMedia } = input
  const { reviewer, maya, devon, priya, samir, clara } = personas
  const documentId = doc.documentId

  const setup =
    input.setup ??
    buildWorkspaceSetup({
      documentId,
      title: doc.title,
      previousTitle: doc.previousTitle,
      lastLeftAt: doc.lastLeftAt,
      personas,
      now,
      channelIds
    })

  const msg = (
    author: ChatAuthorKey,
    at: Date,
    content: string,
    extra: Partial<Omit<MessageRowSpec, 'userId' | 'createdAt' | 'content'>> = {}
  ): MessageRowSpec => ({ userId: personas[author].id, createdAt: at, content, ...extra })

  const row = (channelId: string, spec: MessageRowSpec) => buildMessageRow({ channelId, ...spec })
  const companionUrl = padLink(doc.companionSlug, { kind: 'document' }, webUrl)
  const headingUrl = (headingId: string) =>
    padLink(doc.slug, { kind: 'heading', headingId }, webUrl)
  const dbMigrationsLink = headingUrl(HEADING_IDS.dbMigrations)
  const yjsSnapshotsLink = headingUrl(HEADING_IDS.yjsSnapshots)

  const wsPinMsg1 = row(
    documentId,
    msg(
      'maya',
      ago(30, -5),
      'Pinned release hub: drop section-specific blockers in each heading chat and track go/no-go sign-offs right here.',
      {
        reactions: {
          '🚀': [reactionEntry(reviewer.id, ago(30, -10)), reactionEntry(priya.id, ago(30, -12))],
          '✅': [reactionEntry(devon.id, ago(30, -15))]
        }
      }
    )
  )
  const wsPinMsg2 = row(
    documentId,
    msg(
      'clara',
      ago(29, 30),
      `Launch checklist summary: check Rollout Checklist, read Q4 Canary Field Notes (${companionUrl}), and verify docs.plus status before Tuesday 14:00 UTC.`,
      {
        html: `<p><strong>Launch checklist summary</strong> — <em>pinned for cutover</em> (<s>old manual doc retired</s>):</p><ul><li>Check ${linkHtml(headingUrl(HEADING_IDS.rolloutCheck), '2.1 Rollout Checklist')}</li><li>Review companion pad ${linkHtml(companionUrl, doc.companionTitle)}</li><li>External ref: ${linkHtml('https://docs.plus', 'docs.plus')}</li></ul><blockquote><p>Run <code>make status-prod</code> before widening traffic.</p></blockquote>`
      }
    )
  )
  const wsReviewerMsg = row(
    documentId,
    msg(
      'reviewer',
      ago(28, 50),
      'Renamed the pad to Q4 Release Launch Playbook and tagged v3 as our Design review sign-off checkpoint.'
    )
  )
  const voiceNoteMsg = row(
    channelIds.execSummary,
    msg('maya', ago(29), '', { html: null, type: 'audio', medias: [chatMedia.voiceMedia] })
  )
  const archBookmarkMsg = row(
    channelIds.archOverview,
    msg(
      'reviewer',
      ago(29, 20),
      'Double-checking the Hocuspocus -> BullMQ -> Postgres persistence hop vs Supabase Realtime chat isolation. Any single-point-of-failure concerns?'
    )
  )
  const textCommentMsg = row(
    channelIds.rolloutCheck,
    msg(
      'devon',
      ago(28, 15),
      'Hard blocker confirmed: every SQL migration PR must show a zero-violation check-grants.sql run before we flip the deploy tag.',
      {
        type: 'comment',
        metadata: {
          comment: {
            v: 1,
            kind: 'text',
            heading_id: doc.anchors.textQuoteHeadingId,
            section_title: doc.anchors.textQuoteSectionTitle,
            content: doc.anchors.textQuoteContent
          }
        },
        reactions: { '🔒': [reactionEntry(samir.id, ago(28, 5))] }
      }
    )
  )
  const rolloutPinMsg = row(
    channelIds.rolloutCheck,
    msg(
      'maya',
      ago(27, 50),
      'Feature flag sign-off: Bottom Dock, Right Dock, and Full Chat Mode ship enabled by default with zero runtime flag overhead.'
    )
  )
  const syncPhaseABulkRows = buildBulkMessages(
    channelIds.syncPipeline,
    personas,
    nowMs,
    SYNC_PHASE_A_SCRIPT
  )
  const softDeleteParent = row(
    channelIds.syncPipeline,
    msg(
      'devon',
      ago(26, 14),
      'Temporary scratch note: testing an older snapshot flag before we switched to stripSnapshotMetadata.'
    )
  )
  const editedDbMsg = row(
    channelIds.dbMigrations,
    msg(
      'samir',
      ago(27, 20),
      'Running pgTAP policy tests against local Supabase — 82 tests passing so far.'
    )
  )
  const editedDbContent =
    'Verified pgTAP policy suite against local Supabase — all 5 files / 86 assertions green.'

  const phaseAByChannel: ChannelOpsGroup[] = [
    channelOps(
      'workspace',
      documentId,
      wsPinMsg1,
      wsPinMsg2,
      wsReviewerMsg,
      msg(
        'clara',
        ago(28, 40),
        'Looks sharp! All stakeholder sign-off links are wired up — checking off QA and rollout gates next.',
        { replyToMessageId: wsReviewerMsg.id }
      ),
      msg('priya', ago(28, 35), '🎉🚀')
    ),
    channelOps(
      'execSummary',
      channelIds.execSummary,
      msg(
        'clara',
        ago(29, 10),
        'Confirmed Tuesday 14:00 UTC launch window with support and leadership. Keeping the 45-minute canary bake.'
      ),
      voiceNoteMsg,
      msg('clara', ago(28, 55), '', {
        html: null,
        type: 'audio',
        medias: [chatMedia.nonVoiceAudioMedia]
      }),
      msg(
        'samir',
        ago(28, 50),
        'Heard the voice summary — on-call rotation is briefed and ready for canary watch.',
        {
          reactions: { '👍': [reactionEntry(maya.id, ago(28, 45))] }
        }
      )
    ),
    channelOps(
      'archOverview',
      channelIds.archOverview,
      archBookmarkMsg,
      msg(
        'priya',
        ago(29, 15),
        'Captured three desktop layout screenshots (TOC, live collab, and History Compare) so everyone can compare spacing side by side.',
        {
          medias: chatMedia.mosaicMedias,
          reactions: {
            '🎨': [reactionEntry(clara.id, ago(29, 10)), reactionEntry(maya.id, ago(29, 8))]
          }
        }
      ),
      msg(
        'devon',
        ago(29, 5),
        'Chat and editor stay decoupled: a Supabase outage never blocks Yjs persistence, and a Hocuspocus restart never drops chat delivery.',
        { replyToMessageId: archBookmarkMsg.id }
      )
    ),
    channelOps('rolloutCheck', channelIds.rolloutCheck, textCommentMsg, rolloutPinMsg),
    channelOps(
      'syncPipeline',
      channelIds.syncPipeline,
      { kind: 'bulk-insert', rows: syncPhaseABulkRows },
      softDeleteParent,
      msg(
        'maya',
        ago(26, 10),
        'Good call dropping that old flag — stripSnapshotMetadata already handles position-migration maps cleanly.',
        { replyToMessageId: softDeleteParent.id }
      ),
      { kind: 'soft-delete', messageId: softDeleteParent.id, deletedAt: ago(26, 8).toISOString() }
    ),
    ...SIMPLE_PHASE_A_CHANNELS.map(([key, author, h, m, text]) =>
      channelOps(key, channelIds[key], msg(author, ago(h, m), text))
    ),
    channelOps('dbMigrations', channelIds.dbMigrations, editedDbMsg, {
      kind: 'edit',
      messageId: editedDbMsg.id,
      content: editedDbContent,
      html: pHtml(editedDbContent)
    }),
    channelOps(
      'rollbRunbook',
      channelIds.rollbRunbook,
      msg(
        'samir',
        ago(26, 50),
        `Attached the printable cutover checklist and linked the migration commands in ${dbMigrationsLink}.`,
        {
          html: `<p>Attached the printable cutover checklist and linked the migration commands in ${linkHtml(dbMigrationsLink, '3. Database & Migrations')}.</p>`,
          medias: [chatMedia.mdMedia]
        }
      )
    ),
    channelOps(
      'qaMatrixPlan',
      channelIds.qaMatrixPlan,
      msg(
        'clara',
        ago(26, 30),
        'Desktop Safari, Chromium 1280/1440 px, and iOS drawer checks are logged. Click the blurred preview below to inspect the dark-mode visual check (spoiler overlay test).',
        { medias: [chatMedia.spoilerImageMedia] }
      )
    ),
    channelOps(
      'releaseNotes',
      channelIds.releaseNotes,
      msg(
        'priya',
        ago(26, 20),
        'Recorded a quick local desktop layout walkthrough clip so QA can verify inline video playback and gallery expansion.',
        { medias: [chatMedia.videoMedia] }
      )
    )
  ]

  const reactionAt = ago(3)
  const syncPhaseBBulkRows = buildBulkMessages(
    channelIds.syncPipeline,
    personas,
    nowMs,
    SYNC_PHASE_B_SCRIPT
  )

  const phaseBByChannel: ChannelOpsGroup[] = [
    channelOps(
      'workspace',
      documentId,
      msg(
        'maya',
        ago(5, 15),
        `@${reviewer.username} v6–v8 landed while you were away (Connected app edit, Mermaid + SLO diff, and History visual). Mind giving the diff a quick pass?`,
        {
          html: `<p>${mentionSpan(reviewer)} v6–v8 landed while you were away (Connected app edit, Mermaid + SLO diff, and History visual). Mind giving the diff a quick pass?</p>`
        }
      ),
      msg(
        'samir',
        ago(2, 10),
        '@everyone Canary deployment window opens in 90 minutes — please keep rollback contacts handy.',
        {
          html: `<p>${everyoneSpan()} Canary deployment window opens in 90 minutes — please keep rollback contacts handy.</p>`
        }
      ),
      {
        kind: 'reaction-update',
        messageId: wsReviewerMsg.id,
        reactions: { '🚀': [reactionEntry(maya.id, reactionAt)] }
      }
    ),
    channelOps(
      'archOverview',
      channelIds.archOverview,
      msg(
        'priya',
        ago(4, 30),
        'Confirmed — I verified that Supabase Realtime reconnects independently while Hocuspocus stays synced.',
        { replyToMessageId: archBookmarkMsg.id }
      ),
      msg(
        'maya',
        ago(3, 45),
        `Updated the Mermaid diagram in v7 to show notify_document_content_change and linked ${yjsSnapshotsLink}.`,
        {
          html: `<p>Updated the Mermaid diagram in v7 to show <code>notify_document_content_change</code> and linked ${linkHtml(yjsSnapshotsLink, '2.2.1 Yjs Snapshot Compaction')}.</p>`
        }
      )
    ),
    channelOps('syncPipeline', channelIds.syncPipeline, {
      kind: 'bulk-insert',
      rows: syncPhaseBBulkRows
    }),
    ...SIMPLE_PHASE_B_CHANNELS.map(([key, author, h, m, text]) =>
      channelOps(key, channelIds[key], msg(author, ago(h, m), text))
    ),
    channelOps(
      'apiRateLimit',
      channelIds.apiRateLimit,
      msg(
        'devon',
        ago(3, 10),
        `@${reviewer.username} tightened the WS snapshot p99 budget in the SLO table from 280 ms down to 210 ms in v7 and dropped the deprecated polling row — let me know if that looks realistic.`,
        {
          html: `<p>${mentionSpan(reviewer)} tightened the WS snapshot p99 budget in the SLO table from 280 ms down to 210 ms in v7 and dropped the deprecated polling row — let me know if that looks realistic.</p>`
        }
      )
    ),
    channelOps(
      'releaseNotes',
      channelIds.releaseNotes,
      msg(
        'priya',
        ago(0, 75),
        'Replaced the deprecated wireframe in v8 with the final History Compare screenshot — click the quoted preview above to jump straight to the image in the pad.',
        {
          type: 'comment',
          metadata: {
            comment: {
              v: 1,
              kind: 'media',
              heading_id: doc.anchors.mediaCommentHeadingId,
              section_title: doc.anchors.mediaCommentSectionTitle,
              node_type: 'image',
              src: doc.anchors.mediaCommentSrc,
              caption: doc.anchors.mediaCommentCaption,
              preview: { kind: 'img', src: doc.anchors.mediaCommentSrc }
            }
          },
          reactions: { '✨': [reactionEntry(clara.id, ago(0, 70))] }
        }
      )
    )
  ]

  const pin = (channelId: string, messageId: string, pinnedBy: string, at: Date) => ({
    channel_id: channelId,
    message_id: messageId,
    pinned_by: pinnedBy,
    pinned_at: at.toISOString(),
    content: ''
  })
  const bookmark = (
    messageId: string,
    createdAt: Date,
    markedAt: Date | null,
    archivedAt: Date | null
  ) => ({
    user_id: reviewer.id,
    message_id: messageId,
    created_at: createdAt.toISOString(),
    marked_at: markedAt?.toISOString() ?? null,
    archived_at: archivedAt?.toISOString() ?? null
  })

  const pins = [
    pin(documentId, wsPinMsg1.id, maya.id, ago(30, -6)),
    pin(documentId, wsPinMsg2.id, clara.id, ago(29, 25)),
    pin(channelIds.rolloutCheck, rolloutPinMsg.id, maya.id, ago(27, 48))
  ]
  const bookmarks = [
    bookmark(voiceNoteMsg.id, ago(28, 50), null, null),
    bookmark(textCommentMsg.id, ago(28, 10), ago(27), null),
    bookmark(archBookmarkMsg.id, ago(29, 10), ago(28), ago(26, 30))
  ]

  return {
    ...setup,
    phaseAByChannel,
    phaseBByChannel,
    pins,
    bookmarks,
    mainContentChangeRpc: buildContentChangeRpcParams({
      documentId,
      slug: doc.slug,
      appUrl: webUrl,
      audience: { kind: 'all' },
      contributors: [maya.id, devon.id, priya.id],
      actorId: priya.id,
      occupantUserIds: []
    }),
    reactionAt,
    companion: buildCompanionChatFixture(doc, personas, webUrl, nowMs),
    expectedCounts: {
      channelCount: setup.allChannelIds.length,
      messageCount: countInsertedMessages(phaseAByChannel) + countInsertedMessages(phaseBByChannel),
      paginatedChannelMessageCount: syncPhaseABulkRows.length + 2 + syncPhaseBBulkRows.length,
      pinnedCount: pins.length,
      bookmarkCount: bookmarks.length
    }
  }
}
