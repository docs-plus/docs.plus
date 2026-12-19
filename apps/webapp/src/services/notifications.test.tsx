import { ownerDocumentsPrefix } from '@components/settings/documentsQueryKey'
import { useAuthStore, useStore } from '@stores'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { TNotification } from '@types'
import type {
  PrivateTopicSubscriber,
  PrivateTopicSubscriptionOptions
} from '@utils/supabase/subscribePrivateTopic'
import Router from 'next/router'
import type { ReactNode } from 'react'

const mockGetUnreadCounts = jest.fn()
const mockGetSummary = jest.fn()
const mockGetUnreadPaginated = jest.fn()
const mockGetReadPaginated = jest.fn()
const mockMarkRead = jest.fn()
const mockMarkUnread = jest.fn()
const mockMarkAllRead = jest.fn()
const mockWriteAppBadge = jest.fn()
const mockToastError = jest.fn()

jest.mock('@api', () => ({
  getUnreadNotificationCounts: (arg: unknown) => mockGetUnreadCounts(arg),
  getUnreadCountsByWorkspace: jest.fn(async () => ({})),
  getNotificationsSummary: (arg: unknown) => mockGetSummary(arg),
  getPaginatedLastReadNotifications: (...args: unknown[]) => mockGetReadPaginated(...args),
  getUnreadNotificationsPaginated: (arg: unknown) => mockGetUnreadPaginated(arg),
  markNotificationAsRead: (id: string) => mockMarkRead(id),
  markNotificationAsUnread: (id: string) => mockMarkUnread(id),
  markAllNotificationsAsRead: (ws: unknown) => mockMarkAllRead(ws)
}))

jest.mock('@utils/appBadge', () => ({
  writeAppBadge: (count: number) => mockWriteAppBadge(count)
}))

jest.mock('@components/toast', () => ({
  Error: (msg: string) => mockToastError(msg),
  Success: jest.fn()
}))

import {
  actionUrlSlug,
  type DocumentTitleFetcher,
  documentTitleKeys,
  getNotificationKindSpec,
  isAccessRequestReviewUrl,
  isDirectNotificationType,
  NOTIFICATION_KIND_SPEC,
  notificationKeys,
  notifications,
  openNotificationTarget,
  useNotificationCounts,
  useNotificationInbox
} from './notifications'
import { buildNotificationCopyUrl } from './notifications/navigation'
import { registerPadSurfaceHost } from './padSurfaceOpener'
import { fetchSummaryOrThrow } from './notifications/queries'

function createFakeTopicHub() {
  const eventsByTopic = new Map<string, Record<string, (payload: unknown) => void>>()
  const subscribeSpy = jest.fn((topic: string, opts: PrivateTopicSubscriptionOptions) => {
    eventsByTopic.set(topic, opts.events)
    return jest.fn(() => {
      eventsByTopic.delete(topic)
    })
  })
  const subscriber: PrivateTopicSubscriber = {
    subscribe: subscribeSpy
  }
  return {
    subscriber,
    subscribeSpy,
    emit(topic: string, event: string, payload: unknown) {
      eventsByTopic.get(topic)?.[event]?.(payload)
    }
  }
}

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  }
}

function makeNotif(overrides: Partial<TNotification> & { id: string }): TNotification {
  return {
    type: 'mention',
    workspace_id: 'ws-1',
    channel_id: 'ch-1',
    heading_id: null,
    readed_at: null,
    created_at: '2026-12-02T00:00:00Z',
    message_id: 'm-1',
    message_preview: 'hi',
    action_url: null,
    sender: { id: 'u2', username: 'bob', avatar_url: null, avatar_updated_at: null },
    ...overrides
  }
}

describe('notifications service', () => {
  beforeEach(() => {
    useAuthStore.setState({ profile: { id: 'user-1' } as never })
    useStore.setState((s) => ({
      settings: {
        ...s.settings,
        metadata: {
          documentId: '',
          slug: '',
          title: '',
          isPrivate: false,
          keywords: [],
          docClientId: ''
        }
      }
    }))
    mockGetUnreadCounts.mockReset()
    mockGetSummary.mockReset().mockResolvedValue({
      data: {
        unread_count: 0,
        unread_mention_count: 0,
        last_unread: [],
        last_unread_mention: []
      },
      error: null
    })
    mockGetUnreadPaginated.mockReset().mockResolvedValue({ data: [], error: null })
    mockGetReadPaginated.mockReset().mockResolvedValue({ data: [], error: null })
    mockMarkRead.mockReset().mockResolvedValue({ error: null })
    mockMarkUnread.mockReset().mockResolvedValue({ error: null })
    mockMarkAllRead.mockReset().mockResolvedValue({ data: 0, error: null })
    mockWriteAppBadge.mockReset()
    mockToastError.mockReset()
  })

  it('classifies direct interrupts (including invitation) vs passive updates and fails safe on unknown types', () => {
    expect(isDirectNotificationType('mention')).toBe(true)
    expect(isDirectNotificationType('reply')).toBe(true)
    expect(isDirectNotificationType('channel_event')).toBe(true)
    expect(isDirectNotificationType('system_alert')).toBe(true)
    expect(isDirectNotificationType('invitation')).toBe(true)
    expect(NOTIFICATION_KIND_SPEC.invitation).toMatchObject({
      salience: 'direct',
      scope: 'document',
      navigation: 'action-url'
    })

    expect(isDirectNotificationType('content_change')).toBe(false)
    expect(isDirectNotificationType('reaction')).toBe(false)
    expect(isDirectNotificationType('message')).toBe(false)

    // Unknown server types fail safe: passive salience, account scope, action-url navigation.
    expect(isDirectNotificationType('future_server_event')).toBe(false)
    expect(getNotificationKindSpec('future_server_event')).toMatchObject({
      salience: 'passive',
      scope: 'account',
      navigation: 'action-url'
    })

    // Object.prototype keys must fall back cleanly instead of returning inherited functions.
    for (const protoKey of ['toString', 'constructor', 'valueOf']) {
      expect(getNotificationKindSpec(protoKey)).toMatchObject({
        salience: 'passive',
        scope: 'account',
        navigation: 'action-url'
      })
      expect(isDirectNotificationType(protoKey)).toBe(false)
    }
  })

  it('throws a clean error instead of TypeError when notifications_summary returns an empty array', async () => {
    mockGetSummary.mockResolvedValueOnce({ data: [], error: null })
    await expect(fetchSummaryOrThrow(null)).rejects.toThrow(
      'No data returned from notifications_summary'
    )
  })

  it('opens zero Realtime topics in poll mode (Home) and mirrors account counts to appBadge via sole memoized subscriber', async () => {
    mockGetUnreadCounts.mockResolvedValue({ direct: 2, passive: 3 })
    const fakeHub = createFakeTopicHub()
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const unbind = notifications.bindAppBadge(queryClient)

    const { result, unmount } = renderHook(
      () =>
        useNotificationCounts({
          workspaceId: null,
          mode: 'poll',
          realtimeSubscriber: fakeHub.subscriber
        }),
      { wrapper: createWrapper(queryClient) }
    )

    await waitFor(() => {
      expect(result.current.account).toEqual({ direct: 2, passive: 3 })
    })
    expect(fakeHub.subscribeSpy).not.toHaveBeenCalled()
    expect(mockWriteAppBadge).toHaveBeenCalledTimes(1)
    expect(mockWriteAppBadge).toHaveBeenCalledWith(5)

    // Identical integer total (3 + 2 === 5) must NOT trigger a duplicate OS badge write.
    act(() => {
      queryClient.setQueryData(notificationKeys.counts('user-1', null), { direct: 3, passive: 2 })
    })
    expect(mockWriteAppBadge).toHaveBeenCalledTimes(1)

    // Changed integer total writes once.
    act(() => {
      queryClient.setQueryData(notificationKeys.counts('user-1', null), { direct: 1, passive: 0 })
    })
    expect(mockWriteAppBadge).toHaveBeenCalledTimes(2)
    expect(mockWriteAppBadge).toHaveBeenLastCalledWith(1)

    unmount()
    unbind()
    notifications.reset(queryClient)
  })

  it('ref-counts poll sync bindings and tears them down cleanly at 0 and on reset', async () => {
    const addListenerSpy = jest.spyOn(document, 'addEventListener')
    const removeListenerSpy = jest.spyOn(document, 'removeEventListener')
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    mockGetUnreadCounts.mockResolvedValue({ direct: 0, passive: 0 })

    const mountA = renderHook(() => useNotificationCounts({ mode: 'poll' }), {
      wrapper: createWrapper(queryClient)
    })
    const mountB = renderHook(() => useNotificationCounts({ mode: 'poll' }), {
      wrapper: createWrapper(queryClient)
    })

    const addedCount = addListenerSpy.mock.calls.filter(([ev]) => ev === 'visibilitychange').length
    expect(addedCount).toBe(1)

    mountA.unmount()
    const removedAfterFirst = removeListenerSpy.mock.calls.filter(
      ([ev]) => ev === 'visibilitychange'
    ).length
    expect(removedAfterFirst).toBe(0)

    mountB.unmount()
    const removedAfterSecond = removeListenerSpy.mock.calls.filter(
      ([ev]) => ev === 'visibilitychange'
    ).length
    expect(removedAfterSecond).toBe(1)

    // Active poll binding is also torn down by `notifications.reset(queryClient)`.
    const mountC = renderHook(() => useNotificationCounts({ mode: 'poll' }), {
      wrapper: createWrapper(queryClient)
    })
    notifications.reset(queryClient)
    const removedAfterReset = removeListenerSpy.mock.calls.filter(
      ([ev]) => ev === 'visibilitychange'
    ).length
    expect(removedAfterReset).toBe(2)

    mountC.unmount()
    addListenerSpy.mockRestore()
    removeListenerSpy.mockRestore()
  })

  it('dedupes local mark-as-read against realtime UPDATE echo and rolls back on RPC failure', async () => {
    mockGetUnreadCounts.mockResolvedValue({ direct: 2, passive: 0 })
    const fakeHub = createFakeTopicHub()
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const unbind = notifications.bindAppBadge(queryClient)

    const { result: countsHook, unmount: unmountCounts } = renderHook(
      () =>
        useNotificationCounts({
          workspaceId: 'ws-1',
          mode: 'realtime',
          realtimeSubscriber: fakeHub.subscriber
        }),
      { wrapper: createWrapper(queryClient) }
    )
    const { result: inboxHook, unmount: unmountInbox } = renderHook(
      () => useNotificationInbox({ scope: 'workspace', workspaceId: 'ws-1', tab: 'Unread' }),
      { wrapper: createWrapper(queryClient) }
    )

    await waitFor(() => {
      expect(countsHook.current.account.direct).toBe(2)
    })
    expect(fakeHub.subscribeSpy).toHaveBeenCalledWith('notifications:user-1', expect.anything())

    const notif = makeNotif({ id: 'n-1' })

    // Success path: optimistic -1, echoing Realtime UPDATE must NOT double-decrement.
    mockMarkRead.mockResolvedValueOnce({ error: null })
    await act(async () => {
      await inboxHook.current.act({ kind: 'read', notification: notif })
    })
    expect(queryClient.getQueryData(notificationKeys.counts('user-1', null))).toEqual({
      direct: 1,
      passive: 0
    })

    act(() => {
      fakeHub.emit('notifications:user-1', 'UPDATE', {
        payload: {
          event: 'UPDATE',
          workspace_id: 'ws-1',
          old_record: { id: 'n-1', type: 'mention', channel_id: 'ch-1', readed_at: null },
          record: {
            id: 'n-1',
            type: 'mention',
            channel_id: 'ch-1',
            readed_at: '2026-12-02T00:01:00Z'
          }
        }
      })
    })
    expect(queryClient.getQueryData(notificationKeys.counts('user-1', null))).toEqual({
      direct: 1,
      passive: 0
    })

    // Error path: optimistic -1 rolls back to 1 and fires error toast.
    mockMarkRead.mockRejectedValueOnce(new Error('boom'))
    await act(async () => {
      await inboxHook.current
        .act({ kind: 'read', notification: makeNotif({ id: 'n-2' }) })
        .catch(() => {})
    })
    expect(queryClient.getQueryData(notificationKeys.counts('user-1', null))).toEqual({
      direct: 1,
      passive: 0
    })
    expect(mockToastError).toHaveBeenCalledTimes(1)

    // Sign-out reset clears cache and zeroes app badge.
    notifications.reset(queryClient)
    expect(queryClient.getQueryData(notificationKeys.counts('user-1', null))).toBeUndefined()
    expect(mockWriteAppBadge).toHaveBeenLastCalledWith(0)

    unmountInbox()
    unmountCounts()
    unbind()
  })

  it('does not corrupt other workspaces when a channel-scoped Realtime event omits workspace_id', async () => {
    mockGetUnreadCounts.mockResolvedValue({ direct: 1, passive: 0 })
    const fakeHub = createFakeTopicHub()
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    queryClient.setQueryData(notificationKeys.counts('user-1', 'ws-other'), {
      direct: 0,
      passive: 0
    })

    const { unmount } = renderHook(
      () =>
        useNotificationCounts({
          workspaceId: 'ws-1',
          mode: 'realtime',
          realtimeSubscriber: fakeHub.subscriber
        }),
      { wrapper: createWrapper(queryClient) }
    )
    await waitFor(() => {
      expect(queryClient.getQueryData(notificationKeys.counts('user-1', null))).toEqual({
        direct: 1,
        passive: 0
      })
    })

    act(() => {
      fakeHub.emit('notifications:user-1', 'INSERT', {
        payload: {
          event: 'INSERT',
          workspace_id: null,
          record: { id: 'n-unknown-ws', type: 'mention', channel_id: 'ch-99', readed_at: null }
        }
      })
    })

    // Account total increments, while unrelated cached workspaces remain untouched.
    expect(queryClient.getQueryData(notificationKeys.counts('user-1', null))).toEqual({
      direct: 2,
      passive: 0
    })
    expect(queryClient.getQueryData(notificationKeys.counts('user-1', 'ws-other'))).toEqual({
      direct: 0,
      passive: 0
    })
    unmount()
    notifications.reset(queryClient)
  })

  it('updates cached All docs summary when marking a single workspace read', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const notifWs1 = makeNotif({ id: 'n-ws1', type: 'mention', workspace_id: 'ws-1' })
    const notifWs2 = makeNotif({ id: 'n-ws2', type: 'reply', workspace_id: 'ws-2' })

    queryClient.setQueryData(notificationKeys.summary('user-1', 'ws-1'), {
      unread_count: 1,
      unread_mention_count: 1,
      last_unread: [notifWs1],
      last_unread_mention: [notifWs1]
    })
    queryClient.setQueryData(notificationKeys.summary('user-1', null), {
      unread_count: 2,
      unread_mention_count: 1,
      last_unread: [notifWs1, notifWs2],
      last_unread_mention: [notifWs1]
    })

    const { result, unmount } = renderHook(
      () =>
        useNotificationInbox({
          scope: 'workspace',
          workspaceId: 'ws-1',
          tab: 'Unread',
          enabled: false
        }),
      { wrapper: createWrapper(queryClient) }
    )

    await act(async () => {
      await result.current.act({ kind: 'read-all', workspaceId: 'ws-1' })
    })

    expect(queryClient.getQueryData(notificationKeys.summary('user-1', null))).toEqual({
      unread_count: 1,
      unread_mention_count: 0,
      last_unread: [notifWs2],
      last_unread_mention: []
    })
    unmount()
    notifications.reset(queryClient)
  })

  it('notifications.markReadById patches optimistically, invalidates ONLY Read on cache hit, and rolls back on failure', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const notif = makeNotif({ id: 'n-hit', workspace_id: 'ws-1' })

    const countsKey = notificationKeys.counts('user-1', null)
    const unreadFeedKey = notificationKeys.feed('user-1', 'all', null, 'Unread')
    const readFeedKey = notificationKeys.feed('user-1', 'all', null, 'Read')

    queryClient.setQueryData(countsKey, { direct: 2, passive: 0 })
    queryClient.setQueryData(unreadFeedKey, {
      pageParams: [1],
      pages: [{ items: [notif], hasMore: false }]
    })
    queryClient.setQueryData(readFeedKey, {
      pageParams: [1],
      pages: [{ items: [], hasMore: false }]
    })

    // Failure path: rolls back counts + feed snapshot cleanly.
    mockMarkRead.mockRejectedValueOnce(new Error('network'))
    await expect(notifications.markReadById(queryClient, 'n-hit')).rejects.toThrow('network')
    expect(queryClient.getQueryData(countsKey)).toEqual({ direct: 2, passive: 0 })
    expect(
      (queryClient.getQueryData(unreadFeedKey) as { pages: Array<{ items: TNotification[] }> })
        .pages[0].items
    ).toHaveLength(1)

    // Success path on cache hit: invalidates ONLY `['Read']`, leaving counts & Unread fresh.
    const invalidateSpy = jest.spyOn(queryClient, 'invalidateQueries')
    mockMarkRead.mockResolvedValueOnce({ error: null })
    await notifications.markReadById(queryClient, 'n-hit')

    expect(queryClient.getQueryData(countsKey)).toEqual({ direct: 1, passive: 0 })
    expect(
      (queryClient.getQueryData(unreadFeedKey) as { pages: Array<{ items: TNotification[] }> })
        .pages[0].items
    ).toHaveLength(0)

    expect(queryClient.getQueryState(readFeedKey)?.isInvalidated).toBe(true)
    expect(queryClient.getQueryState(unreadFeedKey)?.isInvalidated).toBe(false)
    expect(queryClient.getQueryState(countsKey)?.isInvalidated).toBe(false)

    // Cold-tab miss (not cached anywhere) invalidates full user tree.
    mockMarkRead.mockResolvedValueOnce({ error: null })
    await notifications.markReadById(queryClient, 'n-cold-miss')
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: notificationKeys.forUser('user-1')
    })

    invalidateSpy.mockRestore()
    notifications.reset(queryClient)
  })

  it('delta Pad title cache honors precedence, fetches only page-2 deltas without page-1 flicker, caches null misses, and drops stale epochs on sign-out', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    // Precedence 1: open pad metadata overrides everything.
    useStore.setState((s) => ({
      settings: {
        ...s.settings,
        metadata: {
          documentId: 'ws-open',
          slug: 'open-slug',
          title: 'Open Live Title',
          isPrivate: false,
          keywords: [],
          docClientId: ''
        }
      }
    }))

    // Precedence 2: cached ownerDocumentsPrefix pages avoid REST fetches.
    queryClient.setQueryData([...ownerDocumentsPrefix('user-1'), 'all'], {
      pageParams: [0],
      pages: [
        {
          docs: [
            { documentId: 'ws-open', slug: 'stale-slug', title: 'Stale Owner Title' },
            { documentId: 'ws-owned', slug: 'owned-slug', title: 'Owned Doc Title' }
          ]
        }
      ]
    })

    // Page 1 has 10 items so `hasMore` is true: includes ws-open, ws-owned, ws-p1, ws-missing.
    const page1Items: TNotification[] = [
      makeNotif({ id: 'p1-open', workspace_id: 'ws-open' }),
      makeNotif({ id: 'p1-owned', workspace_id: 'ws-owned' }),
      makeNotif({ id: 'p1-fetch', workspace_id: 'ws-p1' }),
      makeNotif({ id: 'p1-miss', workspace_id: 'ws-missing' }),
      ...Array.from({ length: 6 }, (_, i) =>
        makeNotif({ id: `p1-pad-${i}`, workspace_id: 'ws-p1' })
      )
    ]
    const page2Items: TNotification[] = [
      makeNotif({ id: 'p2-repeat-p1', workspace_id: 'ws-p1' }),
      makeNotif({ id: 'p2-repeat-miss', workspace_id: 'ws-missing' }),
      makeNotif({ id: 'p2-delta', workspace_id: 'ws-p2' })
    ]

    mockGetSummary.mockResolvedValue({
      data: {
        unread_count: 13,
        unread_mention_count: 13,
        last_unread: page1Items,
        last_unread_mention: page1Items
      },
      error: null
    })
    mockGetUnreadPaginated.mockResolvedValueOnce({ data: page2Items, error: null })

    const fetcherCalls: Array<readonly string[]> = []
    let deferredStaleResolve:
      ((val: Record<string, { title: string; slug: string }>) => void) | null = null
    const fakeFetcher: DocumentTitleFetcher = jest.fn(async (ids) => {
      fetcherCalls.push([...ids])
      if (ids.includes('ws-stale')) {
        return new Promise((resolve) => {
          deferredStaleResolve = resolve
        })
      }
      const out: Record<string, { title: string; slug: string }> = {}
      if (ids.includes('ws-p1')) out['ws-p1'] = { title: 'Page 1 Doc', slug: 'page-1-doc' }
      if (ids.includes('ws-p2')) out['ws-p2'] = { title: 'Page 2 Delta Doc', slug: 'page-2-doc' }
      // `ws-missing` intentionally omitted -> must cache `null` negatively.
      return out
    })

    const { result, unmount } = renderHook(
      () => useNotificationInbox({ scope: 'all', tab: 'Unread', titleFetcher: fakeFetcher }),
      { wrapper: createWrapper(queryClient) }
    )

    // Wait for Page 1 batch fetch to settle.
    await waitFor(() => {
      expect(result.current.resolveContext(page1Items[2]).padTitle).toBe('Page 1 Doc')
    })

    // Precedence 1 & 2 never triggered a REST fetch.
    expect(fetcherCalls).toEqual([['ws-missing', 'ws-p1']])
    expect(result.current.resolveContext(page1Items[0]).padTitle).toBe('Open Live Title')
    expect(result.current.resolveContext(page1Items[1]).padTitle).toBe('Owned Doc Title')
    // Negative cache populated for missing doc.
    expect(queryClient.getQueryData(documentTitleKeys.byId('user-1', 'ws-missing'))).toBeNull()

    // Trigger Page 2: Page 1 title stays synchronously visible (0 flicker) and ONLY `ws-p2` fetches.
    act(() => {
      result.current.loadMore()
    })

    await waitFor(() => {
      expect(result.current.items.length).toBe(13)
    })
    // Synchronously resolved before Page 2's delta fetch even settles:
    expect(result.current.resolveContext(page1Items[2]).padTitle).toBe('Page 1 Doc')

    await waitFor(() => {
      expect(result.current.resolveContext(page2Items[2]).padTitle).toBe('Page 2 Delta Doc')
    })
    expect(fetcherCalls).toEqual([['ws-missing', 'ws-p1'], ['ws-p2']])

    // Stale-epoch drop on sign-out: start a fetch for `ws-stale`, reset before response arrives.
    const stalePromise = queryClient
      .fetchQuery({
        queryKey: documentTitleKeys.byId('user-1', 'ws-stale'),
        queryFn: ({ signal }) =>
          import('./notifications/titleCache').then((m) =>
            m.batchLoadDocumentTitle('user-1', 'ws-stale', signal, fakeFetcher)
          )
      })
      .catch(() => 'aborted')

    await waitFor(() => {
      expect(deferredStaleResolve).not.toBeNull()
    })

    notifications.reset(queryClient)
    deferredStaleResolve!({ 'ws-stale': { title: 'Leaked Title', slug: 'leaked' } })
    expect(await stalePromise).toBe('aborted')
    expect(queryClient.getQueryData(documentTitleKeys.byId('user-1', 'ws-stale'))).toBeUndefined()

    unmount()
  })

  it('classifies access_request as direct with Review CTA and action-url navigation (#830)', async () => {
    const spec = getNotificationKindSpec('access_request')
    expect(spec).toEqual({
      salience: 'direct',
      scope: 'document',
      navigation: 'action-url',
      ctaLabel: 'Review',
      allowCopyLink: true
    })
    expect(isDirectNotificationType('access_request')).toBe(true)
    expect(NOTIFICATION_KIND_SPEC.access_request).toEqual(spec)

    // Relative and absolute action URLs both extract slug cleanly and distinguish review vs approval
    expect(actionUrlSlug('/roadmap?share=requests')).toBe('roadmap')
    expect(actionUrlSlug('/roadmap')).toBe('roadmap')
    expect(actionUrlSlug('https://docs.plus/roadmap?share=requests')).toBe('roadmap')
    expect(isAccessRequestReviewUrl('/roadmap?share=requests')).toBe(true)
    expect(isAccessRequestReviewUrl('https://docs.plus/roadmap?share=requests')).toBe(true)
    expect(isAccessRequestReviewUrl('https://docs.plus/roadmap')).toBe(false)
    expect(isAccessRequestReviewUrl('/roadmap')).toBe(false)

    // Same-pad navigation: incoming request (?share=requests) opens Share; approval does not
    const prevHref = window.location.href
    window.history.replaceState(null, '', '/roadmap')
    const shareHost = jest.fn()
    const unregister = registerPadSurfaceHost('share', shareHost)
    const push = jest.fn()

    try {
      const incoming = makeNotif({
        id: 'n-req-in',
        type: 'access_request',
        channel_id: null,
        message_id: null,
        action_url: '/roadmap?share=requests'
      })
      expect(buildNotificationCopyUrl(incoming, 'roadmap', spec)).toBe(
        `${window.location.origin}/roadmap?share=requests`
      )

      await openNotificationTarget({ notification: incoming, push })
      expect(shareHost).toHaveBeenCalledTimes(1)
      expect(push).not.toHaveBeenCalled()

      // Approved notice on the same pad (no ?share=) does NOT open Share
      const approved = makeNotif({
        id: 'n-req-ok',
        type: 'access_request',
        channel_id: null,
        message_id: null,
        action_url: `${window.location.origin}/roadmap`
      })
      await openNotificationTarget({ notification: approved, push })
      expect(shareHost).toHaveBeenCalledTimes(1)
      expect(push).toHaveBeenCalledWith('/roadmap')

      // Cross-pad incoming request navigates with ?share=requests intact
      const otherPad = makeNotif({
        id: 'n-req-other',
        type: 'access_request',
        channel_id: null,
        message_id: null,
        action_url: `${window.location.origin}/other-doc?share=requests`
      })
      await openNotificationTarget({ notification: otherPad, push })
      expect(push).toHaveBeenCalledWith('/other-doc?share=requests')
    } finally {
      unregister()
      window.history.replaceState(null, '', prevHref)
    }
  })

  it('preserves ?share=requests cross-pad and opens Share on same-pad push clicks without duplicating chatroom queries', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const prevHref = window.location.href
    window.history.replaceState(null, '', '/roadmap')
    const shareHost = jest.fn()
    const unregister = registerPadSurfaceHost('share', shareHost)
    const routerPushSpy = jest.spyOn(Router, 'push').mockResolvedValue(true)

    try {
      // Same-pad ?share=requests push opens Share in-place without navigating
      await notifications.openFromPush(queryClient, {
        type: 'NOTIFICATION_CLICK',
        url: `${window.location.origin}/roadmap?share=requests`
      })
      expect(shareHost).toHaveBeenCalledTimes(1)
      expect(routerPushSpy).not.toHaveBeenCalled()

      // Cross-pad ?share=requests push preserves the query string intact
      await notifications.openFromPush(queryClient, {
        type: 'NOTIFICATION_CLICK',
        url: `${window.location.origin}/other-doc?share=requests`
      })
      expect(routerPushSpy).toHaveBeenLastCalledWith('/other-doc?share=requests')

      // Cross-pad chat push keeps canonical pad.path without duplicating ?chatroom=
      await notifications.openFromPush(queryClient, {
        type: 'NOTIFICATION_CLICK',
        url: `${window.location.origin}/other-doc?chatroom=ch-9&msg_id=m-1`
      })
      expect(routerPushSpy).toHaveBeenLastCalledWith('/other-doc?chatroom=ch-9&msg_id=m-1')
    } finally {
      routerPushSpy.mockRestore()
      unregister()
      window.history.replaceState(null, '', prevHref)
    }
  })

  it('resolves padTitle from cached slug lookup for workspace-less access_request notifications', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    queryClient.setQueryData([...ownerDocumentsPrefix('user-1'), 'all'], {
      pages: [
        {
          docs: [{ documentId: 'doc-cached', slug: 'cached-spec', title: 'Cached Spec' }],
          hasMore: false
        }
      ],
      pageParams: [1]
    })

    mockGetSummary.mockResolvedValue({
      data: {
        unread_count: 1,
        unread_mention_count: 0,
        last_unread: [
          makeNotif({
            id: 'n-slug-only',
            type: 'access_request',
            workspace_id: null,
            channel_id: null,
            message_id: null,
            action_url: 'https://docs.plus/cached-spec?share=requests'
          })
        ],
        last_unread_mention: []
      },
      error: null
    })

    const { result, unmount } = renderHook(
      () => useNotificationInbox({ scope: 'all', tab: 'Unread', titleFetcher: jest.fn() }),
      { wrapper: createWrapper(queryClient) }
    )

    await waitFor(() => expect(result.current.items).toHaveLength(1))
    const ctx = result.current.resolveContext(result.current.items[0])
    expect(ctx.padSlug).toBe('cached-spec')
    expect(ctx.padTitle).toBe('Cached Spec')

    unmount()
  })
})
