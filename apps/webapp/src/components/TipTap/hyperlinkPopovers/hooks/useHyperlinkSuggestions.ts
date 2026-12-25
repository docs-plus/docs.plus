import { getUserBookmarks } from '@api'
import { MERGED_DOCUMENTS_SORT } from '@components/settings/documentsQueryKey'
import { useOwnerDocuments } from '@components/settings/hooks/useOwnerDocuments'
import type { DocumentsPage } from '@components/settings/types'
import { projectDocumentRow } from '@components/settings/utils/documentRowState'
import { transactionRequiresTocRebuild } from '@components/toc/utils/headingTransaction'
import { outlineOf } from '@components/toc/utils/outline'
import { useOptionalQueryClient } from '@hooks/useOptionalQueryClient'
import { selectDocumentId, useAuthStore, useStore } from '@stores'
import { useQuery } from '@tanstack/react-query'
import type { Editor } from '@tiptap/core'
import type { Transaction } from '@tiptap/pm/state'
import { selectCallerUserId } from '@utils/documentAccessPolicy'
import { logger } from '@utils/logger'
import { useEffect, useMemo, useState } from 'react'

import type {
  BookmarkSuggestion,
  DocumentSuggestion,
  HeadingLevel,
  HeadingSuggestion,
  UseHyperlinkSuggestionsArgs,
  UseHyperlinkSuggestionsResult
} from '../types'
import { isUrlShaped } from './filterSuggestions'
import { addressWords, buildLinkGroups } from './linkGroups'

const BOOKMARK_STALE_MS = 60_000
const SEARCH_DEBOUNCE_MS = 350
const EMPTY_HEADINGS: HeadingSuggestion[] = []
const EMPTY_DOCUMENTS: DocumentSuggestion[] = []
const EMPTY_BOOKMARKS: BookmarkSuggestion[] = []

function readHeadingSuggestions(editor: Editor): HeadingSuggestion[] {
  const out: HeadingSuggestion[] = []
  const titles = new Map<string, string>()
  for (const entry of outlineOf(editor.state.doc)) {
    const title = entry.text.trim()
    if (!entry.id || !title) continue
    titles.set(entry.id, title)
    out.push({
      kind: 'heading',
      id: entry.id,
      title,
      level: entry.level as HeadingLevel,
      parentTitle: entry.parentId ? titles.get(entry.parentId) : undefined
    })
  }
  return out
}

function toDocumentSuggestions(
  pages: DocumentsPage[] | undefined,
  currentDocumentId: string
): DocumentSuggestion[] {
  if (!pages) return EMPTY_DOCUMENTS
  const seen = new Set<string>()
  const out: DocumentSuggestion[] = []
  for (const page of pages) {
    for (const doc of page.docs) {
      if (!doc.slug || doc.documentId === currentDocumentId || seen.has(doc.documentId)) continue
      seen.add(doc.documentId)
      const projected = projectDocumentRow(doc, { scope: 'all' })
      out.push({
        kind: 'document',
        id: doc.documentId,
        slug: doc.slug,
        title: projected.displayName,
        badge: projected.isOwner ? undefined : projected.isShared ? 'Shared' : 'Joined'
      })
    }
  }
  return out
}

function useDebouncedTerm(term: string): string {
  const [debounced, setDebounced] = useState(term)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(term), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [term])
  return debounced
}

function bookmarkQueryOptions(
  workspaceId: string,
  userId: string | undefined,
  archived: boolean,
  enabled: boolean
) {
  const bucket = archived ? 'archived' : 'active'
  return {
    queryKey: ['hl-bookmarks', workspaceId, userId, bucket] as const,
    queryFn: async () => {
      const { data, error } = await getUserBookmarks({ workspaceId, archived })
      if (error) {
        logger.error(`useHyperlinkSuggestions: failed to load ${bucket} bookmarks`, error)
        throw error
      }
      return data ?? []
    },
    enabled,
    staleTime: BOOKMARK_STALE_MS,
    refetchOnWindowFocus: false,
    retry: 1
  }
}

/**
 * Merges live headings (WeakMap-cached `outlineOf(doc)`), workspace documents (shared cache plus
 * a server title search) and cached bookmarks through `buildLinkGroups`.
 * Passing `targets` bypasses live walks and remote RPCs while exercising the same grouping seam.
 */
export function useHyperlinkSuggestions({
  editor,
  query,
  words,
  showAll,
  targets
}: UseHyperlinkSuggestionsArgs): UseHyperlinkSuggestionsResult {
  const workspaceId = useStore(selectDocumentId) ?? ''
  const padEditor = useStore((state) => state.settings.editor.instance)
  // Bookmarks and documents are per person, so the reader's id belongs in the cache key.
  // Without it a background sign-in keeps serving the anonymous (empty) result.
  const userId = useAuthStore(selectCallerUserId)
  const { queryClient, hasProvider } = useOptionalQueryClient()
  const [liveHeadings, setLiveHeadings] = useState<HeadingSuggestion[]>(EMPTY_HEADINGS)

  // Chat composer has `heading: false`, so read the live pad editor when present
  // (falling back to the passed `editor` on standalone surfaces like `/editor`).
  const headingSourceEditor = padEditor && !padEditor.isDestroyed ? padEditor : editor
  const useLiveSources = !targets

  useEffect(() => {
    if (!useLiveSources) {
      setLiveHeadings((prev) => (prev.length === 0 ? prev : EMPTY_HEADINGS))
      return
    }
    if (headingSourceEditor.isDestroyed) return

    setLiveHeadings(readHeadingSuggestions(headingSourceEditor))
    const update = ({ transaction }: { transaction: Transaction }) => {
      if (headingSourceEditor.isDestroyed) return
      if (!transactionRequiresTocRebuild(transaction)) return
      setLiveHeadings(readHeadingSuggestions(headingSourceEditor))
    }
    headingSourceEditor.on('transaction', update)
    return () => {
      headingSourceEditor.off('transaction', update)
    }
  }, [headingSourceEditor, useLiveSources])

  const queriesEnabled = hasProvider && useLiveSources && Boolean(workspaceId) && Boolean(userId)
  const documentsEnabled = hasProvider && useLiveSources && Boolean(userId)

  const documentsQuery = useOwnerDocuments(
    { userId: userId ?? '', scope: 'all', searchQuery: '', sortKey: MERGED_DOCUMENTS_SORT },
    { enabled: documentsEnabled, refetchOnWindowFocus: false }
  )

  const isAddress = isUrlShaped(query)
  const searchTerm = isAddress ? addressWords(query) : query.trim() || words
  const debouncedTerm = useDebouncedTerm(searchTerm)
  const searchEnabled = documentsEnabled && Boolean(searchTerm) && Boolean(debouncedTerm)
  const searchedQuery = useOwnerDocuments(
    {
      userId: userId ?? '',
      scope: 'all',
      searchQuery: debouncedTerm,
      sortKey: MERGED_DOCUMENTS_SORT
    },
    { enabled: searchEnabled, keepPrevious: true, refetchOnWindowFocus: false }
  )

  const active = useQuery(
    bookmarkQueryOptions(workspaceId, userId, false, queriesEnabled),
    queryClient
  )
  const archived = useQuery(
    bookmarkQueryOptions(workspaceId, userId, true, queriesEnabled),
    queryClient
  )

  const liveDocuments = useMemo(
    () => toDocumentSuggestions(documentsQuery.data?.pages, workspaceId),
    [documentsQuery.data?.pages, workspaceId]
  )
  const searchedDocuments = useMemo(
    () => toDocumentSuggestions(searchEnabled ? searchedQuery.data?.pages : undefined, workspaceId),
    [searchEnabled, searchedQuery.data?.pages, workspaceId]
  )

  const liveBookmarks = useMemo<BookmarkSuggestion[]>(() => {
    if (!active.data && !archived.data) return EMPTY_BOOKMARKS
    const rows = [...(active.data ?? []), ...(archived.data ?? [])]
    const mapped = rows.map((row): BookmarkSuggestion => ({
      kind: 'bookmark',
      id: String(row.bookmark_id),
      title: (row.message_content ?? '').slice(0, 120),
      messageId: row.message_id,
      channelId: row.message_channel_id,
      archived: row.bookmark_archived_at !== null,
      createdAt: row.bookmark_created_at
    }))
    return mapped.sort((a, b) => {
      if (a.archived !== b.archived) return a.archived ? 1 : -1
      return (b.createdAt ?? '').localeCompare(a.createdAt ?? '')
    })
  }, [active.data, archived.data])

  const headings = targets?.headings ?? liveHeadings
  const documents = targets?.documents ?? liveDocuments
  const bookmarks = targets?.bookmarks ?? liveBookmarks

  const groups = useMemo(
    () =>
      buildLinkGroups({
        query,
        words,
        showAll,
        headings,
        documents,
        bookmarks,
        searchedDocuments
      }),
    [query, words, showAll, headings, documents, bookmarks, searchedDocuments]
  )

  const liveBookmarksLoading =
    (active.isLoading || archived.isLoading) && !active.data && !archived.data
  // An unsettled search must not read as "no matches".
  const searchPending =
    documentsEnabled &&
    Boolean(searchTerm) &&
    (searchTerm !== debouncedTerm || searchedQuery.isLoading || searchedQuery.isPlaceholderData)
  const searchFailed = searchEnabled && searchedQuery.isError && !searchedQuery.data
  const listFailed = documentsQuery.isError && !documentsQuery.data

  return {
    groups,
    isBookmarksLoading: targets ? Boolean(targets.isBookmarksLoading) : liveBookmarksLoading,
    // A typed address already has its row, so no skeleton waits under it.
    isDocumentsLoading: targets
      ? Boolean(targets.isDocumentsLoading)
      : !isAddress && ((documentsQuery.isLoading && !documentsQuery.data) || searchPending),
    // Cached rows outlive a failed refresh, so only a load that left nothing is an error.
    isBookmarksError: targets
      ? Boolean(targets.isBookmarksError)
      : (active.isError && !active.data) || (archived.isError && !archived.data),
    isDocumentsError: targets ? Boolean(targets.isDocumentsError) : listFailed || searchFailed,
    retryBookmarks: () => {
      if (active.isError) void active.refetch()
      if (archived.isError) void archived.refetch()
    },
    retryDocuments: () => {
      if (documentsQuery.isError) void documentsQuery.refetch()
      if (searchFailed) void searchedQuery.refetch()
    }
  }
}
