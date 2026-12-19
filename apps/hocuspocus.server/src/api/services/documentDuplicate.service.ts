import ShortUniqueId from 'short-unique-id'

import type { PrismaClient } from '../../generated/prisma/client'
import {
  canDuplicateDocument,
  type DocumentGrantRecord,
  resolveCallerDocumentAccess,
  resolveDocumentAccess,
  resolveGeneralAccess
} from '../../lib/documentAccess'
import { mirrorOwnedDocumentAccessBestEffort } from '../../lib/documentAccessMirror'
import {
  AppError,
  handlePrismaError,
  InternalServerError,
  PayloadTooLargeError,
  ValidationError
} from '../../lib/errors'
import { LARGE_DECODE_WAIT_MS, largeDecodeGate } from '../../lib/largeDecodeGate'
import type { ReadLiveSnapshot } from '../../lib/liveSnapshotClient'
import { documentsServiceLogger } from '../../lib/logger'
import { rehostMediaUrls } from '../../lib/rehostMediaUrls'
import { claimUniqueSlugInTx, normalizeCreateSlug, withUniqueSlug } from '../../lib/slug'
import { MAX_DUPLICATE_MEDIA_OBJECTS } from '../../schemas/hypermultimedia.schema'
import { copyDocumentMedia, deleteDocumentMedia } from './media.service'

export type DuplicateDocumentResult =
  | { status: 'not-found' }
  | { status: 'forbidden' }
  | { status: 'unavailable' }
  | { status: 'busy' }
  | { status: 'ok'; document: { documentId: string; slug: string; title: string } }

// Duplicate of the source's latest Yjs bytes into a fresh copy owned by the requester —
// no history rebuild, and the source row is never mutated or claimed (CONTEXT.md:81).
// Any non-anonymous signed-in user may duplicate a readable public, public Read-only,
// or Open document; Private, trashed, and missing sources collapse to `not-found` so
// Private existence never leaks.
// Media is RE-HOSTED, not shared. The snapshot is scanned first, then exactly the
// objects it names are cloned under the copy's own prefix and its URLs repointed
// there. FORWARD-ONLY — copies made before this still share their source's objects.
export const duplicateDocument = async (
  prisma: PrismaClient,
  sourceDocumentId: string,
  requesterId: string,
  email?: string | null,
  largeDecodeWaitMs: number = LARGE_DECODE_WAIT_MS,
  readLiveSnapshot?: ReadLiveSnapshot
): Promise<DuplicateDocumentResult> => {
  if (!sourceDocumentId || sourceDocumentId.trim().length === 0) {
    throw new ValidationError('Document ID is required and cannot be empty')
  }

  const source = await prisma.documentMetadata.findUnique({
    where: { documentId: sourceDocumentId },
    select: {
      ownerId: true,
      slug: true,
      title: true,
      description: true,
      keywords: true,
      deletedAt: true,
      generalAccess: true,
      disableViewerExport: true,
      allowVisitorCopy: true,
      isPrivate: true,
      readOnly: true
    }
  })

  if (!source || source.deletedAt) return { status: 'not-found' }

  const caller = { userId: requesterId }
  const sourceResolution = await resolveCallerDocumentAccess(
    prisma,
    sourceDocumentId,
    source,
    caller,
    { want: 'full-resolution' }
  )
  if (sourceResolution.status === 'unavailable') return { status: 'unavailable' }
  // Collapse missing, trashed, and unreadable Invite only docs to `not-found`.
  if (sourceResolution.status !== 'allow') return { status: 'not-found' }

  if (
    !canDuplicateDocument({
      effectiveRole: sourceResolution.effectiveRole,
      generalAccess: sourceResolution.generalAccess,
      allowVisitorCopy: source.allowVisitorCopy,
      disableViewerExport: source.disableViewerExport
    })
  ) {
    return { status: 'forbidden' }
  }

  const uid = new ShortUniqueId()
  const documentId = uid.stamp(19)

  try {
    // Prefer live room Yjs bytes over Postgres so newly typed edits inside the store
    // debounce window (especially on Open documents) copy intact. Fails open to DB.
    let bytes: Uint8Array | null = null
    if (readLiveSnapshot) {
      const liveBytes = await readLiveSnapshot(sourceDocumentId).catch(() => null)
      if (liveBytes && liveBytes.byteLength > 0) {
        bytes = liveBytes
      }
    }
    if (!bytes) {
      // Strictly version desc — served top-1 by the (documentId, version) unique
      // index. Leading on createdAt walked Documents_createdAt_idx backwards past
      // every row the whole corpus wrote since this document's last save.
      const latest = await prisma.documents.findFirst({
        where: { documentId: sourceDocumentId },
        orderBy: { version: 'desc' },
        select: { data: true }
      })
      bytes = latest?.data ?? null
    }

    // Scan before copy: the snapshot names which objects are live and under whose prefix —
    // a copy of a copy still names the original. `data` is null when it names none, so the
    // no-media path writes the source bytes untouched. Objects before rows: a throw here
    // leaves only orphans, which the catch removes.
    // Gate snapshots at or above LARGE_DECODE_BYTES behind the process-wide decode slot
    // (zero cost below 4 MiB) so concurrent large duplicates cannot OOM rest-api (#754).
    let rehosted: ReturnType<typeof rehostMediaUrls> | null = null
    if (bytes) {
      const snapshotBytes = bytes
      const gated = await largeDecodeGate.runSync(
        { bytes: snapshotBytes.byteLength, route: 'duplicate', waitMs: largeDecodeWaitMs },
        () => rehostMediaUrls(snapshotBytes, documentId)
      )
      if (!gated.ok) return { status: 'busy' }
      rehosted = gated.value
    }
    if (rehosted?.data) {
      // A URL may name a trashed document's prefix, or a Private one the requester
      // cannot read. Copying it would serve that media again under the copy's public
      // prefix. So the copy shows a missing image there, as for a purged one.
      const prefixes = [...new Set(rehosted.references.map((ref) => ref.documentId))]
      const prefixRows = await prisma.documentMetadata.findMany({
        where: { documentId: { in: prefixes } },
        select: {
          documentId: true,
          deletedAt: true,
          generalAccess: true,
          isPrivate: true,
          readOnly: true,
          ownerId: true
        }
      })
      const invitePrefixIds = prefixRows
        .filter(
          (row) =>
            row.deletedAt === null &&
            resolveGeneralAccess(row) === 'invite' &&
            row.ownerId !== requesterId
        )
        .map((row) => row.documentId)
      const grantByPrefixId = new Map<string, DocumentGrantRecord>()
      if (invitePrefixIds.length > 0) {
        const prefixGrants = await prisma.documentGrant.findMany({
          where: { userId: requesterId, documentId: { in: invitePrefixIds } },
          select: { documentId: true, role: true, revokedAt: true, expiresAt: true }
        })
        for (const grant of prefixGrants) {
          grantByPrefixId.set(grant.documentId, grant)
        }
      }
      const refusedIds = new Set(
        prefixRows
          .filter(
            (row) =>
              resolveDocumentAccess(row, caller, grantByPrefixId.get(row.documentId) ?? null)
                .status !== 'allow'
          )
          .map((row) => row.documentId)
      )
      const live = rehosted.references.filter((ref) => !refusedIds.has(ref.documentId))

      // Refused before a single object is written, so nothing needs rolling back.
      if (live.length > MAX_DUPLICATE_MEDIA_OBJECTS) {
        throw new PayloadTooLargeError(
          `This document references ${live.length} media objects, ` +
            `over the ${MAX_DUPLICATE_MEDIA_OBJECTS} a duplicate may copy`
        )
      }
      try {
        await copyDocumentMedia(live, documentId)
      } catch (error) {
        // An object-store outage is not a database fault; keep it out of
        // `handlePrismaError`, which would group it as a DatabaseError.
        throw error instanceof AppError
          ? error
          : new InternalServerError("Failed to copy the source document's media")
      }
      bytes = rehosted.data
    }

    const title = `${source.title?.trim() || source.slug || 'Untitled'} (copy)`
    const baseSlug = normalizeCreateSlug(title, documentId)

    // One transaction, because the two writes are the copy: metadata alone is a
    // document whose snapshot never landed. The slug retry stays outside it —
    // a P2002 aborts the transaction, so the retry has to open a new one.
    const created = await withUniqueSlug(baseSlug, (slug) =>
      prisma.$transaction(async (tx) => {
        await claimUniqueSlugInTx(tx, slug)
        const meta = await tx.documentMetadata.create({
          data: {
            slug,
            title,
            description: source.description ?? '',
            documentId,
            keywords: source.keywords ?? '',
            ownerId: requesterId,
            email: email ?? null,
            generalAccess: 'edit',
            isPrivate: false,
            readOnly: false,
            deletedAt: null
          }
        })

        // A source that has never been persisted has no bytes to copy. The copy is
        // then a fresh empty doc that hydrates on first open (same as any new doc).
        if (bytes) {
          await tx.documents.create({
            data: {
              documentId,
              commitMessage: '',
              version: 1,
              data: bytes as Uint8Array<ArrayBuffer>
            }
          })
        }
        return meta
      })
    )

    await mirrorOwnedDocumentAccessBestEffort({
      documentId: created.documentId,
      ownerId: requesterId
    })

    documentsServiceLogger.info(
      { sourceDocumentId, documentId: created.documentId },
      'Document duplicated successfully'
    )
    return {
      status: 'ok',
      document: {
        documentId: created.documentId,
        slug: created.slug,
        title: created.title ?? title
      }
    }
  } catch (error) {
    // Unconditional: a copy that threw partway still wrote objects, and both
    // adapters treat "nothing under this prefix" as a no-op. Outside the row
    // transaction, which rolls itself back.
    await deleteDocumentMedia(documentId).catch((cleanupError) =>
      documentsServiceLogger.error(
        { err: cleanupError, documentId },
        "Failed to roll back a duplicate's re-hosted media"
      )
    )
    documentsServiceLogger.error({ err: error, sourceDocumentId }, 'Error duplicating document')
    throw error instanceof AppError ? error : handlePrismaError(error)
  }
}
