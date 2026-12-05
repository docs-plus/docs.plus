import { getUserBookmarks } from '@api'
import { selectDocumentId, useAuthStore, useStore } from '@stores'
import { useQuery } from '@tanstack/react-query'
import { logger } from '@utils/logger'
import { useEffect, useMemo, useState } from 'react'

import type {
  BookmarkSuggestion,
  HeadingSuggestion,
  UseHyperlinkSuggestionsArgs,
  UseHyperlinkSuggestionsResult
} from '../types'
import { collectHeadings } from '../utils/collectHeadings'
import { filterSuggestions } from './filterSuggestions'

const BOOKMARK_STALE_MS = 60_000

/** Headings (live walk) + bookmarks (cached, gated by `disabled`) merged through the search filter. Bookmark RPC errors hide the section but keep headings working. */
export function useHyperlinkSuggestions({
  editor,
  query,
  disabled = false
}: UseHyperlinkSuggestionsArgs): UseHyperlinkSuggestionsResult {
  const workspaceId = useStore(selectDocumentId)
  const padEditor = useStore((state) => state.settings.editor.instance)
  // Bookmarks are per person, so the reader's id belongs in the cache key. Without
  // it a background sign-in keeps serving the anonymous (empty) result.
  const userId = useAuthStore((state) => state.profile?.id)
  const [headings, setHeadings] = useState<HeadingSuggestion[]>([])

  // Chat composer has `heading: false`, so walk the live pad editor when present
  // (falling back to the passed `editor` on standalone surfaces like `/editor`).
  const headingSourceEditor = padEditor && !padEditor.isDestroyed ? padEditor : editor

  // Headings are O(doc) to collect; skip the walk while the desktop picker is collapsed.
  useEffect(() => {
    if (disabled) {
      setHeadings([])
      return
    }

    setHeadings(collectHeadings(headingSourceEditor))
    const update = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (headingSourceEditor.isDestroyed) return
      if (!transaction.docChanged) return
      setHeadings(collectHeadings(headingSourceEditor))
    }
    headingSourceEditor.on('transaction', update)
    return () => {
      headingSourceEditor.off('transaction', update)
    }
  }, [headingSourceEditor, disabled])

  const queriesEnabled = Boolean(workspaceId) && Boolean(userId) && !disabled

  const active = useQuery({
    queryKey: ['hl-bookmarks', workspaceId, userId, 'active'],
    queryFn: async () => {
      const { data, error } = await getUserBookmarks({ workspaceId, archived: false })
      if (error) {
        logger.error('useHyperlinkSuggestions: failed to load active bookmarks', error)
        throw error
      }
      return data ?? []
    },
    enabled: queriesEnabled,
    staleTime: BOOKMARK_STALE_MS,
    refetchOnWindowFocus: false,
    retry: 1
  })

  const archived = useQuery({
    queryKey: ['hl-bookmarks', workspaceId, userId, 'archived'],
    queryFn: async () => {
      const { data, error } = await getUserBookmarks({ workspaceId, archived: true })
      if (error) {
        logger.error('useHyperlinkSuggestions: failed to load archived bookmarks', error)
        throw error
      }
      return data ?? []
    },
    enabled: queriesEnabled,
    staleTime: BOOKMARK_STALE_MS,
    refetchOnWindowFocus: false,
    retry: 1
  })

  const bookmarks = useMemo<BookmarkSuggestion[]>(() => {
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

  const filtered = useMemo(
    () => filterSuggestions({ query, headings, bookmarks }),
    [query, headings, bookmarks]
  )

  return {
    headings: filtered.headings,
    bookmarks: filtered.bookmarks,
    isLoading: (active.isLoading || archived.isLoading) && !active.data && !archived.data,
    isError: active.isError || archived.isError
  }
}
