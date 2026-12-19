import { isReservedSlug } from '@docs.plus/pad-url'
import slugify from 'slugify'

import { Prisma } from '../generated/prisma/client'
import { uniqueViolationFields } from './errors'

export const MIN_CUSTOM_SLUG_LENGTH = 3
export const MAX_CUSTOM_SLUG_LENGTH = 60
export const MAX_DOCUMENT_SLUG_ALIASES = 20
// Matches `workspaces.slug` CHECK (`packages/supabase/scripts/03-0-workspaces.sql:16`).
export const CUSTOM_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/**
 * Server-only rename/create reservations beyond `@docs.plus/pad-url`.
 * NEVER add these to `packages/pad-url/src/reservedSlugs.ts`: live documents
 * already at `/admin`, `/settings`, or `/notifications` would start returning 404.
 */
export const SERVER_RESERVED_RENAME_SLUGS: ReadonlySet<string> = new Set([
  'admin',
  'settings',
  'notifications'
])

/** True when `slug` is reserved by a webapp route or server-only rename reservation. */
export const isReservedRenameSlug = (slug: string): boolean => {
  const lowered = slug.trim().toLowerCase()
  if (!lowered) return false
  return isReservedSlug(lowered) || SERVER_RESERVED_RENAME_SLUGS.has(lowered)
}

/** Suffixes a reserved slug for auto-allocated writers so a title like "Settings" never fails. */
export const avoidReservedSlug = (slug: string): string =>
  isReservedRenameSlug(slug) ? `${slug}-document` : slug

// The one slug normalizer. `deriveDocumentId` consumes its output, so a caller
// that normalizes differently mints an id the purge epoch can never key on.
export const normalizeSlug = (slug: string): string =>
  slugify(slug.toLowerCase(), { lower: true, strict: true })

/** Normalizes a newly created document slug, falling back to `fallbackId` / `'untitled'` and avoiding reserved routes. */
export const normalizeCreateSlug = (
  rawSlug: string | undefined | null,
  fallbackId?: string
): string =>
  avoidReservedSlug(normalizeSlug(rawSlug ?? '') || normalizeSlug(fallbackId ?? '') || 'untitled')

export type CustomSlugValidationResult =
  | { ok: true; slug: string }
  | {
      ok: false
      reason: 'empty' | 'too-short' | 'too-long' | 'invalid-format'
      message: string
    }

/**
 * Validates a user-chosen custom link name: 3..60 lowercase ASCII letters,
 * digits, and single internal hyphens, identical to `normalizeSlug(name)`.
 */
export const validateCustomSlug = (raw: string): CustomSlugValidationResult => {
  const trimmed = raw.trim()
  if (!trimmed) {
    return { ok: false, reason: 'empty', message: 'Link name is required' }
  }
  if (trimmed.length < MIN_CUSTOM_SLUG_LENGTH) {
    return {
      ok: false,
      reason: 'too-short',
      message: `Link name must be at least ${MIN_CUSTOM_SLUG_LENGTH} characters`
    }
  }
  if (trimmed.length > MAX_CUSTOM_SLUG_LENGTH) {
    return {
      ok: false,
      reason: 'too-long',
      message: `Link name must be at most ${MAX_CUSTOM_SLUG_LENGTH} characters`
    }
  }
  if (!CUSTOM_SLUG_PATTERN.test(trimmed) || normalizeSlug(trimmed) !== trimmed) {
    return {
      ok: false,
      reason: 'invalid-format',
      message: 'Link name must use lowercase letters, numbers, and single hyphens'
    }
  }
  return { ok: true, slug: trimmed }
}

/** Thrown inside a `withUniqueSlug` transaction when a current or alias row holds `slug`. */
export class SlugHeldError extends Error {
  readonly slug: string
  constructor(slug: string) {
    super(`Slug "${slug}" is already held`)
    this.name = 'SlugHeldError'
    this.slug = slug
  }
}

export type SlugLockClient = Pick<Prisma.TransactionClient, '$executeRaw'>
export type SlugLookupClient = Pick<
  Prisma.TransactionClient,
  'documentMetadata' | 'documentSlugAlias'
>

export interface SlugHolder {
  documentId: string
  isAlias: boolean
}

/**
 * Acquires transaction-scoped advisory locks for `slugs` in deduplicated code-point order
 * so concurrent `A -> B` and `B -> A` renames or writers never deadlock.
 * Always acquire `doc-access` locks BEFORE calling `lockDocumentSlugs`.
 */
export const lockDocumentSlugs = async (
  tx: SlugLockClient,
  slugs: readonly string[]
): Promise<void> => {
  const ordered = [...new Set(slugs.map((s) => s.trim()).filter(Boolean))].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0
  )
  for (const slug of ordered) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`doc-slug:${slug}`}), 0)`
  }
}

/** Returns the owning `documentId` if `slug` is a current `DocumentMetadata.slug` or a `DocumentSlugAlias`. */
export const findSlugHolder = async (
  client: SlugLookupClient,
  slug: string
): Promise<SlugHolder | null> => {
  const current = await client.documentMetadata.findUnique({
    where: { slug },
    select: { documentId: true }
  })
  if (current) return { documentId: current.documentId, isAlias: false }

  const alias = await client.documentSlugAlias.findUnique({
    where: { slug },
    select: { documentId: true }
  })
  if (alias) return { documentId: alias.documentId, isAlias: true }

  return null
}

/** True when `slug` is held as a current name or old link name by any document. */
export const isSlugHeld = async (client: SlugLookupClient, slug: string): Promise<boolean> =>
  (await findSlugHolder(client, slug)) !== null

/**
 * Acquires the transaction-scoped `doc-slug` advisory lock for `candidateSlug` and verifies
 * no other document owns it as a current slug or alias. Throws `SlugHeldError` on collision
 * so an outer `withUniqueSlug` can retry with a fresh transaction.
 */
export async function claimUniqueSlugInTx(
  tx: SlugLockClient & SlugLookupClient,
  candidateSlug: string,
  ownerDocumentId?: string
): Promise<string> {
  await lockDocumentSlugs(tx, [candidateSlug])
  const holder = await findSlugHolder(tx, candidateSlug)
  if (holder && (!ownerDocumentId || holder.documentId !== ownerDocumentId)) {
    throw new SlugHeldError(candidateSlug)
  }
  return candidateSlug
}

/** Reads all slugs pointing to `documentId` (`currentSlug` plus any `DocumentSlugAlias` rows). */
export async function readDocumentSlugs(
  tx: Pick<Prisma.TransactionClient, 'documentSlugAlias'>,
  documentId: string,
  currentSlug?: string | null
): Promise<string[]> {
  const aliases = await tx.documentSlugAlias.findMany({
    where: { documentId },
    select: { slug: true }
  })
  const unique = new Set<string>()
  if (currentSlug?.trim()) unique.add(currentSlug.trim())
  for (const row of aliases) {
    if (row.slug?.trim()) unique.add(row.slug.trim())
  }
  return [...unique]
}

/**
 * Resolves a document by current `DocumentMetadata.slug`, falling back to `DocumentSlugAlias`.
 * Never rejects reserved slugs so legacy documents at `/admin`, `/settings`, `/notifications` keep opening.
 */
export async function resolveDocumentBySlug<TSelect extends Prisma.DocumentMetadataSelect>(
  prisma: Pick<Prisma.TransactionClient, 'documentMetadata' | 'documentSlugAlias'>,
  rawSlug: string,
  select: TSelect
): Promise<{
  row: Prisma.DocumentMetadataGetPayload<{ select: TSelect }>
  matchedAlias: boolean
} | null> {
  const slug = normalizeSlug(rawSlug)
  if (!slug) return null

  const current = await prisma.documentMetadata.findUnique({
    where: { slug },
    select
  })
  if (current) return { row: current, matchedAlias: false }

  const alias = await prisma.documentSlugAlias.findUnique({
    where: { slug },
    select: { metadata: { select } }
  })
  return alias?.metadata ? { row: alias.metadata, matchedAlias: true } : null
}

/**
 * The normalized slug of the pad a URL opens, as the slug read resolves it. It matches the
 * host, not the origin, because `http://` redirects to the same pad. Null for another host
 * or the root.
 */
export const padSlugOfUrl = (url: string, hosts: ReadonlySet<string>): string | null => {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (!hosts.has(parsed.hostname)) return null
  const segment = parsed.pathname.split('/').find(Boolean)
  if (!segment) return null
  let slug = segment
  try {
    slug = decodeURIComponent(segment)
  } catch {
    // A malformed escape stays raw.
  }
  return normalizeSlug(slug) || null
}

export const uniqueSuffixedSlug = (baseSlug: string): string =>
  `${baseSlug}-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`

// Runs `write` with the base slug, then retries with a uniquified suffix on a
// held-slug check (`SlugHeldError`) or Prisma P2002 slug collision. Shared by
// first-save (queue), draft anchor, duplicate, and MCP create so the collision-retry
// lives in one side-effect-free module. `queue.ts` connects Redis at import, so it
// can't be the home for reusable helpers.
export async function withUniqueSlug<T>(
  baseSlug: string,
  write: (slug: string) => Promise<T>,
  maxRetries = 3
): Promise<T> {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const slug = attempt === 0 ? baseSlug : uniqueSuffixedSlug(baseSlug)
    try {
      return await write(slug)
    } catch (err) {
      if (attempt < maxRetries && err instanceof SlugHeldError) {
        continue
      }
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002' &&
        attempt < maxRetries &&
        uniqueViolationFields(err).some(
          (f) => f === 'slug' || f === 'DocumentMetadata_slug_key' || f === 'DocumentSlugAlias_pkey'
        )
      ) {
        continue
      }
      throw err
    }
  }
  throw new Error(`Failed to create unique slug after ${maxRetries} attempts`)
}
