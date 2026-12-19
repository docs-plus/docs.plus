import ShortUniqueId from 'short-unique-id'
import * as Y from 'yjs'

import type { PrismaClient } from '../../../generated/prisma/client'
import {
  mirrorOwnedDocumentAccessBestEffort,
  writeDocumentAccessMirror
} from '../../../lib/documentAccessMirror'
import { PUBLIC_METADATA_SELECT } from '../../../lib/documentMetadataSelect'
import { AppError, ConflictError, handlePrismaError, ValidationError } from '../../../lib/errors'
import { upsertDocumentEditors } from '../../../lib/persistSnapshot'
import {
  claimUniqueSlugInTx,
  isReservedRenameSlug,
  normalizeCreateSlug,
  normalizeSlug,
  SlugHeldError,
  withUniqueSlug
} from '../../../lib/slug'
import { isUuid } from '../../../lib/uuid'
import { resolveActorViaApp } from '../../../lib/versionAttribution'
import { encodeContent } from '../domain/encodeContent'
import type { ApplyActor, CreateOutcome, TiptapDocJson } from '../types'

export type WriteAccessMirror = typeof writeDocumentAccessMirror

export interface DocumentContentMeta {
  documentId: string
  slug: string
  ownerId: string | null
  email: string | null
  deletedAt: Date | null
}

export const findDocumentMeta = (
  prisma: PrismaClient,
  documentId: string
): Promise<DocumentContentMeta | null> =>
  prisma.documentMetadata.findUnique({
    where: { documentId },
    select: { documentId: true, slug: true, ownerId: true, email: true, deletedAt: true }
  })

/**
 * The persisted head. Strictly `version: 'desc'` — it is served by the
 * (documentId, version) unique index, while `id DESC` has none and scans.
 */
export const findHeadRow = (
  prisma: PrismaClient,
  documentId: string
): Promise<{ data: Uint8Array; version: number } | null> =>
  prisma.documents.findFirst({
    where: { documentId },
    orderBy: { version: 'desc' },
    select: { data: true, version: true }
  })

/** Head version only, 0 when no row exists. The commit wait compares against it. */
export const findHeadVersion = async (
  prisma: PrismaClient,
  documentId: string
): Promise<number> => {
  const row = await prisma.documents.findFirst({
    where: { documentId },
    orderBy: { version: 'desc' },
    select: { version: true }
  })
  return row?.version ?? 0
}

/** Null until a row newer than `version` exists, so an idle poll carries no bytes. */
export const findHeadRowAfter = (
  prisma: PrismaClient,
  documentId: string,
  version: number
): Promise<{ data: Uint8Array; version: number } | null> =>
  prisma.documents.findFirst({
    where: { documentId, version: { gt: version } },
    orderBy: { version: 'desc' },
    select: { data: true, version: true }
  })

export interface CreateWithContentParams {
  slug: string
  title?: string
  description?: string
  keywords?: string[]
  content: TiptapDocJson
  ownerId?: string | null
  email?: string | null
  /** Only an owned document may start Invite only. */
  isPrivate?: boolean
  /** The person an MCP create acts for. Absent on REST, which names nobody. */
  actor?: ApplyActor
  /** Retry a taken slug with a suffix instead of failing with 409. */
  uniqueSlug?: boolean
  /** Injectable access-mirror writer (defaults to `writeDocumentAccessMirror`). */
  writeAccessMirror?: WriteAccessMirror
}

/**
 * Create a document and its version 1 in one transaction. Encoding runs first so
 * an invalid payload writes zero rows. Invite only writes the access mirror first.
 */
export const createDocumentWithContent = async (
  prisma: PrismaClient,
  params: CreateWithContentParams
): Promise<CreateOutcome> => {
  const writeAccessMirror = params.writeAccessMirror ?? writeDocumentAccessMirror
  if (params.isPrivate && !params.ownerId) {
    throw new ValidationError('Private documents require an owner')
  }

  // Minted before the encode, so the encode can refuse it as a heading id.
  const documentId = new ShortUniqueId().stamp(19)
  const encoded = encodeContent(params.content, { requireTitleHeading: true, documentId })
  if (!encoded.ok) return { status: 'invalid-content', detail: encoded.detail }

  const data = Buffer.from(Y.encodeStateAsUpdate(encoded.scratch))
  const newSlug = params.uniqueSlug
    ? normalizeCreateSlug(params.slug, documentId)
    : normalizeSlug(params.slug)
  if (!params.uniqueSlug) {
    if (!newSlug) throw new ValidationError('Slug is required and cannot be empty')
    if (isReservedRenameSlug(newSlug)) throw new ConflictError('This link name is reserved')
  }
  const isPrivate = Boolean(params.isPrivate)
  const generalAccess = isPrivate ? ('invite' as const) : ('edit' as const)

  const write = (slug: string) =>
    prisma.$transaction(async (tx) => {
      try {
        await claimUniqueSlugInTx(tx, slug, documentId)
      } catch (err) {
        if (!params.uniqueSlug && err instanceof SlugHeldError) {
          throw new ConflictError('A document with this slug already exists')
        }
        throw err
      }
      const metadata = await tx.documentMetadata.create({
        data: {
          documentId,
          slug,
          title: params.title || slug,
          description: params.description || slug,
          keywords: params.keywords?.length ? params.keywords.join(', ') : '',
          ownerId: params.ownerId ?? null,
          email: params.email ?? null,
          generalAccess,
          isPrivate,
          readOnly: false
        },
        select: PUBLIC_METADATA_SELECT
      })
      // Same attribution rule as the apply route in http/controller.ts.
      const viaApp = resolveActorViaApp(params.actor)
      const versionRow = await tx.documents.create({
        data: {
          documentId,
          version: 1,
          data,
          commitMessage: '',
          trigger: params.actor ? 'mcp' : 'api',
          triggeredBy: params.actor?.sub ?? null,
          viaApp
        },
        select: { createdAt: true }
      })
      const creatorId = params.actor?.sub ?? params.ownerId
      if (isUuid(creatorId)) {
        await upsertDocumentEditors(
          tx,
          documentId,
          [creatorId],
          versionRow?.createdAt ?? metadata.createdAt ?? new Date()
        )
      }
      return metadata
    })

  try {
    // Fail closed: write the access mirror before Postgres, so a 503 leaves no document.
    if (isPrivate) {
      await writeAccessMirror({
        documentId,
        generalAccess: 'invite',
        isPrivate: true,
        ownerId: params.ownerId ?? null,
        isDeleted: false
      })
    }

    const document = params.uniqueSlug ? await withUniqueSlug(newSlug, write) : await write(newSlug)

    if (!isPrivate && params.ownerId) {
      await mirrorOwnedDocumentAccessBestEffort({
        documentId,
        ownerId: params.ownerId,
        writeMirror: writeAccessMirror
      })
    }

    return { status: 'created', document }
  } catch (error) {
    if (error instanceof AppError) throw error
    throw handlePrismaError(error)
  }
}
