import ShortUniqueId from 'short-unique-id'

import { config } from '../../config/env'
import type { Prisma, PrismaClient } from '../../generated/prisma/client'
import {
  activeGrantRole,
  isDocumentOwner,
  isOpenDocument,
  loadCallerDocumentGrant,
  resolveGeneralAccess,
  resolveNextAccessFromLegacyFlags
} from '../../lib/documentAccess'
import { mirrorOwnedDocumentAccessBestEffort } from '../../lib/documentAccessMirror'
import {
  type CancelledOwnershipTransfer,
  transitionDocumentAccess,
  transitionDocumentDeletion
} from '../../lib/documentAccessTransactions'
import { resolveSlugDocumentId } from '../../lib/documentId'
import { PUBLIC_METADATA_SELECT } from '../../lib/documentMetadataSelect'
import { queueEmail } from '../../lib/email/queue'
import {
  AppError,
  ConflictError,
  handlePrismaError,
  NotFoundError,
  ValidationError
} from '../../lib/errors'
import { documentsServiceLogger } from '../../lib/logger'
import { isPadTitleChange, notifyPadTitleChange } from '../../lib/padTitleChange'
import { getOwnerProfile, toActorEmailIdentity } from '../../lib/profiles'
import {
  avoidReservedSlug,
  claimUniqueSlugInTx,
  isReservedRenameSlug,
  isSlugHeld,
  lockDocumentSlugs,
  normalizeCreateSlug,
  normalizeSlug,
  resolveDocumentBySlug,
  withUniqueSlug
} from '../../lib/slug'
import { getServiceRoleClient } from '../../lib/supabase'
import type { CreateDocumentParams, UpdateDocumentParams } from '../../types'
import { purgeDocumentFootprint } from './documentPurge.service'

export { duplicateDocument, type DuplicateDocumentResult } from './documentDuplicate.service'
export {
  checkDocumentSlugAvailability,
  type CheckDocumentSlugResult,
  renameDocumentSlug,
  type RenameDocumentSlugResult,
  type SlugAvailabilityStatus
} from './documentSlugRename.service'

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
  const [taken, alias] = await Promise.all([
    prisma.documentMetadata.findUnique({
      where: { documentId: candidate },
      select: { id: true }
    }),
    prisma.documentSlugAlias.findUnique({
      where: { slug: normalizedSlug },
      select: { documentId: true }
    })
  ])
  if (!taken && !alias) return candidate

  documentsServiceLogger.warn(
    { slug: normalizedSlug, candidate, heldByAlias: Boolean(alias) },
    'Derived documentId or slug alias taken'
  )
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
    disableViewerExport: false,
    allowVisitorCopy: true,
    isPrivate: false,
    readOnly: false,
    effectiveRole: 'edit' as const,
    storedGrantRole: null
  }
}

export interface EnsureDraftMetadataResult {
  created: boolean
  slug: string | null
  renamed: boolean
}

// Anchor a draft's identity on the first real edit, so a reload's slug lookup returns the
// same documentId: the IndexedDB key and WS room the mirror restores early edits from.
// The row may carry the first signed-in editor as owner. If a concurrent rename claimed the
// draft's requested slug (or it belongs to a DocumentSlugAlias), allocate a suffixed slug so
// the drafter's text is kept and the WS room can move the drafter's tab via `draftSlug`.
export const ensureDraftDocumentMetadata = async (
  prisma: PrismaClient,
  params: { documentId: string; slug: string; ownerId?: string | null; email?: string | null }
): Promise<EnsureDraftMetadataResult> => {
  const requestedSlug = normalizeSlug(params.slug)
  if (!requestedSlug) return { created: false, slug: null, renamed: false }
  const baseSlug = avoidReservedSlug(requestedSlug)

  return withUniqueSlug(baseSlug, (candidateSlug) =>
    prisma.$transaction(async (tx) => {
      const [existing, tombstone] = await Promise.all([
        tx.documentMetadata.findUnique({
          where: { documentId: params.documentId },
          select: { slug: true }
        }),
        tx.documentPurgeTombstone.findUnique({
          where: { documentId: params.documentId },
          select: { documentId: true }
        })
      ])
      if (tombstone) return { created: false, slug: null, renamed: false }
      if (existing) return { created: false, slug: existing.slug, renamed: false }

      await claimUniqueSlugInTx(tx, candidateSlug, params.documentId)

      const { count } = await tx.documentMetadata.createMany({
        data: [
          {
            documentId: params.documentId,
            slug: candidateSlug,
            title: baseSlug,
            description: baseSlug,
            keywords: '',
            ownerId: params.ownerId ?? null,
            email: params.email ?? null
          }
        ],
        skipDuplicates: true
      })
      if (count !== 1) return { created: false, slug: null, renamed: false }
      return { created: true, slug: candidateSlug, renamed: candidateSlug !== requestedSlug }
    })
  )
}

export const createDocument = async (prisma: PrismaClient, params: CreateDocumentParams) => {
  const { slug, title, description = '', keywords = [], userId, email } = params

  if (!slug || slug.trim().length === 0) {
    throw new ValidationError('Slug is required and cannot be empty')
  }

  try {
    const newSlug = normalizeSlug(slug)
    if (!newSlug) {
      throw new ValidationError('Slug is required and cannot be empty')
    }
    if (isReservedRenameSlug(newSlug)) {
      throw new ConflictError('This link name is reserved')
    }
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

    const doc = await prisma.$transaction(async (tx) => {
      await lockDocumentSlugs(tx, [newSlug])
      if (await isSlugHeld(tx, newSlug)) {
        throw new ConflictError('A document with this slug already exists')
      }
      return tx.documentMetadata.create({
        data: newDocumentMeta,
        select: PUBLIC_METADATA_SELECT
      })
    })
    const [, ownerProfile] = await Promise.all([
      doc.ownerId
        ? mirrorOwnedDocumentAccessBestEffort({
            documentId: doc.documentId,
            ownerId: doc.ownerId
          })
        : Promise.resolve(),
      userId ? getOwnerProfile(userId) : Promise.resolve(null)
    ])

    documentsServiceLogger.info({ documentId, slug: newSlug }, 'Document created successfully')
    return { ...doc, ownerProfile }
  } catch (error) {
    if (error instanceof AppError) throw error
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
    // `cardData` is for the page head's card only; `attachCard` strips `cardData`.
    const select = withCard ? { ...PUBLIC_METADATA_SELECT, cardData: true } : PUBLIC_METADATA_SELECT
    const resolved = await resolveDocumentBySlug(prisma, slug, select)
    if (!resolved) return null
    const { row: doc, matchedAlias } = resolved

    const keywords = doc.keywords
      ? doc.keywords
          .split(',')
          .map((k: string) => k.trim())
          .filter(Boolean)
      : []

    const ownerProfile = doc.ownerId ? await getOwnerProfile(doc.ownerId) : null

    return { ...doc, keywords, ownerProfile, ...(matchedAlias ? { matchedAlias: true } : {}) }
  } catch (error) {
    documentsServiceLogger.error({ err: error, slug }, 'Error fetching document by slug')
    throw handlePrismaError(error)
  }
}

const assertMutableDocumentMetadata = (
  existing: { ownerId: string | null; deletedAt: Date | null } | null,
  tombstone: { documentId: string } | null,
  requesterId?: string
): void => {
  if (existing?.deletedAt || tombstone) throw new NotFoundError('Document')
  if (!isOpenDocument(existing) && !isDocumentOwner(existing, requesterId)) {
    throw new AppError('Only the document owner can change its metadata', 403, 'FORBIDDEN')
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

  const baseMetadataFields: { description?: string; title?: string; keywords?: string } = {}
  if (description !== undefined) baseMetadataFields.description = description
  if (title !== undefined) baseMetadataFields.title = title
  if (keywords !== undefined) baseMetadataFields.keywords = keywords.join(',')
  const anchorSlug = slug || title
  const baseCreateSlug = normalizeCreateSlug(anchorSlug, documentId)
  const buildCreateData = (
    createSlug: string,
    accessFields: Partial<
      Pick<Prisma.DocumentMetadataCreateInput, 'generalAccess' | 'isPrivate' | 'readOnly'>
    > = {}
  ) => ({
    documentId,
    slug: createSlug,
    title: title || documentId,
    description: description || '',
    keywords: keywords ? keywords.join(',') : '',
    ownerId: createOwnerId,
    ...baseMetadataFields,
    ...accessFields
  })

  try {
    let existingBefore: { title: string | null } | null = null
    let upsertedDoc: Prisma.DocumentMetadataGetPayload<{ select: typeof PUBLIC_METADATA_SELECT }>

    if (isPrivate === undefined && readOnly === undefined) {
      // Plain metadata update/create (no access flag change): no doc-access lock needed.
      const [existing, tombstone] = await Promise.all([
        prisma.documentMetadata.findUnique({
          where: { documentId },
          select: { ownerId: true, deletedAt: true, title: true }
        }),
        prisma.documentPurgeTombstone.findUnique({
          where: { documentId },
          select: { documentId: true }
        })
      ])
      assertMutableDocumentMetadata(existing, tombstone, requesterId)

      existingBefore = existing
      if (existing) {
        upsertedDoc = await prisma.documentMetadata.update({
          where: { documentId },
          data: baseMetadataFields,
          select: PUBLIC_METADATA_SELECT
        })
      } else {
        upsertedDoc = await withUniqueSlug(baseCreateSlug, (candidateSlug) =>
          prisma.$transaction(async (tx) => {
            const [concurrent, txTombstone] = await Promise.all([
              tx.documentMetadata.findUnique({
                where: { documentId },
                select: { ownerId: true, deletedAt: true, title: true }
              }),
              tx.documentPurgeTombstone.findUnique({
                where: { documentId },
                select: { documentId: true }
              })
            ])
            assertMutableDocumentMetadata(concurrent, txTombstone, requesterId)
            if (concurrent) {
              existingBefore = concurrent
              return tx.documentMetadata.update({
                where: { documentId },
                data: baseMetadataFields,
                select: PUBLIC_METADATA_SELECT
              })
            }

            await claimUniqueSlugInTx(tx, candidateSlug, documentId)

            return tx.documentMetadata.create({
              data: buildCreateData(candidateSlug),
              select: PUBLIC_METADATA_SELECT
            })
          })
        )
      }

      if (!existingBefore && upsertedDoc.ownerId) {
        await mirrorOwnedDocumentAccessBestEffort({
          documentId,
          ownerId: upsertedDoc.ownerId
        })
      }
    } else {
      // Slug-collision retry lives outside the `doc-access` tx so each attempt acquires
      // `doc-access` -> single `doc-slug` (ADR-0004) and rolls back cleanly on collision.
      const outcome = await withUniqueSlug(baseCreateSlug, (candidateSlug) =>
        transitionDocumentAccess({
          prisma,
          documentId,
          effects: { logger: documentsServiceLogger },
          prepare: async (tx) => {
            const [existing, tombstone] = await Promise.all([
              tx.documentMetadata.findUnique({
                where: { documentId },
                select: {
                  slug: true,
                  ownerId: true,
                  generalAccess: true,
                  readOnly: true,
                  isPrivate: true,
                  deletedAt: true,
                  title: true
                }
              }),
              tx.documentPurgeTombstone.findUnique({
                where: { documentId },
                select: { documentId: true }
              })
            ])
            assertMutableDocumentMetadata(existing, tombstone, requesterId)

            const ownerAfterWrite = existing ? existing.ownerId : createOwnerId
            const mayMutateAccess = ownerAfterWrite != null && ownerAfterWrite === requesterId

            // Locking an ownerless document seals it against everyone, with nobody able to undo it.
            if (ownerAfterWrite === null && (isPrivate === true || readOnly === true)) {
              throw new ValidationError('Cannot lock an ownerless document; assign an owner first')
            }

            const prevGeneralAccess = existing ? resolveGeneralAccess(existing) : 'edit'
            const requestedAccess = resolveNextAccessFromLegacyFlags({
              existing,
              isPrivate,
              readOnly
            })

            const requestedFlagDiff =
              !existing ||
              requestedAccess.generalAccess !== prevGeneralAccess ||
              requestedAccess.isPrivate !== existing.isPrivate ||
              requestedAccess.readOnly !== existing.readOnly

            if (!mayMutateAccess && requestedFlagDiff) {
              documentsServiceLogger.warn(
                { documentId, requesterId },
                'Ignored access flag change on an open document'
              )
            }

            const nextGeneralAccess = mayMutateAccess
              ? requestedAccess.generalAccess
              : prevGeneralAccess

            return {
              proceed: true as const,
              existed: existing !== null,
              slug: existing?.slug ?? candidateSlug,
              ownerId: ownerAfterWrite,
              prevGeneralAccess,
              nextGeneralAccess,
              grantedBy: requesterId,
              repairMirror: mayMutateAccess && requestedFlagDiff,
              writeMetadata: async (writeTx, flags) => {
                const accessFields = mayMutateAccess
                  ? {
                      generalAccess: flags.generalAccess,
                      isPrivate: flags.isPrivate,
                      readOnly: flags.readOnly
                    }
                  : {}
                let doc: Prisma.DocumentMetadataGetPayload<{
                  select: typeof PUBLIC_METADATA_SELECT
                }>
                if (existing) {
                  doc = await writeTx.documentMetadata.update({
                    where: { documentId },
                    data: { ...baseMetadataFields, ...accessFields },
                    select: PUBLIC_METADATA_SELECT
                  })
                } else {
                  // doc-access lock is already held; acquire single doc-slug lock after it.
                  await claimUniqueSlugInTx(writeTx, candidateSlug, documentId)
                  doc = await writeTx.documentMetadata.create({
                    data: buildCreateData(candidateSlug, accessFields),
                    select: PUBLIC_METADATA_SELECT
                  })
                }
                return {
                  result: { doc, existing },
                  slug: doc.slug,
                  ownerId: doc.ownerId
                }
              }
            }
          }
        })
      )

      existingBefore = outcome.result.existing
      upsertedDoc = outcome.result.doc
    }

    if (
      requesterId &&
      title !== undefined &&
      isPadTitleChange({
        existed: existingBefore != null,
        storedTitle: existingBefore?.title,
        nextTitle: title
      })
    ) {
      notifyPadTitleChange({
        documentId,
        actorId: requesterId,
        titleFrom: existingBefore?.title ?? '',
        titleTo: title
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

export interface SoftDeleteDeps {
  enqueueEmail?: typeof queueEmail
  readActorProfile?: typeof getOwnerProfile
}

const notifySoftDeleteCancelledTransfers = async (
  documentId: string,
  requesterId: string | undefined,
  cancelledTransfers: readonly CancelledOwnershipTransfer[],
  deps?: SoftDeleteDeps
): Promise<void> => {
  if (cancelledTransfers.length === 0) return

  const readActorProfile = deps?.readActorProfile ?? getOwnerProfile
  const enqueue = deps?.enqueueEmail ?? queueEmail
  let profile = null
  if (requesterId) {
    try {
      profile = await readActorProfile(requesterId)
    } catch (err) {
      documentsServiceLogger.warn(
        { err, documentId, requesterId },
        'Failed to resolve actor profile for soft-delete cancelled ownership transfer email'
      )
    }
  }
  const actor = toActorEmailIdentity(profile, config.supabase.url)

  await Promise.allSettled(
    cancelledTransfers.map(async (transfer) => {
      try {
        await enqueue(
          {
            type: 'ownership-transfer-status',
            payload: {
              transferId: transfer.id,
              recipientUserId: transfer.toUserId ?? undefined,
              recipientEmail: transfer.toEmail,
              documentId: transfer.documentId,
              documentTitle: transfer.title || transfer.slug,
              documentSlug: transfer.slug,
              status: 'cancelled',
              actorName: actor.name,
              actorAvatarUrl: actor.avatarUrl
            },
            created_at: new Date().toISOString()
          },
          `doc-owner-transfer-cancelled-${transfer.id}`
        )
      } catch (err) {
        documentsServiceLogger.warn(
          { err, documentId, transferId: transfer.id },
          'Failed to enqueue cancelled ownership transfer email on soft-delete'
        )
      }
    })
  )
}

// Strict-owner soft-delete/restore. The ownership read is intentionally NOT
// deletedAt-filtered: restore targets a soft-deleted row, and idempotent
// re-delete relies on the still-present tombstone row resolving to the owner.
const setDeletedAt = async (
  prisma: PrismaClient,
  documentId: string,
  requesterId: string | undefined,
  deletedAt: Date | null
): Promise<OwnerGuardedWrite & { cancelledTransfers?: CancelledOwnershipTransfer[] }> => {
  if (!documentId || documentId.trim().length === 0) {
    throw new ValidationError('Document ID is required and cannot be empty')
  }

  const outcome = await transitionDocumentDeletion<{ authorized: false }>({
    prisma,
    documentId,
    deletedAt,
    effects: { logger: documentsServiceLogger },
    prepare: async (tx) => {
      const existing = await tx.documentMetadata.findUnique({
        where: { documentId },
        select: {
          ownerId: true,
          generalAccess: true,
          isPrivate: true,
          readOnly: true,
          slug: true,
          title: true
        }
      })
      if (!existing || !isDocumentOwner(existing, requesterId)) {
        return { proceed: false as const, value: { authorized: false as const } }
      }
      return {
        proceed: true as const,
        ownerId: existing.ownerId,
        slug: existing.slug,
        title: existing.title,
        generalAccess: resolveGeneralAccess(existing)
      }
    }
  })

  if (outcome.status === 'aborted') return outcome.value
  return {
    authorized: true,
    ...(!outcome.gone && outcome.cancelledTransfers.length > 0
      ? { cancelledTransfers: outcome.cancelledTransfers }
      : {})
  }
}

export const softDeleteDocument = async (
  prisma: PrismaClient,
  documentId: string,
  requesterId?: string,
  deps?: SoftDeleteDeps
): Promise<OwnerGuardedWrite> => {
  const result = await setDeletedAt(prisma, documentId, requesterId, new Date())
  if (result.authorized && result.cancelledTransfers?.length) {
    await notifySoftDeleteCancelledTransfers(
      documentId,
      requesterId,
      result.cancelledTransfers,
      deps
    )
  }
  return { authorized: result.authorized }
}

export const restoreDocument = async (
  prisma: PrismaClient,
  documentId: string,
  requesterId?: string
): Promise<OwnerGuardedWrite> => {
  const result = await setDeletedAt(prisma, documentId, requesterId, null)
  return { authorized: result.authorized }
}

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
  if (!requesterId || !isDocumentOwner(existing, requesterId)) return { status: 'forbidden' }
  if (!existing.deletedAt) return { status: 'not-deleted' }

  try {
    await purgeDocumentFootprint(prisma, getServiceRoleClient(), {
      documentId,
      slug: existing.slug,
      scope: { trashedByOwner: requesterId }
    })
  } catch (error) {
    documentsServiceLogger.error({ err: error, documentId }, 'Error purging document footprint')
    throw handlePrismaError(error)
  }
  return { status: 'ok' }
}

// Bulk Trash purge runs asynchronously in the worker (see lib/trashPurgeQueue.ts).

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
