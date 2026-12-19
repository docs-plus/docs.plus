import { useDocumentFollow } from '@services/documentFollow'
import { useAuthStore, useChatStore, useStore } from '@stores'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'

import usePadSession from './usePadSession'

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }
function mockDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

const mockChannelCalls: Array<{ documentId: string; answer: Deferred<{ data: unknown[] }> }> = []
const mockJoinCalls: Array<{ documentId: string; answer: Deferred<{ error: unknown }> }> = []
const mockGetDocumentFollowState = jest.fn(async () => ({ data: false, error: null }))
const mockSetDocumentFollow = jest.fn(async () => ({ data: true, error: null }))

jest.mock('@api', () => ({
  getChannels: (documentId: string) => {
    const answer = mockDeferred<{ data: unknown[] }>()
    mockChannelCalls.push({ documentId, answer })
    return answer.promise
  },
  getChannelsWithMessageCounts: jest.fn(),
  joinWorkspace: ({ workspaceId }: { workspaceId: string }) => {
    const answer = mockDeferred<{ error: unknown }>()
    mockJoinCalls.push({ documentId: workspaceId, answer })
    return answer.promise
  },
  getDocumentFollowState: (...args: unknown[]) => mockGetDocumentFollowState(...args),
  setDocumentFollow: (...args: unknown[]) => mockSetDocumentFollow(...args)
}))

jest.mock('@components/toast', () => ({
  Success: jest.fn(),
  Error: jest.fn()
}))

jest.mock('./useTouchDocumentOpened', () => () => {})
jest.mock('@utils/logger', () => ({ logger: { error: () => {} } }))

const pad = (documentId: string) => ({
  documentId,
  slug: documentId,
  title: '',
  isPrivate: false,
  keywords: [],
  docClientId: ''
})
const flush = () => act(async () => {})
const lastFor = <T extends { documentId: string }>(calls: T[], documentId: string) =>
  calls.filter((c) => c.documentId === documentId).at(-1)!
const channelIds = () => [...useChatStore.getState().channels.keys()]

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client: queryClient }, children)
  }
}

beforeEach(() => {
  mockChannelCalls.length = 0
  mockJoinCalls.length = 0
  mockGetDocumentFollowState.mockClear()
  mockSetDocumentFollow.mockClear()
  window.history.replaceState(null, '', '/doc-a')
  useAuthStore.setState({ profile: { id: 'u1' } as never, loading: false })
  useStore.setState((s) => ({
    settings: { ...s.settings, workspaceJoin: 'pending' }
  }))
  useChatStore.getState().resetPadChatState()
})

describe('usePadSession', () => {
  it('never marks B joined from a late join answer for A', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { rerender } = renderHook(({ doc }) => usePadSession(doc), {
      initialProps: { doc: pad('A') },
      wrapper: createWrapper(queryClient)
    })
    await act(async () => lastFor(mockChannelCalls, 'A').answer.resolve({ data: [] }))
    expect(lastFor(mockJoinCalls, 'A')).toBeDefined()

    rerender({ doc: pad('B') })
    await act(async () => lastFor(mockChannelCalls, 'B').answer.resolve({ data: [] }))
    await act(async () => lastFor(mockJoinCalls, 'A').answer.resolve({ error: null }))
    expect(useStore.getState().settings.workspaceJoin).toBe('pending')

    await act(async () => lastFor(mockJoinCalls, 'B').answer.resolve({ error: null }))
    expect(useStore.getState().settings.workspaceJoin).toBe('joined')
  })

  it('drops a late channel answer for B after a quick A to B to A', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { rerender } = renderHook(({ doc }) => usePadSession(doc), {
      initialProps: { doc: pad('A') },
      wrapper: createWrapper(queryClient)
    })
    await act(async () => lastFor(mockChannelCalls, 'A').answer.resolve({ data: [{ id: 'a1' }] }))
    expect(channelIds()).toEqual(['a1'])

    rerender({ doc: pad('B') })
    await flush()
    rerender({ doc: pad('A') })
    await flush()
    expect(channelIds()).toEqual([])

    await act(async () => lastFor(mockChannelCalls, 'B').answer.resolve({ data: [{ id: 'b1' }] }))
    expect(channelIds()).toEqual([])
    await act(async () => lastFor(mockChannelCalls, 'A').answer.resolve({ data: [{ id: 'a1' }] }))
    expect(channelIds()).toEqual(['a1'])
  })

  it('seeds document follow cache on ?follow=1 so DocumentSettingsPanel reads following: true immediately', async () => {
    window.history.replaceState(null, '', '/doc-a?follow=1')
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = createWrapper(queryClient)

    renderHook(() => usePadSession(pad('A')), { wrapper })
    await act(async () => lastFor(mockChannelCalls, 'A').answer.resolve({ data: [] }))
    await act(async () => lastFor(mockJoinCalls, 'A').answer.resolve({ error: null }))
    await flush()

    expect(mockSetDocumentFollow).toHaveBeenCalledWith({ documentId: 'A', follow: true })
    expect(window.location.search).toBe('')

    // Opening DocumentSettingsPanel immediately reads `following: true` from the fresh cache without a network read.
    const { result: followHook } = renderHook(
      () => useDocumentFollow({ documentId: 'A', enabled: true }),
      { wrapper }
    )
    expect(followHook.current.following).toBe(true)
    expect(followHook.current.isMember).toBe(true)
    expect(mockGetDocumentFollowState).not.toHaveBeenCalled()
  })

  it('marks workspaceJoin as banned when join_workspace raises 42501 Removed from chat (#832)', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    renderHook(() => usePadSession(pad('A')), { wrapper: createWrapper(queryClient) })

    await act(async () => lastFor(mockChannelCalls, 'A').answer.resolve({ data: [] }))
    await act(async () =>
      lastFor(mockJoinCalls, 'A').answer.resolve({
        error: { code: '42501', message: 'Removed from chat' }
      })
    )

    expect(useStore.getState().settings.workspaceJoin).toBe('banned')
  })
})
