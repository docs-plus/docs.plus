import { getUserBookmarks } from '@api'
import { MERGED_DOCUMENTS_SORT } from '@components/settings/documentsQueryKey'
import { useOwnerDocuments } from '@components/settings/hooks/useOwnerDocuments'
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
import { filterSuggestions } from './filterSuggestions'

const BOOKMARK_STALE_MS = 60_000
const EMPTY_HEADINGS: HeadingSuggestion[] = []
const EMPTY_DOCUMENTS: DocumentSuggestion[] = []
const EMPTY_BOOKMARKS: BookmarkSuggestion[] = []

function readHeadingSuggestions(editor: Editor): HeadingSuggestion[] {
  const out: HeadingSuggestion[] = []
  for (const entry of outlineOf(editor.state.doc)) {
    const title = entry.text.trim()
    if (!entry.id || !title) continue
    out.push({
      kind: 'heading',
      id: entry.id,
      title,
      level: entry.level as HeadingLevel
    })
  }
  return out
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
 * Merges live headings (WeakMap-cached `outlineOf(doc)`), workspace documents (shared cache),
 * and bookmarks (cached, gated by `disabled`) through `filterSuggestions`.
 * Passing `targets` bypasses live walks and remote RPCs while exercising the same filter seam.
 */
export function useHyperlinkSuggestions({
  editor,
  query,
  disabled = false,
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
  const useLiveSources = !disabled && !targets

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

  const active = useQuery(
    bookmarkQueryOptions(workspaceId, userId, false, queriesEnabled),
    queryClient
  )
  const archived = useQuery(
    bookmarkQueryOptions(workspaceId, userId, true, queriesEnabled),
    queryClient
  )

  const liveDocuments = useMemo<DocumentSuggestion[]>(() => {
    const pages = documentsQuery.data?.pages
    if (!pages) return EMPTY_DOCUMENTS
    const seen = new Set<string>()
    const out: DocumentSuggestion[] = []
    for (const page of pages) {
      for (const doc of page.docs) {
        if (!doc.slug || doc.documentId === workspaceId || seen.has(doc.documentId)) continue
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
  }, [documentsQuery.data?.pages, workspaceId])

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

  const rawHeadings = disabled ? EMPTY_HEADINGS : (targets?.headings ?? liveHeadings)
  const rawDocuments = disabled ? EMPTY_DOCUMENTS : (targets?.documents ?? liveDocuments)
  const rawBookmarks = disabled ? EMPTY_BOOKMARKS : (targets?.bookmarks ?? liveBookmarks)

  const filtered = useMemo(
    () =>
      disabled
        ? { headings: EMPTY_HEADINGS, documents: EMPTY_DOCUMENTS, bookmarks: EMPTY_BOOKMARKS }
        : filterSuggestions({
            query,
            headings: rawHeadings,
            documents: rawDocuments,
            bookmarks: rawBookmarks
          }),
    [disabled, query, rawHeadings, rawDocuments, rawBookmarks]
  )

  const liveBookmarksLoading =
    (active.isLoading || archived.isLoading) && !active.data && !archived.data
  const liveDocumentsLoading = documentsQuery.isLoading && !documentsQuery.data

  const isBookmarksLoading = disabled
    ? false
    : targets
      ? (targets.isBookmarksLoading ?? Boolean(targets.isLoading))
      : liveBookmarksLoading
  const isDocumentsLoading = disabled
    ? false
    : targets
      ? Boolean(targets.isDocumentsLoading)
      : liveDocumentsLoading

  return {
    headings: filtered.headings,
    documents: filtered.documents,
    bookmarks: filtered.bookmarks,
    isLoading: isBookmarksLoading || isDocumentsLoading,
    isBookmarksLoading,
    isDocumentsLoading,
    isError: disabled
      ? false
      : targets
        ? Boolean(targets.isError)
        : active.isError || archived.isError || documentsQuery.isError
  }
}
