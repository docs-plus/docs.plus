import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { TNotification } from '@types'
import type { ReactNode } from 'react'

const mockGetUnreadCounts = jest.fn()
const mockMarkRead = jest.fn()
const mockHubSubscribe = jest.fn()
const mockWriteAppBadge = jest.fn()
const mockToastError = jest.fn()

let hubEvents: Record<string, (payload: unknown) => void> = {}

jest.mock('@api', () => ({
  getUnreadNotificationCounts: (arg: unknown) => mockGetUnreadCounts(arg),
  getUnreadCountsByWorkspace: jest.fn(async () => ({})),
  getNotificationsSummary: jest.fn(async () => ({
    data: {
      unread_count: 0,
      unread_mention_count: 0,
      last_unread: [],
      last_unread_mention: []
    },
    error: null
  })),
  getPaginatedLastReadNotifications: jest.fn(async () => ({ data: [], error: null })),
  getUnreadNotificationsPaginated: jest.fn(async () => ({ data: [], error: null })),
  markNotificationAsRead: (id: string) => mockMarkRead(id),
  markNotificationAsUnread: jest.fn(async () => ({ error: null })),
  markAllNotificationsAsRead: jest.fn(async () => ({ data: 0, error: null }))
}))

jest.mock('@utils/supabase/subscribePrivateTopic', () => ({
  privateTopicHub: {
    subscribe: (topic: string, opts: { events: Record<string, (payload: unknown) => void> }) => {
      hubEvents = opts.events
      mockHubSubscribe(topic, opts)
      return jest.fn()
    }
  }
}))

jest.mock('@utils/appBadge', () => ({
  writeAppBadge: (count: number) => mockWriteAppBadge(count)
}))

jest.mock('@components/toast', () => ({
  Error: (msg: string) => mockToastError(msg)
}))

let activeUserId: string | undefined = 'user-1'
jest.mock('@stores', () => ({
  useAuthStore: Object.assign(
    (select: (s: unknown) => unknown) =>
      select({ profile: activeUserId ? { id: activeUserId } : null }),
    {
      getState: () => ({ profile: activeUserId ? { id: activeUserId } : null })
    }
  )
}))

import {
  bindNotificationQueryClient,
  isDirectNotificationType,
  notificationKeys,
  resetNotificationClient,
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotificationCounts
} from './notificationClient'

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  }
}

describe('notificationClient', () => {
  beforeEach(() => {
    activeUserId = 'user-1'
    hubEvents = {}
    mockGetUnreadCounts.mockReset()
    mockMarkRead.mockReset()
    mockHubSubscribe.mockReset()
    mockWriteAppBadge.mockReset()
    mockToastError.mockReset()
  })

  it('classifies direct interrupts vs passive updates per R10 Part B', () => {
    expect(isDirectNotificationType('mention')).toBe(true)
    expect(isDirectNotificationType('reply')).toBe(true)
    expect(isDirectNotificationType('channel_event')).toBe(true)
    expect(isDirectNotificationType('system_alert')).toBe(true)

    expect(isDirectNotificationType('content_change')).toBe(false)
    expect(isDirectNotificationType('reaction')).toBe(false)
    expect(isDirectNotificationType('message')).toBe(false)
  })

  it('opens zero Realtime topics in poll mode (Home) and mirrors account counts to appBadge', async () => {
    mockGetUnreadCounts.mockResolvedValue({ direct: 2, passive: 3 })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const unbind = bindNotificationQueryClient(queryClient)

    const { result, unmount } = renderHook(
      () => useNotificationCounts({ workspaceId: null, mode: 'poll' }),
      { wrapper: createWrapper(queryClient) }
    )

    await waitFor(() => {
      expect(result.current.account).toEqual({ direct: 2, passive: 3 })
    })
    expect(mockHubSubscribe).not.toHaveBeenCalled()
    expect(mockWriteAppBadge).toHaveBeenCalledWith(5)

    unmount()
    unbind()
  })

  it('dedupes local mark-as-read against realtime UPDATE echo and rolls back on RPC failure', async () => {
    mockGetUnreadCounts.mockResolvedValue({ direct: 2, passive: 0 })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const unbind = bindNotificationQueryClient(queryClient)

    const { result: countsHook, unmount: unmountCounts } = renderHook(
      () => useNotificationCounts({ workspaceId: 'ws-1', mode: 'realtime' }),
      { wrapper: createWrapper(queryClient) }
    )
    const { result: markReadHook, unmount: unmountMark } = renderHook(
      () => useMarkNotificationRead(),
      { wrapper: createWrapper(queryClient) }
    )

    await waitFor(() => {
      expect(countsHook.current.account.direct).toBe(2)
    })
    expect(mockHubSubscribe).toHaveBeenCalledWith('notifications:user-1', expect.anything())

    const notif = {
      id: 'n-1',
      type: 'mention',
      workspace_id: 'ws-1',
      channel_id: 'ch-1',
      readed_at: null,
      created_at: '2026-12-02T00:00:00Z',
      message_id: 'm-1',
      message_preview: 'hi',
      action_url: null,
      sender: { id: 'u2', username: 'bob', avatar_url: null, avatar_updated_at: null }
    } as TNotification

    // Success path: optimistic -1, echoing Realtime UPDATE must NOT double-decrement.
    mockMarkRead.mockResolvedValueOnce({ error: null })
    await act(async () => {
      await markReadHook.current.mutateAsync(notif)
    })
    expect(queryClient.getQueryData(notificationKeys.counts('user-1', null))).toEqual({
      direct: 1,
      passive: 0
    })

    act(() => {
      hubEvents.UPDATE?.({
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
      await markReadHook.current.mutateAsync({ ...notif, id: 'n-2' }).catch(() => {})
    })
    expect(queryClient.getQueryData(notificationKeys.counts('user-1', null))).toEqual({
      direct: 1,
      passive: 0
    })
    expect(mockToastError).toHaveBeenCalledTimes(1)

    // Sign-out reset clears cache and zeroes app badge.
    resetNotificationClient(queryClient)
    expect(queryClient.getQueryData(notificationKeys.counts('user-1', null))).toBeUndefined()
    expect(mockWriteAppBadge).toHaveBeenLastCalledWith(0)

    unmountMark()
    unmountCounts()
    unbind()
  })

  it('does not corrupt other workspaces when a channel-scoped Realtime event omits workspace_id', async () => {
    mockGetUnreadCounts.mockResolvedValue({ direct: 1, passive: 0 })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    queryClient.setQueryData(notificationKeys.counts('user-1', 'ws-other'), {
      direct: 0,
      passive: 0
    })

    const { unmount } = renderHook(
      () => useNotificationCounts({ workspaceId: 'ws-1', mode: 'realtime' }),
      { wrapper: createWrapper(queryClient) }
    )
    await waitFor(() => {
      expect(queryClient.getQueryData(notificationKeys.counts('user-1', null))).toEqual({
        direct: 1,
        passive: 0
      })
    })

    act(() => {
      hubEvents.INSERT?.({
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
  })

  it('updates cached All docs summary when marking a single workspace read', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const notifWs1 = {
      id: 'n-ws1',
      type: 'mention',
      workspace_id: 'ws-1',
      channel_id: 'ch-1',
      readed_at: null
    } as TNotification
    const notifWs2 = {
      id: 'n-ws2',
      type: 'reply',
      workspace_id: 'ws-2',
      channel_id: 'ch-2',
      readed_at: null
    } as TNotification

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

    const { result, unmount } = renderHook(() => useMarkAllNotificationsRead('ws-1'), {
      wrapper: createWrapper(queryClient)
    })

    await act(async () => {
      await result.current.mutateAsync('ws-1')
    })

    expect(queryClient.getQueryData(notificationKeys.summary('user-1', null))).toEqual({
      unread_count: 1,
      unread_mention_count: 0,
      last_unread: [notifWs2],
      last_unread_mention: []
    })
    unmount()
  })
})
