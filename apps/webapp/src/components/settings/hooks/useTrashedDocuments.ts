import { restApiRequest } from '@services/restApi'
import { useInfiniteQuery } from '@tanstack/react-query'

import { makeTrashKey } from '../documentsQueryKey'
import type { DocumentsPage } from '../types'
import { nextDocumentsOffset } from '../utils/documentsPageCache'

const TRASH_PAGE_SIZE = 20

// `deleted=true` auto-scopes to the token subject server-side (never a client ownerId);
// rows come back ordered deletedAt desc with deletedAt populated.
async function fetchTrashPage(offset: number): Promise<DocumentsPage> {
  const params = new URLSearchParams({
    limit: String(TRASH_PAGE_SIZE),
    offset: String(offset),
    deleted: 'true'
  })

  return restApiRequest<DocumentsPage>(`/documents?${params}`, {
    envelope: 'data',
    fallbackError: (status) => `Failed to fetch trash: ${status}`
  })
}

/**
 * The owner's soft-deleted documents, paginated. Documents reads its total for the Trash
 * entry. `refetchOnMount: 'always'` keeps it fresh when Trash opens, so a doc just deleted
 * from the live list is sure to appear, not a stale (possibly empty) cache.
 */
export function useTrashedDocuments(userId: string | undefined) {
  return useInfiniteQuery({
    queryKey: makeTrashKey(userId ?? ''),
    enabled: !!userId,
    refetchOnMount: 'always',
    // The page param is a row offset, not a page index — see nextDocumentsOffset.
    initialPageParam: 0,
    queryFn: ({ pageParam }) => fetchTrashPage(pageParam),
    getNextPageParam: (lastPage, allPages) => nextDocumentsOffset(allPages, lastPage.total)
  })
}
