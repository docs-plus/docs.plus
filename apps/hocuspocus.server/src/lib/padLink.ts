/**
 * Builds pad links, resolves content-change audience, and builds
 * `notify_document_content_change` RPC payloads with zero runtime infra imports.
 */
import { type PadTarget, padUrlCore } from '@docs.plus/pad-url'

import type { PrismaClient } from '../generated/prisma/client'
import {
  activeGrantRole,
  type DocumentRole,
  type GeneralAccess,
  resolveDocumentAccess,
  resolveGeneralAccess
} from './documentAccess'
import { isUuid } from './uuid'

export interface PadLinkGrant {
  userId: string
  role?: DocumentRole
  revokedAt?: Date | null
  expiresAt?: Date | null
}

/** Live document metadata and active grants read by the audience and openability gates. */
export interface ContentChangeMetadata {
  deletedAt: Date | null
  generalAccess?: GeneralAccess | null
  isPrivate: boolean
  ownerId: string | null
  grants?: ReadonlyArray<PadLinkGrant>
}

export type ContentChangeAudience =
  | { kind: 'none'; reason: 'tombstoned' | 'private-no-owner' }
  | { kind: 'owner'; onlyUser: string }
  | { kind: 'granted' }
  | { kind: 'all' }

const hasActiveGrant = (grants: ReadonlyArray<PadLinkGrant> | undefined, now: Date): boolean =>
  Boolean(
    grants?.some(
      (grant) =>
        activeGrantRole(
          { role: grant.role ?? 'view', revokedAt: grant.revokedAt, expiresAt: grant.expiresAt },
          now
        ) !== null
    )
  )

/**
 * Decides who can receive a content-change alert. Tombstones outrank everything;
 * Invite only documents with grants fan out through SQL `can_open_document`.
 */
export function resolveContentChangeAudience(
  meta: ContentChangeMetadata,
  now: Date = new Date()
): ContentChangeAudience {
  if (meta.deletedAt) return { kind: 'none', reason: 'tombstoned' }
  const generalAccess = resolveGeneralAccess({
    generalAccess: meta.generalAccess,
    isPrivate: meta.isPrivate,
    readOnly: false
  })
  if (generalAccess !== 'invite') return { kind: 'all' }

  if (hasActiveGrant(meta.grants, now)) return { kind: 'granted' }
  if (!meta.ownerId) return { kind: 'none', reason: 'private-no-owner' }
  return { kind: 'owner', onlyUser: meta.ownerId }
}

/** `p_editor_ids` and `p_occupant_ids` are uuid[]; one malformed entry raises 22P02. */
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
 * Builds the 6-arg `notify_document_content_change` RPC payload.
 * Keeps editors separate from passive occupants so viewers never auto-follow.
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
    p_action_url: `${padLink(input.slug, { kind: 'document' }, input.appUrl)}#history?compare=since`,
    p_occupant_ids: occupantIds
  }
}

/** Formats a pad link, prefixed with `appUrl` when given. */
export function padLink(slug: string, target: PadTarget, appUrl = ''): string {
  return `${appUrl}${padUrlCore.format(target, { slug }, 'path')}`
}

/** The columns a link needs: slug, display metadata, access state, and active grants. */
export interface PadLinkRow extends ContentChangeMetadata {
  documentId: string
  slug: string
  title: string | null
  cardData?: unknown
  headBytes?: number
}

export interface ReadPadLinkRowsOptions {
  /** Include `cardData` and `headBytes` (default `true`). Pass `false` when only access/slug matter. */
  includeCardData?: boolean
}

/** One batched read by exact-case documentId, including active collaborator grants. */
export function readPadLinkRows(
  prisma: Pick<PrismaClient, 'documentMetadata'>,
  documentIds: string[],
  options: ReadPadLinkRowsOptions = {}
): Promise<PadLinkRow[]> {
  if (documentIds.length === 0) return Promise.resolve([])
  const now = new Date()
  const includeCardData = options.includeCardData ?? true
  return prisma.documentMetadata.findMany({
    where: { documentId: { in: documentIds } },
    select: {
      documentId: true,
      slug: true,
      title: true,
      ...(includeCardData ? { cardData: true, headBytes: true } : {}),
      generalAccess: true,
      isPrivate: true,
      ownerId: true,
      deletedAt: true,
      grants: {
        where: {
          revokedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
        },
        select: { userId: true, role: true, revokedAt: true, expiresAt: true }
      }
    }
  })
}

/** Null when the reader cannot open the pad: missing, trashed, or ungranted Invite only. */
export function openableSlug(
  row: PadLinkRow | null | undefined,
  readerId: string,
  now: Date = new Date()
): string | null {
  if (!row) return null
  const matching = row.grants?.find((grant) => grant.userId === readerId)
  const grantRecord = matching
    ? {
        role: matching.role ?? ('view' as const),
        revokedAt: matching.revokedAt ?? null,
        expiresAt: matching.expiresAt ?? null
      }
    : null
  const access = resolveDocumentAccess(
    {
      generalAccess: row.generalAccess,
      isPrivate: row.isPrivate,
      readOnly: false,
      ownerId: row.ownerId,
      deletedAt: row.deletedAt
    },
    { userId: readerId },
    grantRecord,
    { now }
  )
  return access.status === 'allow' ? row.slug : null
}
