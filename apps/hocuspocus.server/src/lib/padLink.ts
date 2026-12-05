/**
 * The server's one way to build a pad link, resolve content-change audience, and
 * build `notify_document_content_change` RPC payloads. Imports no Redis and no
 * database client at runtime, so unit tests and pure builders load it with zero infra.
 */
import { type PadTarget, padUrlCore } from '@docs.plus/pad-url'

import type { PrismaClient } from '../generated/prisma/client'
import { isUuid } from './uuid'

/** Live document metadata the audience rule reads, and nothing more. */
export interface ContentChangeMetadata {
  deletedAt: Date | null
  isPrivate: boolean
  ownerId: string | null
}

export type ContentChangeAudience =
  | { kind: 'none'; reason: 'tombstoned' | 'private-no-owner' }
  | { kind: 'owner'; onlyUser: string }
  | { kind: 'all' }

/**
 * A tombstone outranks ownership, so a trashed document reaches nobody. A purge
 * leaves no metadata row at all, so it never reaches this rule.
 */
export function resolveContentChangeAudience(meta: ContentChangeMetadata): ContentChangeAudience {
  if (meta.deletedAt) return { kind: 'none', reason: 'tombstoned' }
  if (!meta.isPrivate) return { kind: 'all' }
  if (!meta.ownerId) return { kind: 'none', reason: 'private-no-owner' }
  return { kind: 'owner', onlyUser: meta.ownerId }
}

/** `p_editor_ids` and `p_occupant_ids` are uuid[], and one malformed entry raises 22P02 for the whole call. */
const uniqueValidUuids = (values: Iterable<string | null | undefined>): string[] => {
  const valid = new Set<string>()
  for (const id of values) {
    if (isUuid(id)) valid.add(id)
  }
  return [...valid]
}

export interface ContentChangeRpcInput {
  documentId: string
  slug: string
  appUrl: string
  audience: Exclude<ContentChangeAudience, { kind: 'none' }>
  contributors?: string[] | null
  actorId: string | null
  occupantUserIds: string[]
}

export interface ContentChangeRpcParams {
  p_document_id: string
  p_editor_ids: string[]
  p_only_user: string | null
  p_actor_id: string | null
  p_action_url: string
  p_occupant_ids: string[]
}

/**
 * Pure builder for the 6-arg `notify_document_content_change` RPC payload.
 * Keeps confirmed editors (`p_editor_ids`, eligible for `follow_state = 'none' -> 'following'`
 * promotion + self-suppression) strictly separate from passive reading occupants
 * (`p_occupant_ids`, suppressed only, never promoted).
 */
export function buildContentChangeRpcParams(input: ContentChangeRpcInput): ContentChangeRpcParams {
  const actorId = isUuid(input.actorId) ? input.actorId : null
  const editorIds = uniqueValidUuids([...(input.contributors ?? []), actorId])
  const occupantIds = uniqueValidUuids(input.occupantUserIds)

  return {
    p_document_id: input.documentId,
    p_editor_ids: editorIds,
    p_only_user: input.audience.kind === 'owner' ? input.audience.onlyUser : null,
    p_actor_id: actorId,
    // Dormant in the digest: `compile_digest_emails` never selects it. The
    // push trigger does copy it into the push payload, and content_change
    // push is opt-in and off by default.
    p_action_url: `${padLink(input.slug, { kind: 'document' }, input.appUrl)}#history?compare=since`,
    p_occupant_ids: occupantIds
  }
}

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
  prisma: Pick<PrismaClient, 'documentMetadata'>,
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
