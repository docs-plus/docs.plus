import ShortUniqueId from 'short-unique-id'
import slugify from 'slugify'
import * as Y from 'yjs'

import type { PrismaClient } from '../../../generated/prisma/client'
import { writeDocumentAccessMirror } from '../../../lib/documentAccessMirror'
import { PUBLIC_METADATA_SELECT } from '../../../lib/documentMetadataSelect'
import { AppError, handlePrismaError, ValidationError } from '../../../lib/errors'
import { upsertDocumentEditors } from '../../../lib/persistSnapshot'
import { withUniqueSlug } from '../../../lib/slug'
import { isUuid } from '../../../lib/uuid'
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
  const newSlug = slugify(params.slug.toLowerCase(), { lower: true, strict: true })
  const isPrivate = Boolean(params.isPrivate)
  const generalAccess = isPrivate ? ('invite' as const) : ('edit' as const)

  const write = (slug: string) =>
    prisma.$transaction(async (tx) => {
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
      const versionRow = await tx.documents.create({
        data: {
          documentId,
          version: 1,
          data,
          commitMessage: '',
          trigger: params.actor ? 'mcp' : 'api',
          triggeredBy: params.actor?.sub ?? null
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

    // Owned public docs mirror best-effort; missing rows default to public edit in RLS.
    if (!isPrivate && params.ownerId) {
      try {
        await writeAccessMirror({
          documentId,
          generalAccess: 'edit',
          isPrivate: false,
          ownerId: params.ownerId,
          isDeleted: false
        })
      } catch {
        // Missing mirror rows have identical RLS semantics to live public edit.
      }
    }

    return { status: 'created', document }
  } catch (error) {
    if (error instanceof AppError) throw error
    throw handlePrismaError(error)
  }
}
