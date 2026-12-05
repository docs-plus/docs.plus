import type { SupabaseClient } from '@supabase/supabase-js'

import type { PrismaClient } from '../../generated/prisma/client'
import { type DocumentAccessEvent, publishDocumentAccessEvent } from '../../lib/accessRealtime'
import { resolveSlugDocumentId } from '../../lib/documentId'
import { documentsServiceLogger as purgeLogger } from '../../lib/logger'
import { forgetPadCards } from '../../lib/padLinkCards'
import { deleteDocumentMedia } from './media.service'

// `permanent` deletes the row whether or not it is tombstoned, so it must be spelled
// out. An optional cutoff would make an unguarded hard delete the arm a caller reaches
// by forgetting a field. Callers that pass it have already gated (owner plus
// soft-deleted, or admin slug confirmation).
export type PurgeScope = { retention: Date } | { permanent: true }

export interface PurgeDocumentOptions {
  documentId: string
  slug: string
  scope: PurgeScope
  /** Override access-event publishing (e.g. no-op when local Redis is stopped during seeding). */
  publishAccessEvent?: (event: DocumentAccessEvent) => Promise<void>
}

// Contract order: Supabase RPC (chat media, analytics, workspace cascade), then
// editor media (a store the RPC cannot reach). Then the seal, then the driver row
// LAST. Accepted failure: an RPC that lands before a throw leaves the doc hollow
// but live and openable, and the caller retries.
export async function purgeDocumentFootprint(
  prisma: PrismaClient,
  supabase: SupabaseClient | null,
  { documentId, slug, scope, publishAccessEvent }: PurgeDocumentOptions
): Promise<{ purged: number }> {
  if (!documentId) return { purged: 0 }
  if (!supabase) throw new Error('Supabase service-role client unavailable')

  // A retention scope is asserted here as well as on the row delete below, because
  // the RPC and the media delete run first and neither can be undone. This is a
  // check, not a lock: a Restore landing after this read still loses its chat,
  // analytics and editor media, and the row delete then matches nothing.
  if ('retention' in scope) {
    const current = await prisma.documentMetadata.findUnique({
      where: { documentId },
      select: { deletedAt: true }
    })
    if (!current?.deletedAt || current.deletedAt >= scope.retention) {
      purgeLogger.warn({ documentId, slug }, 'Purge refused — document is no longer past retention')
      return { purged: 0 }
    }
  }

  const { error } = await supabase.rpc('purge_document_footprint', {
    p_document_id: documentId,
    p_slug: slug
  })
  if (error) throw new Error(`Footprint purge RPC failed: ${error.message}`)

  await deleteDocumentMedia(documentId)

  // Seal after the steps that can throw, still before the row delete. Earlier and
  // a failed purge closes a room that survives — the client's deleted arm calls
  // stopReconnect, so nobody comes back. Later and the close-time flush re-creates
  // the row this is about to remove.
  const publishEvent = publishAccessEvent ?? publishDocumentAccessEvent
  await publishEvent({
    documentId,
    deleted: true,
    purged: true,
    ownerId: null,
    timestamp: new Date().toISOString()
  })

  // Row delete, tombstone and epoch bump share a transaction, because the delete frees
  // the slug. A draft opened in the gap would derive this document's id, and let a
  // stale IndexedDB mirror sync the erased content back.
  const count = await prisma.$transaction(
    async (tx) => {
      const { count } = await tx.documentMetadata.deleteMany({
        where: {
          documentId,
          deletedAt: 'retention' in scope ? { not: null, lt: scope.retention } : undefined
        }
      })
      if (count === 0) return 0

      // Above the derived-id check on purpose: a random-id document takes the warn
      // return below, and it is just as resurrectable by a client already holding the
      // id. The epoch only guards a re-derivation from the slug. `update: {}` keeps the
      // first purge's timestamp instead of failing the transaction on a repeat.
      await tx.documentPurgeTombstone.upsert({
        where: { documentId },
        create: { documentId },
        update: {}
      })

      // One key for the read, the derivation and the bump. `updateDocument` and the store
      // worker can both persist an un-normalized slug, and `resolveDraftDocumentId` reads
      // the epoch normalized. Keying the bump off the raw slug lands it where nothing
      // reads it, and the next visitor re-derives the erased id.
      const {
        slug: key,
        epoch: current,
        documentId: derivedId
      } = await resolveSlugDocumentId(tx, slug)

      // Detects only: a non-derived id means the base slug stays unbumped, so this
      // warns, it does not repair.
      if (derivedId !== documentId) {
        purgeLogger.warn(
          { documentId, slug },
          'Purged document id is not derived from its slug; epoch not bumped'
        )
        return count
      }

      await tx.documentSlugEpoch.upsert({
        where: { slug: key },
        create: { slug: key, epoch: current + 1 },
        update: { epoch: { increment: 1 } }
      })
      return count
    },
    // The reaper is hourly and background, so both bounds favour finishing over failing
    // fast — the opposite of the save path's. Prisma's 2s/5s defaults are a deadline the
    // bare deleteMany never had, and the worst live document is 23 MB across 18 cascading
    // version rows. A P2028 re-runs an already-erased footprint into the same wall.
    { maxWait: 10_000, timeout: 30_000 }
  )
  // An admin purge erases a live pad, and the freed slug may name a new one.
  if (count > 0) void forgetPadCards(slug)
  return { purged: count }
}
