import { useOptionalQueryClient } from '@hooks/useOptionalQueryClient'
import { restApiRequest } from '@services/restApi'
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'

import { type DocumentsListScope, makeDocumentsKey } from '../documentsQueryKey'
import type { DocumentsPage } from '../types'
import { nextDocumentsOffset } from '../utils/documentsPageCache'

const DOCUMENTS_PAGE_SIZE = 20

async function fetchDocumentsPage(
  offset: number,
  { userId, scope, searchQuery, sortKey }: DocumentsListScope
): Promise<DocumentsPage> {
  // ownerId stays beside scope: an old server ignores scope and answers the owned list.
  const params = new URLSearchParams({
    limit: String(DOCUMENTS_PAGE_SIZE),
    offset: String(offset),
    ownerId: userId,
    scope,
    sort: sortKey
  })
  if (searchQuery) params.set('title', searchQuery)

  // The server reads the joined set from the token, and gates ownerId === token.sub.
  return restApiRequest<DocumentsPage>(`/documents?${params}`, {
    envelope: 'data',
    fallbackError: (status) => `Failed to fetch documents: ${status}`
  })
}

/**
 * Live documents for one scope (`all`, `owned`, `shared`, or `joined`), paged by row offset.
 * Pass the debounced search term so optimistic cache patches match this query key.
 */
export function useOwnerDocuments(
  scope: DocumentsListScope,
  {
    refetchOnWindowFocus,
    keepPrevious = false,
    enabled = true
  }: { refetchOnWindowFocus?: boolean | 'always'; keepPrevious?: boolean; enabled?: boolean } = {}
) {
  const { queryClient, hasProvider } = useOptionalQueryClient()

  return useInfiniteQuery(
    {
      queryKey: makeDocumentsKey(scope),
      // AND, never override: no caller may fetch without a QueryClient or user.
      enabled: hasProvider && Boolean(scope.userId) && enabled,
      staleTime: 30_000,
      ...(refetchOnWindowFocus === undefined ? {} : { refetchOnWindowFocus }),
      ...(keepPrevious ? { placeholderData: keepPreviousData } : {}),
      initialPageParam: 0,
      queryFn: ({ pageParam }) => fetchDocumentsPage(pageParam, scope),
      getNextPageParam: (lastPage, allPages) => nextDocumentsOffset(allPages, lastPage.total)
    },
    queryClient
  )
}
