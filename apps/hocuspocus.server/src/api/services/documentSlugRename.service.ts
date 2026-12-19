import { Prisma, type PrismaClient } from '../../generated/prisma/client'
import { isDocumentOwner, resolveGeneralAccess } from '../../lib/documentAccess'
import { withDocumentAccessLock } from '../../lib/documentAccessTransactions'
import { AppError, handlePrismaError, ValidationError } from '../../lib/errors'
import { documentsServiceLogger } from '../../lib/logger'
import { forgetPadCards, forgetPadCardsForSlugs } from '../../lib/padLinkCards'
import {
  findSlugHolder,
  isReservedRenameSlug,
  lockDocumentSlugs,
  MAX_DOCUMENT_SLUG_ALIASES,
  normalizeSlug,
  validateCustomSlug
} from '../../lib/slug'

export type SlugAvailabilityStatus = 'free' | 'own' | 'same' | 'taken' | 'reserved'

export type CheckDocumentSlugResult =
  | { status: 'ok'; name: string; availability: SlugAvailabilityStatus }
  | { status: 'invalid'; message: string }
  | { status: 'not-found' }
  | { status: 'forbidden' }
  | { status: 'document-private' }

export type RenameDocumentSlugResult =
  | { status: 'ok'; slug: string; previousSlug: string }
  | { status: 'invalid'; message: string }
  | { status: 'not-found' }
  | { status: 'forbidden' }
  | { status: 'document-private' }
  | { status: 'slug-reserved' }
  | { status: 'slug-taken' }
  | { status: 'alias-limit' }

const loadOwnedPublicDocument = async (
  db: Pick<PrismaClient, 'documentMetadata'>,
  documentId: string,
  requesterId: string
): Promise<
  | { status: 'ok'; doc: { documentId: string; slug: string } }
  | { status: 'not-found' }
  | { status: 'forbidden' }
  | { status: 'document-private' }
> => {
  const doc = await db.documentMetadata.findUnique({
    where: { documentId },
    select: {
      documentId: true,
      slug: true,
      ownerId: true,
      generalAccess: true,
      isPrivate: true,
      deletedAt: true
    }
  })
  if (!doc || doc.deletedAt) return { status: 'not-found' }
  if (!isDocumentOwner(doc, requesterId)) return { status: 'forbidden' }
  if (resolveGeneralAccess(doc) === 'invite') return { status: 'document-private' }
  return { status: 'ok', doc: { documentId: doc.documentId, slug: doc.slug } }
}

/** Checks custom link name availability for an owned public document. */
export const checkDocumentSlugAvailability = async (
  prisma: PrismaClient,
  documentId: string,
  requesterId: string,
  rawName: string
): Promise<CheckDocumentSlugResult> => {
  if (!documentId || documentId.trim().length === 0) {
    throw new ValidationError('Document ID is required and cannot be empty')
  }

  const checked = validateCustomSlug(rawName)
  if (!checked.ok) return { status: 'invalid', message: checked.message }
  const name = checked.slug

  const loaded = await loadOwnedPublicDocument(prisma, documentId, requesterId)
  if (loaded.status !== 'ok') return loaded
  const { doc } = loaded

  if (isReservedRenameSlug(name)) {
    return { status: 'ok', name, availability: 'reserved' }
  }
  if (doc.slug === name) {
    return { status: 'ok', name, availability: 'same' }
  }

  const holder = await findSlugHolder(prisma, name)
  if (!holder) return { status: 'ok', name, availability: 'free' }
  if (holder.documentId === doc.documentId) {
    return { status: 'ok', name, availability: holder.isAlias ? 'own' : 'same' }
  }
  return { status: 'ok', name, availability: 'taken' }
}

/**
 * Atomically renames a public owned document's link name.
 * Lock order: `doc-access` first (`withDocumentAccessLock`), then `doc-slug` in sorted order
 * (`lockDocumentSlugs`). Supports `A -> B -> A` self-reclaim even at the 20-alias cap.
 */
export const renameDocumentSlug = async (
  prisma: PrismaClient,
  documentId: string,
  requesterId: string,
  rawName: string,
  deps?: { forgetPadCards?: (slug: string) => Promise<void> }
): Promise<RenameDocumentSlugResult> => {
  if (!documentId || documentId.trim().length === 0) {
    throw new ValidationError('Document ID is required and cannot be empty')
  }

  const checked = validateCustomSlug(rawName)
  if (!checked.ok) return { status: 'invalid', message: checked.message }
  const nextSlug = checked.slug

  type TxOutcome =
    | { status: 'ok'; slug: string; previousSlug: string; changed: boolean }
    | Exclude<RenameDocumentSlugResult, { status: 'ok' } | { status: 'invalid' }>

  let outcome: TxOutcome
  try {
    outcome = await withDocumentAccessLock(prisma, documentId, async (tx): Promise<TxOutcome> => {
      const loaded = await loadOwnedPublicDocument(tx, documentId, requesterId)
      if (loaded.status !== 'ok') return loaded
      const { doc } = loaded

      if (isReservedRenameSlug(nextSlug)) return { status: 'slug-reserved' }
      if (doc.slug === nextSlug) {
        return { status: 'ok', slug: doc.slug, previousSlug: doc.slug, changed: false }
      }

      const previousAliasSlug = normalizeSlug(doc.slug) || doc.slug
      await lockDocumentSlugs(tx, [doc.slug, previousAliasSlug, nextSlug])

      const holder = await findSlugHolder(tx, nextSlug)
      if (holder && holder.documentId !== documentId) {
        return { status: 'slug-taken' }
      }
      const isSelfReclaim = holder?.isAlias === true && holder.documentId === documentId

      if (isSelfReclaim) {
        await tx.documentSlugAlias.delete({ where: { slug: nextSlug } })
      } else {
        const aliasCount = await tx.documentSlugAlias.count({ where: { documentId } })
        if (aliasCount >= MAX_DOCUMENT_SLUG_ALIASES) {
          return { status: 'alias-limit' }
        }
      }

      await tx.documentMetadata.update({
        where: { documentId },
        data: { slug: nextSlug }
      })

      if (previousAliasSlug !== nextSlug) {
        const aliasCollision =
          previousAliasSlug !== doc.slug ? await findSlugHolder(tx, previousAliasSlug) : null
        if (!aliasCollision) {
          await tx.documentSlugAlias.create({
            data: { slug: previousAliasSlug, documentId }
          })
        }
      }

      return { status: 'ok', slug: nextSlug, previousSlug: doc.slug, changed: true }
    })
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return { status: 'slug-taken' }
    }
    if (error instanceof AppError) throw error
    documentsServiceLogger.error({ err: error, documentId }, 'Error renaming document slug')
    throw handlePrismaError(error)
  }

  if (outcome.status !== 'ok') return outcome
  if (outcome.changed) {
    void forgetPadCardsForSlugs(
      [outcome.previousSlug, outcome.slug],
      deps?.forgetPadCards ?? forgetPadCards
    )
    documentsServiceLogger.info(
      { documentId, previousSlug: outcome.previousSlug, slug: outcome.slug },
      'Document slug renamed'
    )
  }
  return { status: 'ok', slug: outcome.slug, previousSlug: outcome.previousSlug }
}
