/**
 * The server's one way to build a pad link: the shared Pad URL format, keyed on the pad slug.
 * It imports no Redis and no database client, so a unit test loads it with no infrastructure.
 */
import { type PadTarget, padUrlCore } from '@docs.plus/pad-url'

import type { PrismaClient } from '../generated/prisma/client'
import { type ContentChangeMetadata, resolveContentChangeAudience } from './contentChangeAudience'

/**
 * Prefixing `appUrl` to the path keeps any path inside `APP_URL`. With no `appUrl` the
 * link is relative, so the push service worker resolves it against its own scope.
 */
export function padLink(slug: string, target: PadTarget, appUrl = ''): string {
  return `${appUrl}${padUrlCore.format(target, { slug }, 'path')}`
}

/** The columns a link needs: the slug, display metadata, and the audience fields. */
export interface PadLinkRow extends ContentChangeMetadata {
  documentId: string
  slug: string
  title: string | null
  cardData?: unknown
  headBytes?: number
}

/** One batched read by documentId, in exact case. A missing id has no row. */
export function readPadLinkRows(
  prisma: PrismaClient,
  documentIds: string[]
): Promise<PadLinkRow[]> {
  if (documentIds.length === 0) return Promise.resolve([])
  return prisma.documentMetadata.findMany({
    where: { documentId: { in: documentIds } },
    select: {
      documentId: true,
      slug: true,
      title: true,
      cardData: true,
      headBytes: true,
      isPrivate: true,
      ownerId: true,
      deletedAt: true
    }
  })
}

/** Null when the reader cannot open the pad: no row, trashed, or Private to someone else. */
export function openableSlug(row: PadLinkRow | null | undefined, readerId: string): string | null {
  if (!row) return null
  const audience = resolveContentChangeAudience(row)
  const mayOpen =
    audience.kind === 'all' || (audience.kind === 'owner' && audience.onlyUser === readerId)
  return mayOpen ? row.slug : null
}
