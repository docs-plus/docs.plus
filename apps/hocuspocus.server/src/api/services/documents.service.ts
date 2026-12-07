import ShortUniqueId from 'short-unique-id'

import type { PrismaClient } from '../../generated/prisma/client'
import { publishDocumentAccessEvent } from '../../lib/accessRealtime'
import {
  activeGrantRole,
  type GeneralAccess,
  isAccessNarrowing,
  loadCallerDocumentGrant,
  resolveGeneralAccess,
  resolveNextAccessFromLegacyFlags
} from '../../lib/documentAccess'
import {
  mirrorOwnedDocumentAccessBestEffort,
  writeDocumentAccessMirror
} from '../../lib/documentAccessMirror'
import { resolveSlugDocumentId } from '../../lib/documentId'
import { PUBLIC_METADATA_SELECT } from '../../lib/documentMetadataSelect'
import { AppError, handlePrismaError, NotFoundError, ValidationError } from '../../lib/errors'
import { documentsServiceLogger } from '../../lib/logger'
import { isDocumentOwner, isOpenDocument } from '../../lib/ownerAccess'
import { forgetPadCards } from '../../lib/padLinkCards'
import { isPadTitleChange, notifyPadTitleChange } from '../../lib/padTitleChange'
import { getOwnerProfile } from '../../lib/profiles'
import { normalizeSlug } from '../../lib/slug'
import { getServiceRoleClient } from '../../lib/supabase'
import type { CreateDocumentParams, UpdateDocumentParams } from '../../types'
import { purgeDocumentFootprint } from './documentPurge.service'

export { duplicateDocument, type DuplicateDocumentResult } from './documentDuplicate.service'

// Derived, so two people opening one new slug share a room instead of forking into
// two documents. Random only where derivation cannot apply: an empty normalized slug,
// or a candidate another row already holds.
const resolveDraftDocumentId = async (prisma: PrismaClient, normalizedSlug: string) => {
  if (!normalizedSlug) return new ShortUniqueId().stamp(19)

  const { documentId: candidate } = await resolveSlugDocumentId(prisma, normalizedSlug)

  // NOT a collision guard — a derived id is publicly computable, so anyone can claim
  // one first and force this slug back to a random id. Keep it: without the probe that
  // squatter's document would be served to the next visitor. It is TOCTOU against an
  // anchor landing after it, and it cannot stop a squatter who never anchors.
  const taken = await prisma.documentMetadata.findUnique({
    where: { documentId: candidate },
    select: { id: true }
  })
  if (!taken) return candidate

  documentsServiceLogger.warn({ slug: normalizedSlug, candidate }, 'Derived documentId taken')
  return new ShortUniqueId().stamp(19)
}

export const createDraftDocument = async (prisma: PrismaClient, slug: string) => {
  const newSlug = normalizeSlug(slug)
  const documentId = await resolveDraftDocumentId(prisma, newSlug)

  return {
    slug: newSlug,
    title: newSlug,
    description: newSlug,
    documentId,
    keywords: '',
    ownerId: null,
    email: null,
    generalAccess: 'edit' as const,
    agentAccessPolicy: 'owner_only' as const,
    isPrivate: false,
    readOnly: false,
    effectiveRole: 'edit' as const,
    storedGrantRole: null
  }
}

// Anchor a draft's identity on the first real edit, so a reload's slug lookup returns the
// same documentId: the IndexedDB key and WS room the mirror restores early edits from.
// The row may carry the first signed-in editor as owner. skipDuplicates cedes when the row is
// already anchored or a concurrent first-open won the slug: no write, no error log, no claim.
export const ensureDraftDocumentMetadata = async (
  prisma: PrismaClient,
  params: { documentId: string; slug: string; ownerId?: string | null; email?: string | null }
): Promise<boolean> => {
  const newSlug = normalizeSlug(params.slug)
  if (!newSlug) return false

  const { count } = await prisma.documentMetadata.createMany({
    data: [
      {
        documentId: params.documentId,
        slug: newSlug,
        title: newSlug,
        description: newSlug,
        keywords: '',
        ownerId: params.ownerId ?? null,
        email: params.email ?? null
      }
    ],
    skipDuplicates: true
  })
  return count === 1
}

export const createDocument = async (prisma: PrismaClient, params: CreateDocumentParams) => {
  const { slug, title, description = '', keywords = [], userId, email } = params

  if (!slug || slug.trim().length === 0) {
    throw new ValidationError('Slug is required and cannot be empty')
  }

  try {
    const newSlug = normalizeSlug(slug)
    const uid = new ShortUniqueId()
    const documentId = uid.stamp(19)

    const newDocumentMeta = {
      slug: newSlug,
      title: title || newSlug,
      description: description || newSlug,
      documentId,
      keywords: keywords.length > 0 ? keywords.join(', ') : '',
      ownerId: userId || null,
      email: email || null,
      generalAccess: 'edit' as const,
      isPrivate: false,
      readOnly: false
    }

    const doc = await prisma.documentMetadata.create({
      data: newDocumentMeta,
      select: PUBLIC_METADATA_SELECT
    })
    if (doc.ownerId) {
      await mirrorOwnedDocumentAccessBestEffort({
        documentId: doc.documentId,
        ownerId: doc.ownerId
      })
    }
    const ownerProfile = userId ? await getOwnerProfile(userId) : null

    documentsServiceLogger.info({ documentId, slug: newSlug }, 'Document created successfully')
    return { ...doc, ownerProfile }
  } catch (error) {
    documentsServiceLogger.error({ err: error, slug }, 'Error creating document')
    throw handlePrismaError(error)
  }
}

export type DocumentTitleEntry = {
  title: string | null
  slug: string
}

export const getDocumentTitles = async (
  prisma: PrismaClient,
  ids: string[],
  requesterId?: string,
  isAnonymous = false
): Promise<Record<string, DocumentTitleEntry>> => {
  if (ids.length === 0) return {}

  const now = new Date()
  const accessFilter =
    requesterId && !isAnonymous
      ? {
          OR: [
            { isPrivate: false },
            { ownerId: requesterId },
            {
              grants: {
                some: {
                  userId: requesterId,
                  revokedAt: null,
                  OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
                }
              }
            }
          ]
        }
      : { isPrivate: false }

  try {
    const rows = await prisma.documentMetadata.findMany({
      where: {
        documentId: { in: ids },
        deletedAt: null,
        ...accessFilter
      },
      select: {
        documentId: true,
        title: true,
        slug: true
      }
    })

    return Object.fromEntries(
      rows.map((row) => [row.documentId, { title: row.title, slug: row.slug }])
    )
  } catch (error) {
    documentsServiceLogger.error(
      { err: error, count: ids.length },
      'Error fetching document titles'
    )
    throw handlePrismaError(error)
  }
}

export const getDocumentBySlug = async (prisma: PrismaClient, slug: string, withCard: boolean) => {
  if (!slug || slug.trim().length === 0) {
    throw new ValidationError('Slug is required and cannot be empty')
  }

  try {
    const normalizedSlug = normalizeSlug(slug)

    const doc = await prisma.documentMetadata.findUnique({
      where: { slug: normalizedSlug },
      // `cardData` is for the page head's card only; `attachCard` strips `cardData`.
      select: withCard ? { ...PUBLIC_METADATA_SELECT, cardData: true } : PUBLIC_METADATA_SELECT
    })

    if (!doc) return null

    const keywords = doc.keywords
      ? doc.keywords
          .split(',')
          .map((k: string) => k.trim())
          .filter(Boolean)
      : []

    const ownerProfile = doc.ownerId ? await getOwnerProfile(doc.ownerId) : null

    return { ...doc, keywords, ownerProfile }
  } catch (error) {
    documentsServiceLogger.error({ err: error, slug }, 'Error fetching document by slug')
    throw handlePrismaError(error)
  }
}

export const updateDocument = async (
  prisma: PrismaClient,
  documentId: string,
  params: UpdateDocumentParams,
  requesterId?: string,
  createOwnerId: string | null = requesterId ?? null
) => {
  const { title, description, keywords, readOnly, isPrivate, slug } = params

  if (!documentId || documentId.trim().length === 0) {
    throw new ValidationError('Document ID is required and cannot be empty')
  }

  try {
    // An owned document belongs to its owner: title, description, keywords and both
    // locks move only for them. An ownerless one is open — anyone may retitle it,
    // signed in or not — until the ownership handoff feature gives it an owner.
    const existing = await prisma.documentMetadata.findUnique({
      where: { documentId },
      select: {
        ownerId: true,
        generalAccess: true,
        readOnly: true,
        isPrivate: true,
        deletedAt: true,
        title: true
      }
    })

    if (existing?.deletedAt) throw new NotFoundError('Document')

    // A purged id must stay gone. Without this, a PUT from a stale tab would re-create
    // its row, or edit one the worker re-created, and bring the erased document back.
    // The WS gate reads the tombstone the same way.
    const tombstone = await prisma.documentPurgeTombstone.findUnique({
      where: { documentId },
      select: { documentId: true }
    })
    if (tombstone) throw new NotFoundError('Document')

    // The route is optionalUser because an open document accepts an anonymous
    // retitle. An owned one refuses every caller who is not its owner, private or
    // not, which is why resolveDocumentAccess is not consulted here.
    if (!isOpenDocument(existing) && !isDocumentOwner(existing, requesterId)) {
      throw new AppError('Only the document owner can change its metadata', 403, 'FORBIDDEN')
    }

    const updateData: {
      description?: string
      title?: string
      keywords?: string
      generalAccess?: GeneralAccess
      readOnly?: boolean
      isPrivate?: boolean
    } = {}
    if (description !== undefined) updateData.description = description
    if (title !== undefined) updateData.title = title
    if (keywords !== undefined) updateData.keywords = keywords.join(',')

    const ownerAfterWrite = existing ? existing.ownerId : createOwnerId
    const mayMutateAccess = ownerAfterWrite != null && ownerAfterWrite === requesterId

    // Locking an ownerless document seals it against everyone, with nobody able to undo it.
    if (ownerAfterWrite === null && (isPrivate === true || readOnly === true)) {
      throw new ValidationError('Cannot lock an ownerless document; assign an owner first')
    }

    const prevGeneralAccess = existing ? resolveGeneralAccess(existing) : 'edit'
    const nextAccess = resolveNextAccessFromLegacyFlags({ existing, isPrivate, readOnly })

    const readOnlyChanged =
      (readOnly !== undefined || isPrivate === true) &&
      (!existing || nextAccess.readOnly !== existing.readOnly)
    const privateChanged =
      isPrivate !== undefined && (!existing || nextAccess.isPrivate !== existing.isPrivate)
    const generalAccessChanged =
      (isPrivate !== undefined || readOnly !== undefined) &&
      (!existing || nextAccess.generalAccess !== prevGeneralAccess)

    if (mayMutateAccess && (readOnlyChanged || privateChanged || generalAccessChanged)) {
      if (readOnlyChanged || privateChanged) {
        updateData.readOnly = nextAccess.readOnly
      }
      if (privateChanged) {
        updateData.isPrivate = nextAccess.isPrivate
      }
      if (generalAccessChanged) {
        updateData.generalAccess = nextAccess.generalAccess
      }
    } else if (readOnlyChanged || privateChanged) {
      documentsServiceLogger.warn(
        { documentId, requesterId },
        'Ignored access flag change on an open document'
      )
    }

    const narrowing =
      mayMutateAccess &&
      generalAccessChanged &&
      isAccessNarrowing(prevGeneralAccess, nextAccess.generalAccess)

    // Narrowing writes the mirror first so a failed write leaves Prisma and chat aligned.
    const wroteMirrorBeforeUpsert =
      updateData.isPrivate === true || (narrowing && nextAccess.generalAccess === 'view')
    if (wroteMirrorBeforeUpsert) {
      await writeDocumentAccessMirror({
        documentId,
        generalAccess: nextAccess.generalAccess,
        isPrivate: nextAccess.isPrivate,
        ownerId: ownerAfterWrite,
        isDeleted: false
      })
    }

    // Anchor a draft under its URL slug when this PUT creates the row; never renames.
    const anchorSlug = slug || title
    const upsertedDoc = await prisma.documentMetadata.upsert({
      where: { documentId },
      update: updateData,
      create: {
        documentId,
        slug: anchorSlug ? normalizeSlug(anchorSlug) : documentId,
        title: title || documentId,
        description: description || '',
        keywords: keywords ? keywords.join(',') : '',
        ownerId: createOwnerId,
        ...updateData
      },
      select: PUBLIC_METADATA_SELECT
    })

    if (narrowing) void forgetPadCards(upsertedDoc.slug)

    if (updateData.isPrivate !== undefined || updateData.readOnly !== undefined) {
      void publishDocumentAccessEvent({
        documentId,
        ...(updateData.generalAccess !== undefined
          ? { generalAccess: upsertedDoc.generalAccess }
          : {}),
        ...(updateData.isPrivate !== undefined ? { isPrivate: upsertedDoc.isPrivate } : {}),
        ...(updateData.readOnly !== undefined ? { readOnly: upsertedDoc.readOnly } : {}),
        ownerId: upsertedDoc.ownerId,
        timestamp: new Date().toISOString()
      })
    }

    if (
      requesterId &&
      title !== undefined &&
      isPadTitleChange({
        existed: existing != null,
        storedTitle: existing?.title,
        nextTitle: title
      })
    ) {
      notifyPadTitleChange({
        documentId,
        actorId: requesterId,
        titleFrom: existing?.title ?? '',
        titleTo: title
      })
    }

    // Sync mirror after access mutations (or best-effort when creating an owned public doc).
    if (
      (privateChanged || generalAccessChanged) &&
      mayMutateAccess &&
      !narrowing &&
      updateData.isPrivate !== true
    ) {
      await writeDocumentAccessMirror({
        documentId,
        generalAccess: resolveGeneralAccess(upsertedDoc),
        isPrivate: upsertedDoc.isPrivate,
        ownerId: upsertedDoc.ownerId,
        isDeleted: false
      })
    } else if (!existing && upsertedDoc.ownerId && !wroteMirrorBeforeUpsert) {
      await mirrorOwnedDocumentAccessBestEffort({
        documentId,
        ownerId: upsertedDoc.ownerId
      })
    }

    documentsServiceLogger.info({ documentId }, 'Document updated successfully')

    return {
      ...upsertedDoc,
      keywords: upsertedDoc.keywords
        ? upsertedDoc.keywords
            .split(',')
            .map((k: string) => k.trim())
            .filter(Boolean)
        : []
    }
  } catch (error) {
    // A gate refusal is a 4xx decision, not a database failure: handlePrismaError
    // would relabel it a DatabaseError and the caller would answer 500.
    if (error instanceof AppError) throw error
    documentsServiceLogger.error({ err: error, documentId }, 'Error updating document')
    throw handlePrismaError(error)
  }
}

export type OwnerGuardedWrite = { authorized: boolean }

// Strict-owner soft-delete/restore. The ownership read is intentionally NOT
// deletedAt-filtered: restore targets a soft-deleted row, and idempotent
// re-delete relies on the still-present tombstone row resolving to the owner.
const setDeletedAt = async (
  prisma: PrismaClient,
  documentId: string,
  requesterId: string | undefined,
  deletedAt: Date | null
): Promise<OwnerGuardedWrite> => {
  if (!documentId || documentId.trim().length === 0) {
    throw new ValidationError('Document ID is required and cannot be empty')
  }

  const existing = await prisma.documentMetadata.findUnique({
    where: { documentId },
    select: { ownerId: true, generalAccess: true, isPrivate: true, readOnly: true, slug: true }
  })
  if (!existing || !isDocumentOwner(existing, requesterId)) return { authorized: false }

  const generalAccess = resolveGeneralAccess(existing)
  const isPrivate = generalAccess === 'invite'

  // Fail closed: soft-delete and Invite-only restore write mirror before Prisma.
  if (deletedAt !== null || isPrivate) {
    await writeDocumentAccessMirror({
      documentId,
      generalAccess,
      isPrivate,
      ownerId: existing.ownerId,
      isDeleted: true
    })
  }

  try {
    await prisma.documentMetadata.update({ where: { documentId }, data: { deletedAt } })
  } catch (error) {
    if ((error as { code?: string }).code === 'P2025') return { authorized: true }
    documentsServiceLogger.error({ err: error, documentId }, 'Error toggling document deletedAt')
    throw handlePrismaError(error)
  }

  if (deletedAt !== null) void forgetPadCards(existing.slug)

  void publishDocumentAccessEvent({
    documentId,
    deleted: deletedAt !== null,
    ownerId: existing.ownerId,
    timestamp: new Date().toISOString()
  })

  if (deletedAt === null) {
    await writeDocumentAccessMirror({
      documentId,
      generalAccess,
      isPrivate,
      ownerId: existing.ownerId,
      isDeleted: false
    })
  }

  return { authorized: true }
}

export const softDeleteDocument = (
  prisma: PrismaClient,
  documentId: string,
  requesterId?: string
) => setDeletedAt(prisma, documentId, requesterId, new Date())

export const restoreDocument = (prisma: PrismaClient, documentId: string, requesterId?: string) =>
  setDeletedAt(prisma, documentId, requesterId, null)

export type SetFavoriteResult =
  | { status: 'ok'; documentId: string; isFavorite: boolean }
  | { status: 'forbidden' }
  | { status: 'not-found' }
  | { status: 'unavailable' }

export const setDocumentFavorite = async (
  prisma: PrismaClient,
  documentId: string,
  requesterId: string | undefined,
  favorite: boolean,
  isAnonymous = false
): Promise<SetFavoriteResult> => {
  if (!documentId || documentId.trim().length === 0) {
    throw new ValidationError('Document ID is required and cannot be empty')
  }

  const existing = await prisma.documentMetadata.findUnique({
    where: { documentId },
    select: { ownerId: true, deletedAt: true }
  })

  if (!existing || existing.deletedAt) return { status: 'not-found' }
  if (!requesterId || isAnonymous) return { status: 'forbidden' }

  if (!isDocumentOwner(existing, requesterId)) {
    const grantLookup = await loadCallerDocumentGrant(
      prisma,
      documentId,
      { userId: requesterId, isAnonymous },
      existing.ownerId
    )
    if (!grantLookup.ok) return { status: 'unavailable' }
    if (activeGrantRole(grantLookup.grant) === null) return { status: 'forbidden' }
  }

  try {
    if (favorite) {
      await prisma.documentFavorite.upsert({
        where: { documentId_userId: { documentId, userId: requesterId } },
        create: { documentId, userId: requesterId },
        update: {}
      })
    } else {
      await prisma.documentFavorite.deleteMany({
        where: { documentId, userId: requesterId }
      })
    }
  } catch (error) {
    documentsServiceLogger.error({ err: error, documentId }, 'Error setting document favorite')
    throw handlePrismaError(error)
  }

  return { status: 'ok', documentId, isFavorite: favorite }
}

export type TouchOpenedResult =
  { status: 'ok'; documentId: string } | { status: 'forbidden' } | { status: 'not-found' }

/** Sets `lastOpenedAt` only. Prisma `update` would stamp `@updatedAt` and rewrite Last modified. */
export const touchDocumentOpened = async (
  prisma: PrismaClient,
  documentId: string,
  requesterId?: string
): Promise<TouchOpenedResult> => {
  if (!documentId || documentId.trim().length === 0) {
    throw new ValidationError('Document ID is required and cannot be empty')
  }

  const existing = await prisma.documentMetadata.findUnique({
    where: { documentId },
    select: { ownerId: true, deletedAt: true }
  })

  if (!isDocumentOwner(existing, requesterId)) return { status: 'forbidden' }
  if (!existing || existing.deletedAt) return { status: 'not-found' }

  await prisma.$executeRaw`
    UPDATE "DocumentMetadata"
    SET "lastOpenedAt" = NOW()
    WHERE "documentId" = ${documentId}
      AND "deletedAt" IS NULL
      AND ("lastOpenedAt" IS NULL OR "lastOpenedAt" < NOW() - INTERVAL '30 seconds')
  `
  return { status: 'ok', documentId }
}

export type PermanentDeleteResult =
  { status: 'forbidden' } | { status: 'not-deleted' } | { status: 'ok' }

// Immediate footprint purge for a soft-deleted doc (Trash "Delete forever"), sharing
// the reaper's purge. Refuses a live doc so it can't hard-delete an active one.
// Owner-checked before the deletedAt check, so state never leaks to a non-owner.
// A missing (already-purged) row resolves to ok (idempotent).
export const permanentlyDeleteDocument = async (
  prisma: PrismaClient,
  documentId: string,
  requesterId?: string
): Promise<PermanentDeleteResult> => {
  if (!documentId || documentId.trim().length === 0) {
    throw new ValidationError('Document ID is required and cannot be empty')
  }

  const existing = await prisma.documentMetadata.findUnique({
    where: { documentId },
    select: { ownerId: true, slug: true, deletedAt: true }
  })

  if (!existing) return { status: 'ok' }
  if (!isDocumentOwner(existing, requesterId)) return { status: 'forbidden' }
  if (!existing.deletedAt) return { status: 'not-deleted' }

  try {
    await purgeDocumentFootprint(prisma, getServiceRoleClient(), {
      documentId,
      slug: existing.slug,
      scope: { permanent: true }
    })
  } catch (error) {
    documentsServiceLogger.error({ err: error, documentId }, 'Error purging document footprint')
    throw handlePrismaError(error)
  }
  return { status: 'ok' }
}

// Bulk Trash purge. `ids` omitted → every soft-deleted doc the requester owns; each id
// reuses the single-doc purge, inheriting its owner gating and idempotency. Sequential on
// purpose — each purge fans out to storage and the Supabase footprint RPC. Synchronous, so
// a huge trash times out: move the loop to the worker, never cap it with a bare `take`.
export const purgeTrash = async (
  prisma: PrismaClient,
  requesterId: string,
  ids?: string[]
): Promise<{ purged: number }> => {
  // Defense-in-depth: a falsy owner would drop Prisma's `ownerId` filter on the
  // empty-all query and match EVERY tenant's trash. requireUser already prevents
  // this — guard anyway so the cross-tenant scope is impossible by construction.
  if (!requesterId) return { purged: 0 }

  let targetIds = ids
  if (!targetIds) {
    const rows = await prisma.documentMetadata.findMany({
      where: { ownerId: requesterId, deletedAt: { not: null } },
      select: { documentId: true }
    })
    targetIds = rows.map((r) => r.documentId)
  }

  let purged = 0
  for (const documentId of targetIds) {
    const result = await permanentlyDeleteDocument(prisma, documentId, requesterId)
    if (result.status === 'ok') purged += 1
  }
  return { purged }
}

// Bulk Trash restore — clears deletedAt on each owned id (non-owner ids are
// silently skipped, mirroring the single-doc 403). Count reflects rows restored.
export const restoreTrash = async (
  prisma: PrismaClient,
  requesterId: string,
  ids: string[]
): Promise<{ restored: number }> => {
  let restored = 0
  for (const documentId of ids) {
    const result = await restoreDocument(prisma, documentId, requesterId)
    if (result.authorized) restored += 1
  }
  return { restored }
}
