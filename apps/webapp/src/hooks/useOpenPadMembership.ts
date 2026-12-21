import {
  documentFavoriteKey,
  findFavoriteInPages,
  MERGED_DOCUMENTS_SORT,
  readCachedDocumentFavorite
} from '@components/settings/documentsQueryKey'
import { useOwnerDocuments } from '@components/settings/hooks/useOwnerDocuments'
import type { OwnedDocument } from '@components/settings/types'
import { useOptionalQueryClient } from '@hooks/useOptionalQueryClient'
import { useDocumentFollow } from '@services/documentFollow'
import { skipToken, useQuery } from '@tanstack/react-query'
import { useCallback, useMemo, useRef, useState } from 'react'

export interface UseOpenPadMembershipOptions {
  documentId?: string | null
  userId?: string | null
  /** Enables warming/reading the shared `Merged list` (`scope: 'all'`, `updatedAt_desc`). */
  listEnabled: boolean
  /** Enables lazy `@api` Follow hydration via `useDocumentFollow`. */
  followEnabled: boolean
}

export interface OpenPadMembership {
  /** Shared `Merged list` infinite query (`scope: 'all'`, `searchQuery: ''`, `updatedAt_desc`). */
  docsQuery: ReturnType<typeof useOwnerDocuments>
  /** First-page rows from the shared `Merged list` (empty when `listEnabled` is false). */
  docsList: OwnedDocument[]
  /** Resolved favorite state (`documentFavoriteKey` > `Merged list` row > any cached owner list). */
  isFavorite: boolean
  /** True while a `toggleFavorite` call triggered through this hook is in flight. */
  favoritePending: boolean
  /** Optimistically toggles favorite via lazily imported `documentOperations.toggleFavorite`. */
  toggleFavorite: () => Promise<void>
  /** Resolved follow state (`false` while loading or non-member). */
  isFollowing: boolean
  /** True when the user has confirmed membership and no follow mutation is in flight. */
  canToggleFollow: boolean
  /** True while the initial Follow read is in flight. */
  followReadPending: boolean
  /** Optimistically toggles follow via lazily imported `@api`. */
  toggleFollow: () => Promise<void>
}

/**
 * Single open-pad membership seam aligning `Favorite` and `Follow` hydration onto the warm
 * `Merged list` (`scope: 'all'`, `updatedAt_desc`) cache and lazy `@api` / `documentOperations`
 * transports. Shared by `DocumentTitleMenu` (`Title ▾`) and `CommandJumpPanel` (`Mod+K`).
 */
export function useOpenPadMembership({
  documentId,
  userId,
  listEnabled,
  followEnabled
}: UseOpenPadMembershipOptions): OpenPadMembership {
  const docId = documentId ?? ''
  const uid = userId ?? ''
  const { queryClient, contextClient, hasProvider } = useOptionalQueryClient()

  const [pendingFavoriteDocIds, setPendingFavoriteDocIds] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const pendingFavoriteDocIdsRef = useRef<Set<string>>(new Set())
  const favoritePending = Boolean(docId) && pendingFavoriteDocIds.has(docId)

  const docsQuery = useOwnerDocuments(
    {
      userId: uid,
      scope: 'all',
      searchQuery: '',
      sortKey: MERGED_DOCUMENTS_SORT
    },
    { enabled: hasProvider && listEnabled }
  )

  const directFavorite = useQuery<boolean | undefined>(
    {
      queryKey: documentFavoriteKey(uid, docId),
      queryFn: skipToken
    },
    queryClient
  )

  const docsList = useMemo(
    () => (listEnabled ? (docsQuery.data?.pages[0]?.docs ?? []) : []),
    [listEnabled, docsQuery.data]
  )

  const listFavorite = useMemo(
    () => findFavoriteInPages(docsQuery.data?.pages, docId),
    [docId, docsQuery.data]
  )

  const cachedFallbackFavorite = useMemo(() => {
    if (typeof directFavorite.data === 'boolean' || typeof listFavorite === 'boolean') {
      return undefined
    }
    return readCachedDocumentFavorite(contextClient, uid, docId)
  }, [directFavorite.data, listFavorite, contextClient, uid, docId])

  const isFavorite =
    typeof directFavorite.data === 'boolean'
      ? directFavorite.data
      : typeof listFavorite === 'boolean'
        ? listFavorite
        : Boolean(cachedFallbackFavorite)

  const {
    following: isFollowing,
    canToggle: canToggleFollow,
    toggle: toggleFollow,
    readPending: followReadPending
  } = useDocumentFollow({
    documentId: docId,
    userId: uid || null,
    enabled: followEnabled
  })

  const toggleFavorite = useCallback(async () => {
    if (!uid || !docId || pendingFavoriteDocIdsRef.current.has(docId)) return
    pendingFavoriteDocIdsRef.current.add(docId)
    setPendingFavoriteDocIds(new Set(pendingFavoriteDocIdsRef.current))
    try {
      const { documentOperations } = await import('@services/documentOperations')
      await documentOperations.toggleFavorite({
        queryClient: contextClient,
        userId: uid,
        documentId: docId,
        favorite: !isFavorite
      })
    } finally {
      pendingFavoriteDocIdsRef.current.delete(docId)
      setPendingFavoriteDocIds(new Set(pendingFavoriteDocIdsRef.current))
    }
  }, [uid, docId, contextClient, isFavorite])

  return {
    docsQuery,
    docsList,
    isFavorite,
    favoritePending,
    toggleFavorite,
    isFollowing,
    canToggleFollow,
    followReadPending,
    toggleFollow
  }
}
