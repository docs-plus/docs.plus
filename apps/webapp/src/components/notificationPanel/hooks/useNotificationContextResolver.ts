import { type DocumentTitleEntry, getDocumentTitles } from '@api'
import { ownerDocumentsPrefix } from '@components/settings/documentsQueryKey'
import type { DocumentsPage } from '@components/settings/types'
import { outlineOf } from '@components/toc/utils/outline'
import { resolveNotificationWorkspaceId } from '@services/notifications/keys'
import { useAuthStore, useStore } from '@stores'
import { type InfiniteData, useQuery, useQueryClient } from '@tanstack/react-query'
import type { TNotification } from '@types'
import { useCallback, useMemo } from 'react'

/**
 * Resolves Pad titles (zero N+1) and open-pad heading labels for notification rows:
 * 1. Open pad metadata (`useStore`)
 * 2. Cached `ownerDocumentsPrefix(userId)` pages in TanStack Query
 * 3. Batched `GET /api/documents/titles?ids=...` for any remaining workspace IDs
 * Open-pad headings come directly from WeakMap-cached `outlineOf(editor.state.doc)`.
 */
export function useNotificationContextResolver(notifications: readonly TNotification[]) {
  const queryClient = useQueryClient()
  const userId = useAuthStore((state) => state.profile?.id)
  const openMetadata = useStore((state) => state.settings.metadata)
  const editor = useStore((state) => state.settings.editor.instance)
  const editorDoc = editor && !editor.isDestroyed ? editor.state.doc : null

  const cachedDocs = useMemo(() => {
    const map = new Map<string, DocumentTitleEntry>()
    if (openMetadata?.documentId) {
      map.set(openMetadata.documentId, {
        title: openMetadata.title?.trim() || null,
        slug: openMetadata.slug || ''
      })
    }
    if (!userId) return map
    const queries = queryClient.getQueriesData<InfiniteData<DocumentsPage>>({
      queryKey: ownerDocumentsPrefix(userId)
    })
    for (const [, data] of queries) {
      if (!data?.pages) continue
      for (const page of data.pages) {
        for (const doc of page.docs) {
          if (!map.has(doc.documentId)) {
            map.set(doc.documentId, {
              title: doc.title?.trim() || null,
              slug: doc.slug
            })
          }
        }
      }
    }
    return map
  }, [openMetadata?.documentId, openMetadata?.title, openMetadata?.slug, userId, queryClient])

  const missingWorkspaceIds = useMemo(() => {
    const missing = new Set<string>()
    for (const item of notifications) {
      const wsId = resolveNotificationWorkspaceId(item)
      if (typeof wsId === 'string' && !cachedDocs.has(wsId)) missing.add(wsId)
    }
    return Array.from(missing).sort()
  }, [notifications, cachedDocs])

  const { data: fetchedTitles } = useQuery({
    queryKey: ['document-titles', missingWorkspaceIds],
    enabled: Boolean(userId) && missingWorkspaceIds.length > 0,
    staleTime: 60_000,
    retry: false,
    queryFn: ({ signal }) => getDocumentTitles(missingWorkspaceIds, signal)
  })

  // Keyed on immutable `editor.state.doc` so edited/synced headings never stay stale.
  const openHeadings = useMemo(() => {
    const map = new Map<string, string>()
    if (!editorDoc) return map
    for (const node of outlineOf(editorDoc)) {
      const trimmed = node.text.trim()
      if (trimmed) map.set(node.id, trimmed)
    }
    return map
  }, [editorDoc])

  const resolvePadTitle = useCallback(
    (notification: TNotification): { title: string | null; slug: string | null } => {
      const wsId = resolveNotificationWorkspaceId(notification)
      if (typeof wsId !== 'string') return { title: null, slug: null }

      const fromCache = cachedDocs.get(wsId)
      if (fromCache) return { title: fromCache.title, slug: fromCache.slug || null }

      const fromFetch = fetchedTitles?.[wsId]
      if (fromFetch) return { title: fromFetch.title?.trim() || null, slug: fromFetch.slug || null }

      return { title: null, slug: null }
    },
    [cachedDocs, fetchedTitles]
  )

  const resolveHeadingTitle = useCallback(
    (notification: TNotification): string | null => {
      const wsId = notification.workspace_id
      const headingId = notification.heading_id
      if (!headingId || headingId === wsId) return null
      if (wsId && openMetadata?.documentId && wsId !== openMetadata.documentId) return null
      return openHeadings.get(headingId) ?? null
    },
    [openMetadata?.documentId, openHeadings]
  )

  return { resolvePadTitle, resolveHeadingTitle }
}
