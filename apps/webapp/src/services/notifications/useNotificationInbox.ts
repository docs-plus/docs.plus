import { type DocumentTitleEntry, getPaginatedLastReadNotifications } from '@api'
import { ownerDocumentsPrefix } from '@components/settings/documentsQueryKey'
import type { DocumentsPage } from '@components/settings/types'
import * as toast from '@components/toast'
import { outlineOf } from '@components/toc/utils/outline'
import { updateDocumentFollow } from '@services/documentFollow'
import { useAuthStore, useStore } from '@stores'
import {
  type InfiniteData,
  useInfiniteQuery,
  useQueries,
  useQuery,
  useQueryClient
} from '@tanstack/react-query'
import type { TNotification, TTab } from '@types'
import { useCallback, useMemo } from 'react'

import {
  NOTIFICATION_PAGE_SIZE,
  type NotificationFeedPage,
  type NotificationFeedScope,
  notificationKeys,
  resolveNotificationWorkspaceId
} from './keys'
import { type NotificationKindSpec, resolveNotificationKind } from './kinds'
import { useMarkAllNotificationsRead, useSingleNotificationReadMutation } from './mutations'
import { actionUrlSlug, buildNotificationCopyUrl, openNotificationTarget } from './navigation'
import { fetchSummaryOrThrow, fetchUnreadPage } from './queries'
import { batchLoadDocumentTitle, type DocumentTitleFetcher, documentTitleKeys } from './titleCache'

export interface ResolvedNotificationContext {
  readonly padTitle: string | null
  readonly padSlug: string | null
  readonly headingTitle: string | null
  readonly copyUrl: string | null
  readonly kind: NotificationKindSpec
  readonly canMuteHeading: boolean
  readonly canUnfollowDocument: boolean
}

export type NotificationInboxAction =
  | { kind: 'read'; notification: TNotification }
  | { kind: 'unread'; notification: TNotification }
  | { kind: 'read-all'; workspaceId: string | null }
  | { kind: 'mute-heading'; notification: TNotification }
  | { kind: 'unfollow-doc'; notification: TNotification }
  | {
      kind: 'open'
      notification: TNotification
      resolvedSlug?: string | null
      beforeNavigate?: () => Promise<void>
      push: (href: string) => void
    }

export function useNotificationInbox({
  scope,
  workspaceId = null,
  tab,
  enabled = true,
  titleFetcher
}: {
  scope: NotificationFeedScope
  workspaceId?: string | null
  tab: TTab
  enabled?: boolean
  titleFetcher?: DocumentTitleFetcher
}) {
  const userId = useAuthStore((s) => s.profile?.id)
  const queryClient = useQueryClient()
  const openMetadata = useStore((state) => state.settings.metadata)
  const editor = useStore((state) => state.settings.editor.instance)
  const editorDoc = editor && !editor.isDestroyed ? editor.state.doc : null

  const effectiveWs = scope === 'all' ? null : workspaceId || null
  const isQueryEnabled = enabled && Boolean(userId) && (scope === 'all' || Boolean(effectiveWs))

  const summaryKey = notificationKeys.summary(userId ?? 'anon', effectiveWs)
  const summaryQuery = useQuery({
    queryKey: summaryKey,
    queryFn: () => fetchSummaryOrThrow(effectiveWs),
    enabled: isQueryEnabled,
    staleTime: 10_000,
    retry: 1
  })

  const feedKey = notificationKeys.feed(userId ?? 'anon', scope, effectiveWs, tab)
  const feedQuery = useInfiniteQuery<
    NotificationFeedPage,
    Error,
    InfiniteData<NotificationFeedPage, number>,
    typeof feedKey,
    number
  >({
    queryKey: feedKey,
    initialPageParam: 1,
    enabled: isQueryEnabled,
    staleTime: 10_000,
    retry: 1,
    queryFn: async ({ pageParam }) => {
      if (!userId) return { items: [], hasMore: false }
      if (tab === 'Read') {
        const { data, error } = await getPaginatedLastReadNotifications(
          userId,
          effectiveWs,
          pageParam,
          NOTIFICATION_PAGE_SIZE
        )
        if (error) throw error
        const items = Array.isArray(data) ? data : []
        return { items, hasMore: items.length >= NOTIFICATION_PAGE_SIZE }
      }
      if (pageParam === 1) {
        const summary = await queryClient.fetchQuery({
          queryKey: summaryKey,
          queryFn: () => fetchSummaryOrThrow(effectiveWs),
          staleTime: 10_000
        })
        const items = tab === 'Mentions' ? summary.last_unread_mention : summary.last_unread
        const total = tab === 'Mentions' ? summary.unread_mention_count : summary.unread_count
        if (items.length < NOTIFICATION_PAGE_SIZE && total > items.length) {
          const fallback = await fetchUnreadPage(effectiveWs, 1, tab)
          return {
            items: fallback,
            hasMore: fallback.length >= NOTIFICATION_PAGE_SIZE && total > fallback.length
          }
        }
        return { items, hasMore: items.length >= NOTIFICATION_PAGE_SIZE && total > items.length }
      }
      const items = await fetchUnreadPage(effectiveWs, pageParam, tab)
      return { items, hasMore: items.length >= NOTIFICATION_PAGE_SIZE }
    },
    getNextPageParam: (lastPage, allPages) => (lastPage.hasMore ? allPages.length + 1 : undefined)
  })

  const items = useMemo(() => {
    const seen = new Set<string>()
    const merged: TNotification[] = []
    for (const page of feedQuery.data?.pages ?? []) {
      for (const item of page.items) {
        if (item?.id && !seen.has(item.id)) {
          seen.add(item.id)
          merged.push(item)
        }
      }
    }
    return merged
  }, [feedQuery.data])

  // Precedence: (1) live openMetadata -> (2) cached ownerDocumentsPrefix(userId) -> (3) per-ID delta cache.
  const cachedDocs = useMemo(() => {
    const byId = new Map<string, DocumentTitleEntry>()
    const bySlug = new Map<string, DocumentTitleEntry>()
    const record = (documentId: string, entry: DocumentTitleEntry) => {
      if (!byId.has(documentId)) byId.set(documentId, entry)
      if (entry.slug && !bySlug.has(entry.slug)) bySlug.set(entry.slug, entry)
    }
    if (openMetadata?.documentId) {
      record(openMetadata.documentId, {
        title: openMetadata.title?.trim() || null,
        slug: openMetadata.slug || ''
      })
    }
    if (!userId) return { byId, bySlug }
    const queries = queryClient.getQueriesData<InfiniteData<DocumentsPage>>({
      queryKey: ownerDocumentsPrefix(userId)
    })
    for (const [, data] of queries) {
      if (!data?.pages) continue
      for (const page of data.pages) {
        for (const doc of page.docs) {
          record(doc.documentId, {
            title: doc.title?.trim() || null,
            slug: doc.slug
          })
        }
      }
    }
    return { byId, bySlug }
  }, [openMetadata?.documentId, openMetadata?.title, openMetadata?.slug, userId, queryClient])

  const missingWorkspaceIds = useMemo(() => {
    const missing = new Set<string>()
    for (const item of items) {
      const wsId = resolveNotificationWorkspaceId(item)
      if (typeof wsId === 'string' && !cachedDocs.byId.has(wsId)) missing.add(wsId)
    }
    return Array.from(missing).sort()
  }, [items, cachedDocs])

  const fetchedTitles = useQueries({
    queries: userId
      ? missingWorkspaceIds.map((docId) => ({
          queryKey: documentTitleKeys.byId(userId, docId),
          queryFn: ({ signal }: { signal: AbortSignal }) =>
            batchLoadDocumentTitle(userId, docId, signal, titleFetcher),
          staleTime: 60_000,
          gcTime: 5 * 60_000,
          retry: false
        }))
      : [],
    combine: (results) => {
      const map = new Map<string, DocumentTitleEntry | null>()
      for (let i = 0; i < missingWorkspaceIds.length; i++) {
        const data = results[i]?.data
        if (data !== undefined) map.set(missingWorkspaceIds[i], data)
      }
      return map
    }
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

  const resolveContext = useCallback(
    (notification: TNotification): ResolvedNotificationContext => {
      const kind = resolveNotificationKind(notification)
      const wsId = resolveNotificationWorkspaceId(notification)

      let padTitle: string | null = null
      let padSlug: string | null = null
      if (typeof wsId === 'string') {
        const fromCache = cachedDocs.byId.get(wsId)
        if (fromCache) {
          padTitle = fromCache.title
          padSlug = fromCache.slug || null
        } else {
          const fromFetch = fetchedTitles.get(wsId)
          if (fromFetch) {
            padTitle = fromFetch.title?.trim() || null
            padSlug = fromFetch.slug || null
          }
        }
      }

      const resolvedSlug = padSlug || actionUrlSlug(notification.action_url) || null
      if (!padTitle && resolvedSlug) {
        const bySlug = cachedDocs.bySlug.get(resolvedSlug)
        if (bySlug?.title) {
          padTitle = bySlug.title
        } else {
          for (const entry of fetchedTitles.values()) {
            if (entry?.slug === resolvedSlug && entry.title?.trim()) {
              padTitle = entry.title.trim()
              break
            }
          }
        }
      }

      let headingTitle: string | null = null
      const rawWs = notification.workspace_id
      const headingId = notification.heading_id
      if (
        headingId &&
        headingId !== rawWs &&
        (!rawWs || !openMetadata?.documentId || rawWs === openMetadata.documentId)
      ) {
        headingTitle = openHeadings.get(headingId) ?? null
      }

      return {
        padTitle,
        padSlug: resolvedSlug,
        headingTitle,
        copyUrl: buildNotificationCopyUrl(notification, resolvedSlug, kind),
        kind,
        canMuteHeading: kind.scope === 'chat' && Boolean(notification.channel_id),
        canUnfollowDocument: kind.scope !== 'account' && typeof wsId === 'string'
      }
    },
    [cachedDocs, fetchedTitles, openMetadata?.documentId, openHeadings]
  )

  const markReadMutation = useSingleNotificationReadMutation('read')
  const markUnreadMutation = useSingleNotificationReadMutation('unread')
  const markAllReadMutation = useMarkAllNotificationsRead(effectiveWs)

  const isLoading = isQueryEnabled && feedQuery.isPending
  const isLoadingMore = feedQuery.isFetchingNextPage
  const hasMore = Boolean(feedQuery.hasNextPage)
  const { refetch: refetchSummary } = summaryQuery
  const { refetch: refetchFeed, fetchNextPage } = feedQuery

  const loadMore = useCallback(() => {
    if (isLoadingMore || !hasMore || isLoading) return
    void fetchNextPage()
  }, [isLoadingMore, hasMore, isLoading, fetchNextPage])

  const retry = useCallback(() => {
    if (isQueryEnabled) void Promise.all([refetchSummary(), refetchFeed()])
  }, [isQueryEnabled, refetchSummary, refetchFeed])

  const act = useCallback(
    async (action: NotificationInboxAction): Promise<void> => {
      switch (action.kind) {
        case 'read':
          await markReadMutation.mutateAsync(action.notification)
          return
        case 'unread':
          await markUnreadMutation.mutateAsync(action.notification)
          return
        case 'read-all':
          await markAllReadMutation.mutateAsync(action.workspaceId)
          return
        case 'mute-heading': {
          const memberId = useAuthStore.getState().profile?.id
          if (!memberId || !action.notification.channel_id) return
          try {
            // Lazy import keeps ChatroomContext out of the Home `/` bundle.
            const { setChannelNotificationState } =
              await import('@components/chatroom/hooks/useNotificationToggle')
            await setChannelNotificationState(queryClient, {
              channelId: action.notification.channel_id,
              userId: memberId,
              notifState: 'MUTED'
            })
            toast.Success('Heading chat muted.')
          } catch {
            toast.Error('Couldn’t mute this heading.')
          }
          return
        }
        case 'unfollow-doc': {
          const targetDocId = resolveNotificationWorkspaceId(action.notification)
          const currentUserId = useAuthStore.getState().profile?.id
          if (typeof targetDocId !== 'string' || !currentUserId) return
          try {
            await updateDocumentFollow(queryClient, {
              documentId: targetDocId,
              userId: currentUserId,
              follow: false
            })
            toast.Success('Unfollowed document.')
          } catch {
            toast.Error('Couldn’t unfollow this document.')
          }
          return
        }
        case 'open':
          if (action.notification.readed_at == null) {
            markReadMutation.mutate(action.notification)
          }
          await openNotificationTarget(action)
          return
      }
    },
    [markReadMutation, markUnreadMutation, markAllReadMutation, queryClient]
  )

  return {
    items,
    tabCounts: {
      unread: summaryQuery.data?.unread_count ?? 0,
      mentions: summaryQuery.data?.unread_mention_count ?? 0
    },
    isLoading,
    isLoadingMore,
    hasMore,
    isError: feedQuery.isError,
    isMarkingAllRead: markAllReadMutation.isPending,
    loadMore,
    retry,
    resolveContext,
    act
  }
}
