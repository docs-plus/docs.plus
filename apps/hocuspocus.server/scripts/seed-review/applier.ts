/**
 * Top-level batched I/O applier and parallel teardown for `make seed-local`.
 * Reuses production persistence, purge, access-mirror, and notice seams.
 */

import { purgeDocumentFootprint } from '../../src/api/services/documentPurge.service'
import type { Prisma } from '../../src/generated/prisma/client'
import { contributorsKey } from '../../src/lib/contributors'
import { writeDocumentAccessMirror } from '../../src/lib/documentAccessMirror'
import { resolveSlugDocumentId } from '../../src/lib/documentId'
import { occupancyKey } from '../../src/lib/documentOccupancy'
import { normalizeSlug } from '../../src/lib/slug'
import { writeHeadMetadataProjection } from '../../src/lib/snapshotProjection'
import { roomOwnersKey } from '../../src/modules/document-content/infra/roomRegistry'
import { applyChatTimeline, bootstrapWorkspaceMembersAndNotices } from './chat-applier'
import {
  allocateChannelIds,
  buildChatFixture,
  buildDocumentFixture,
  buildWorkspaceSetup
} from './fixture-builder'
import { createDemoAssetCache, uploadAllChatMedia, uploadAllDocMedia } from './media-assets'
import { provisionPersonas } from './personas'
import { withQuietOfflineReviewer } from './quiet-reviewer'
import { mustOk } from './supabase-ops'
import type {
  BuiltSeedDocument,
  BuiltVersionRow,
  SeedApplierDeps,
  SeedCliOptions,
  SeedSummary,
  SeedTeardownResult,
  VerifiedLocalTargets
} from './types'

const NOOP_PUBLISH_ACCESS_EVENT = async (): Promise<void> => {}
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const purgeSingleSlug = async (deps: SeedApplierDeps, rawSlug: string): Promise<string | null> => {
  const slug = normalizeSlug(rawSlug)
  const existing = await deps.prisma.documentMetadata.findUnique({
    where: { slug },
    select: { documentId: true, slug: true }
  })
  if (!existing) return null

  await purgeDocumentFootprint(deps.prisma, deps.supabase, {
    documentId: existing.documentId,
    slug: existing.slug,
    scope: { livePermanent: true },
    publishAccessEvent: deps.redis ? undefined : NOOP_PUBLISH_ACCESS_EVENT
  })
  await mustOk(
    `Failed to clear email_queue for ${existing.documentId}`,
    deps.supabase.from('email_queue').delete().eq('workspace_id', existing.documentId)
  )
  return existing.documentId
}

/** Purges previously seeded main and companion pads across Postgres, Supabase, media, and Redis. */
export const teardownSeedTargets = async (
  deps: SeedApplierDeps,
  targets: VerifiedLocalTargets
): Promise<SeedTeardownResult> => {
  const [purgedDocumentId, purgedCompanionDocumentId] = await Promise.all([
    purgeSingleSlug(deps, targets.slug),
    purgeSingleSlug(deps, targets.companionSlug)
  ])
  const purgedIds = [purgedDocumentId, purgedCompanionDocumentId].filter((id): id is string =>
    Boolean(id)
  )

  if (purgedIds.length === 0) {
    return {
      hadPrevious: false,
      purgedDocumentId: null,
      purgedCompanionDocumentId: null,
      redisCleared: false
    }
  }

  await mustOk(
    'message_counter_batch_worker failed during teardown',
    deps.supabase.rpc('message_counter_batch_worker')
  )

  let redisCleared = false
  if (deps.redis) {
    const keys = purgedIds.flatMap((id) => [
      occupancyKey(id),
      contributorsKey(id),
      roomOwnersKey(id)
    ])
    await deps.redis.del(...keys)
    const numpat = await deps.redis.call('PUBSUB', 'NUMPAT').catch(() => 0)
    if (typeof numpat === 'number' && numpat > 0) await sleep(100)
    redisCleared = true
  }

  return { hadPrevious: true, purgedDocumentId, purgedCompanionDocumentId, redisCleared }
}

const toPrismaVersionRow = (
  documentId: string,
  v: BuiltVersionRow
): Prisma.DocumentsCreateManyInput => ({
  documentId,
  version: v.version,
  commitMessage: v.commitMessage,
  data: v.bytes,
  trigger: v.trigger,
  triggeredBy: v.triggeredBy,
  contributors: v.contributors,
  changeSummary: v.changeSummary as unknown as Prisma.InputJsonValue,
  sectionPrints: v.sectionPrints as unknown as Prisma.InputJsonValue,
  createdAt: v.createdAt,
  updatedAt: v.createdAt
})

const persistSeedDocument = async (
  prisma: SeedApplierDeps['prisma'],
  doc: BuiltSeedDocument
): Promise<void> => {
  const headVersion = doc.versions[doc.versions.length - 1]
  if (!headVersion) throw new Error(`Seed document ${doc.documentId} has no versions`)

  await prisma.documentMetadata.create({
    data: {
      slug: doc.slug,
      documentId: doc.documentId,
      title: doc.title,
      description: doc.description,
      keywords: doc.keywords,
      isPrivate: false,
      readOnly: false,
      ownerId: doc.ownerId,
      email: doc.email,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      lastOpenedAt: doc.lastOpenedAt
    }
  })

  const writes: Promise<unknown>[] = [
    prisma.documents.createMany({
      data: doc.versions.map((v) => toPrismaVersionRow(doc.documentId, v))
    }),
    prisma.documentClientAuthor.createMany({ data: doc.clientAuthors })
  ]
  if (doc.favoriteCreatedAt) {
    writes.push(
      prisma.documentFavorite.create({
        data: { documentId: doc.documentId, userId: doc.ownerId, createdAt: doc.favoriteCreatedAt }
      })
    )
  }
  await Promise.all(writes)

  await writeHeadMetadataProjection(prisma, {
    documentId: doc.documentId,
    version: headVersion.version,
    cardPayload: doc.projection.cardPayload,
    previewPayload: doc.projection.previewPayload
  })
}

/** Runs the full batched local review seed and returns a structured summary. */
export const applySeedFixture = async (
  deps: SeedApplierDeps,
  options: SeedCliOptions,
  targets: VerifiedLocalTargets,
  teardown: SeedTeardownResult,
  meta?: { startedAt?: number; onHumanCandidatesNote?: (note: string) => void }
): Promise<SeedSummary> => {
  const startedAt = meta?.startedAt ?? Date.now()
  const { prisma, supabase } = deps
  const now = new Date()
  const assetCache = createDemoAssetCache()

  const [mainResolved, companionResolved, personas] = await Promise.all([
    resolveSlugDocumentId(prisma, targets.slug),
    resolveSlugDocumentId(prisma, targets.companionSlug),
    provisionPersonas(supabase, {
      user: options.user,
      freshReviewer: options.freshReviewer,
      supabaseUrl: targets.supabaseUrl
    })
  ])

  const documentId = mainResolved.documentId
  const companionDocumentId = companionResolved.documentId
  const docMedia = await uploadAllDocMedia(documentId, targets.restApiUrl, assetCache)
  const docFixture = buildDocumentFixture({
    documentId,
    slug: mainResolved.slug,
    companionDocumentId,
    companionSlug: companionResolved.slug,
    webUrl: targets.webUrl,
    personas,
    media: docMedia,
    now
  })

  const channelIds = allocateChannelIds(documentId)
  const workspaceSetup = buildWorkspaceSetup({
    documentId,
    title: docFixture.main.title,
    previousTitle: docFixture.result.previousTitle,
    lastLeftAt: docFixture.result.lastLeftAt,
    personas,
    now,
    channelIds
  })

  const { chatResult, magicLinks } = await withQuietOfflineReviewer(
    supabase,
    personas.reviewer,
    async () => {
      const bootstrapAndUploadChatMedia = async () => {
        await mustOk(
          'Failed to create workspace',
          supabase.from('workspaces').insert(workspaceSetup.workspaceRow)
        )
        await Promise.all([
          writeDocumentAccessMirror(workspaceSetup.workspaceAccessMirror, supabase),
          mustOk(
            'Failed to create workspace/heading channels',
            supabase
              .from('channels')
              .insert([workspaceSetup.workspaceChannelRow, ...workspaceSetup.headingChannels])
          )
        ])
        const [, mediaUpload] = await Promise.all([
          bootstrapWorkspaceMembersAndNotices(supabase, documentId, workspaceSetup),
          uploadAllChatMedia(supabase, personas, channelIds, now.getTime(), assetCache)
        ])
        return mediaUpload
      }

      const [, { chatMedia, uploadedMediaPaths }] = await Promise.all([
        Promise.all([
          persistSeedDocument(prisma, docFixture.main),
          persistSeedDocument(prisma, docFixture.companion)
        ]),
        bootstrapAndUploadChatMedia()
      ])

      const chatFixture = buildChatFixture({
        doc: docFixture.result,
        personas,
        webUrl: targets.webUrl,
        now,
        channelIds,
        chatMedia,
        setup: workspaceSetup
      })

      return applyChatTimeline(
        supabase,
        docFixture.result,
        personas,
        chatFixture,
        uploadedMediaPaths,
        targets
      )
    }
  )

  if (personas.humanCandidatesNote) meta?.onHumanCandidatesNote?.(personas.humanCandidatesNote)

  const doc = docFixture.result
  return {
    action: 'seeded',
    slug: targets.slug,
    companionSlug: targets.companionSlug,
    url: `${targets.webUrl}/${targets.slug}`,
    companionUrl: `${targets.webUrl}/${targets.companionSlug}`,
    elapsedMs: Date.now() - startedAt,
    teardown,
    reviewer: {
      id: personas.reviewer.id,
      email: personas.reviewer.email,
      username: personas.reviewer.username,
      source: personas.reviewerSource
    },
    document: {
      documentId: doc.documentId,
      companionDocumentId: doc.companionDocumentId,
      title: doc.title,
      versionCount: doc.versionCount,
      headingCount: doc.headingCount,
      changedSectionsSinceLastLeft: doc.changedTocIdsSinceLastLeft.length,
      docMediaCount: doc.uploadedDocMediaCount
    },
    chat: {
      channelCount: chatResult.channelCount,
      messageCount: chatResult.messageCount,
      paginatedChannelMessageCount: chatResult.paginatedChannelMessageCount,
      unreadChannelsCount: chatResult.unreadChannelsCount,
      unreadMessagesTotal: chatResult.unreadMessagesTotal,
      pinnedCount: chatResult.pinnedCount,
      bookmarkCount: chatResult.bookmarkCount,
      notificationCount: chatResult.notificationCount,
      companionNotificationCount: chatResult.companionNotificationCount,
      notificationsByType: chatResult.notificationsByType,
      mediaUploadsCount: chatResult.uploadedMediaPaths.length
    },
    magicLinks
  }
}
