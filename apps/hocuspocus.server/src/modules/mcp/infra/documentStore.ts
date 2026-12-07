import { isReservedSlug } from '@docs.plus/pad-url'

import type { PrismaClient } from '../../../generated/prisma/client'
import { sendNewDocumentNotification } from '../../../lib/email/newDocumentEmail'
import { emailLogger } from '../../../lib/logger'
import { normalizeSlug } from '../../../lib/slug'
import {
  createDocumentWithContent,
  type WriteAccessMirror
} from '../../document-content/infra/contentStore'
import type { ApplyActor, CreateOutcome, TiptapDocJson } from '../../document-content/types'
import type { DocumentListing, DocumentRecord } from '../types'

/** Lean on purpose: `getDocumentBySlug` adds a Supabase profile call per read. */
export const findDocumentBySlug = (
  prisma: PrismaClient,
  slug: string
): Promise<DocumentRecord | null> =>
  prisma.documentMetadata.findUnique({
    where: { slug: normalizeSlug(slug) },
    select: {
      documentId: true,
      slug: true,
      generalAccess: true,
      agentAccessPolicy: true,
      isPrivate: true,
      readOnly: true,
      ownerId: true,
      deletedAt: true
    }
  })

// Prisma sends `contains` to ILIKE unescaped, so a bare `%` matched every row.
const escapeLike = (text: string): string => text.replace(/[\\%_]/g, (char) => `\\${char}`)

/**
 * `mine` lists live AI-enabled documents the caller owns or holds an active `DocumentGrant` on
 * (including Invite only); `public` lists anyone's non-Invite-only AI-enabled documents.
 */
export const listDocuments = (
  prisma: PrismaClient,
  args: {
    scope: 'mine' | 'public'
    callerId: string
    isAnonymous?: boolean
    query?: string
    limit: number
    now?: Date
  }
): Promise<DocumentListing[]> => {
  if (args.scope === 'mine' && args.isAnonymous) return Promise.resolve([])
  const now = args.now ?? new Date()
  const scopeWhere =
    args.scope === 'mine'
      ? {
          OR: [
            { ownerId: args.callerId },
            {
              grants: {
                some: {
                  userId: args.callerId,
                  revokedAt: null,
                  OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
                }
              }
            }
          ]
        }
      : { generalAccess: { not: 'invite' as const } }

  return prisma.documentMetadata.findMany({
    where: {
      deletedAt: null,
      agentAccessPolicy: { not: 'disabled' },
      ...scopeWhere,
      ...(args.query
        ? { title: { contains: escapeLike(args.query), mode: 'insensitive' as const } }
        : {})
    },
    select: {
      slug: true,
      title: true,
      updatedAt: true,
      generalAccess: true,
      isPrivate: true,
      readOnly: true,
      ownerId: true
    },
    orderBy: { updatedAt: 'desc' },
    take: args.limit
  })
}

// slugify spells most scripts in Latin letters, but a Japanese title becomes ''.
const FALLBACK_SLUG = 'untitled'
// A document on a reserved slug would have no working link; the webapp refuses it too.
const baseSlug = (title: string): string => {
  const slug = normalizeSlug(title) || FALLBACK_SLUG
  return isReservedSlug(slug) ? `${slug}-document` : slug
}

/** Not `documentsService.createDocument`: slugs are global, so its 409 would fail a common title. */
export const createOwnedDocument = async (
  prisma: PrismaClient,
  {
    title,
    content,
    actor,
    isPrivate = false,
    writeAccessMirror
  }: {
    title: string
    content: TiptapDocJson
    actor: ApplyActor
    isPrivate?: boolean
    writeAccessMirror?: WriteAccessMirror
  }
): Promise<CreateOutcome> => {
  const outcome = await createDocumentWithContent(prisma, {
    slug: baseSlug(title),
    title,
    content,
    ownerId: actor.sub,
    email: actor.email ?? null,
    isPrivate,
    actor,
    uniqueSlug: true,
    writeAccessMirror
  })
  if (outcome.status === 'created') {
    const { documentId, slug, createdAt } = outcome.document
    // Version 1 already exists, so the worker's first-save notice never fires for it.
    setImmediate(() => {
      sendNewDocumentNotification({
        documentId,
        documentName: title,
        slug,
        creatorId: actor.sub,
        creatorEmail: actor.email,
        createdAt
      }).catch((err) => {
        emailLogger.error({ err, documentId }, 'Failed to send new document notification email')
      })
    })
  }
  return outcome
}
