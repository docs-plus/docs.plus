import {
  documentFavoriteKey,
  makeTrashKey,
  ownerDocumentsPrefix
} from '@components/settings/documentsQueryKey'
import {
  insertDocumentAtSlot,
  type Pages,
  patchDocumentInPages,
  removeDocumentFromPages,
  removeDocumentsFromPages,
  setFavoriteInPages
} from '@components/settings/utils/documentsPageCache'
import type { QueryClient, QueryKey } from '@tanstack/react-query'

import type { DocumentsCache, OwnerDocumentsCache, Rollback, TrashCache } from './types'

/**
 * Pure QueryClient cache adapter for paginated document lists under `prefix`.
 * Kept zero-React, zero-Supabase, and zero-export so both imperative operations
 * and React hooks share one implementation without pulling transport into `/`.
 *
 * Writes every list under `prefix`: one per scope, search and sort. Owned and All share
 * rows, so a write to one list alone would leave the other stale. A remove or a patch keeps
 * each list a server prefix, so no list refetches and none can race the pending write.
 */
export function createDocumentPagesCache(
  queryClient: QueryClient,
  prefix: QueryKey
): DocumentsCache {
  const filter = { queryKey: prefix }

  const readAll = () =>
    queryClient
      .getQueriesData<Pages>(filter)
      .filter((entry): entry is [QueryKey, Pages] => entry[1] !== undefined)

  const restore =
    (snapshots: [QueryKey, Pages][]): Rollback =>
    () =>
      snapshots.forEach(([key, pages]) => queryClient.setQueryData(key, pages))

  // Cancel first: a refetch already in flight lands after the patch and reverts it.
  // Only a list that holds rows: cancelling a first fetch (Home's next pick) reverts it
  // to idle with no data, and it never fetches again.
  const cancelLoaded = () =>
    queryClient.cancelQueries({ ...filter, predicate: (q) => q.state.data !== undefined })

  const edit = async (change: (pages: Pages) => Pages): Promise<Rollback | null> => {
    await cancelLoaded()
    const snapshots = readAll()
    if (snapshots.length === 0) return null
    for (const [key, pages] of snapshots) queryClient.setQueryData(key, change(pages))
    return restore(snapshots)
  }

  return {
    async removeDocument(documentId) {
      await cancelLoaded()
      const snapshots = readAll()
      const outcomes = snapshots.flatMap(([key, pages]) => {
        const outcome = removeDocumentFromPages(pages, documentId)
        return outcome ? [{ key, ...outcome }] : []
      })
      if (outcomes.length === 0) return null
      for (const { key, pages } of outcomes) queryClient.setQueryData(key, pages)
      return {
        removed: outcomes[0].removed,
        rollback: restore(snapshots),
        // Each list puts the row back at its own slot.
        reinsert: () => {
          for (const { key, removed, slot } of outcomes) {
            const live = queryClient.getQueryData<Pages>(key)
            if (live) queryClient.setQueryData(key, insertDocumentAtSlot(live, removed, slot))
          }
        }
      }
    },
    removeDocuments: (documentIds) => edit((pages) => removeDocumentsFromPages(pages, documentIds)),
    patchDocument: (documentId, fields) =>
      edit((pages) => patchDocumentInPages(pages, documentId, fields)),
    setFavorite: (documentId, isFavorite) =>
      edit((pages) => setFavoriteInPages(pages, documentId, isFavorite)),
    invalidate() {
      // Refetch, never patch inserts: a copy has no `lastOpenedAt`, so under `lastOpenedAt_desc`
      // the server sorts it last, past the loaded window.
      void queryClient.invalidateQueries(filter)
    }
  }
}

/** Cache controller for a user's live documents lists and direct per-document favorite key. */
export function createOwnerDocumentsCache(
  queryClient: QueryClient,
  userId: string
): OwnerDocumentsCache {
  const pages = createDocumentPagesCache(queryClient, ownerDocumentsPrefix(userId))

  return {
    ...pages,
    async applyFavorite(documentId, isFavorite) {
      const key = documentFavoriteKey(userId, documentId)
      const previousDirect = queryClient.getQueryData<boolean>(key)
      queryClient.setQueryData(key, isFavorite)
      const rollbackPages = await pages.setFavorite(documentId, isFavorite)

      return () => {
        if (previousDirect !== undefined) {
          queryClient.setQueryData(key, previousDirect)
        } else {
          queryClient.removeQueries({ queryKey: key, exact: true })
        }
        rollbackPages?.()
      }
    },
    setDirectFavorite(documentId, isFavorite) {
      queryClient.setQueryData(documentFavoriteKey(userId, documentId), isFavorite)
    }
  }
}

/** Cache controller for a user's Trash list plus owner-list resync on restore. */
export function createTrashCache(queryClient: QueryClient, userId: string): TrashCache {
  const trashKey = makeTrashKey(userId)
  const pages = createDocumentPagesCache(queryClient, trashKey)

  return {
    ...pages,
    resync: () => queryClient.invalidateQueries({ queryKey: trashKey }),
    resyncOwnerList: () => {
      void queryClient.invalidateQueries({ queryKey: ownerDocumentsPrefix(userId) })
    }
  }
}
