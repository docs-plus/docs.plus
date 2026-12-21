import {
  documentFavoriteKey,
  makeDocumentsKey,
  MERGED_DOCUMENTS_SORT
} from '@components/settings/documentsQueryKey'
import type { OwnedDocument } from '@components/settings/types'
import { useAuthStore } from '@stores'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'

let apiModuleEvaluated = false
let documentOperationsEvaluated = false

const mockGetDocumentFollowState = jest.fn(async () => ({
  data: true as boolean | null,
  error: null
}))
const mockSetDocumentFollow = jest.fn(async () => ({ data: true, error: null }))
const mockToggleFavorite = jest.fn(async (_input: unknown) => true)
const mockGetSession = jest.fn(async () => ({ data: { session: { access_token: 'tok-1' } } }))

jest.mock('@utils/supabase', () => ({
  supabaseClient: {
    auth: {
      getSession: () => mockGetSession()
    }
  }
}))

jest.mock('@api', () => {
  apiModuleEvaluated = true
  return {
    getDocumentFollowState: (...args: unknown[]) => mockGetDocumentFollowState(...args),
    setDocumentFollow: (...args: unknown[]) => mockSetDocumentFollow(...args)
  }
})

jest.mock('@services/documentOperations', () => {
  documentOperationsEvaluated = true
  return {
    documentOperations: {
      toggleFavorite: (input: unknown) => mockToggleFavorite(input)
    }
  }
})

jest.mock('@components/toast', () => ({
  Success: jest.fn(),
  Error: jest.fn()
}))

import { useOpenPadMembership } from './useOpenPadMembership'

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }
function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client: queryClient }, children)
  }
}

const sampleDoc: OwnedDocument = {
  documentId: 'doc-1',
  slug: 'q4-plan',
  title: 'Q4 Plan',
  readOnly: false,
  isPrivate: false,
  isOwner: true,
  isFavorite: true,
  updatedAt: '2026-11-01T00:00:00.000Z',
  createdAt: '2026-10-01T00:00:00.000Z'
}

describe('useOpenPadMembership & lazy documentFollow', () => {
  const realFetch = global.fetch

  beforeEach(() => {
    mockGetDocumentFollowState.mockClear()
    mockSetDocumentFollow.mockClear()
    mockToggleFavorite.mockReset().mockResolvedValue(true)
    mockGetSession.mockClear()
    useAuthStore.setState({ profile: null })
    global.fetch = jest.fn() as unknown as typeof fetch
  })

  afterEach(() => {
    cleanup()
    global.fetch = realFetch
    useAuthStore.setState({ profile: null })
  })

  it('never eagerly touches Supabase, @api, or documentOperations when importing documentFollow or useOpenPadMembership', () => {
    expect(apiModuleEvaluated).toBe(false)
    expect(documentOperationsEvaluated).toBe(false)

    // Unmock `@utils/supabase` and clear all Supabase env vars: both modules (plus transitive
    // `useOwnerDocuments` -> `restApi`) must import cleanly without creating a Supabase client.
    const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
    const prevAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    const prevPublishable = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
    delete process.env.NEXT_PUBLIC_SUPABASE_URL
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
    try {
      jest.isolateModules(() => {
        jest.unmock('@utils/supabase')
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const followMod = require('@services/documentFollow')
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const membershipMod = require('./useOpenPadMembership')
        expect(typeof followMod.useDocumentFollow).toBe('function')
        expect(typeof followMod.updateDocumentFollow).toBe('function')
        expect(typeof membershipMod.useOpenPadMembership).toBe('function')
      })
    } finally {
      if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL
      else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl
      if (prevAnon === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
      else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevAnon
      if (prevPublishable === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
      else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = prevPublishable
    }
    expect(apiModuleEvaluated).toBe(false)
    expect(mockGetSession).not.toHaveBeenCalled()
  })

  it('stays inert and never throws when rendered outside a QueryClientProvider', () => {
    const { result } = renderHook(() =>
      useOpenPadMembership({
        documentId: 'doc-1',
        userId: 'u1',
        listEnabled: true,
        followEnabled: true
      })
    )

    expect(result.current.docsList).toEqual([])
    expect(result.current.isFavorite).toBe(false)
    expect(result.current.isFollowing).toBe(false)
    expect(result.current.canToggleFollow).toBe(false)
    expect(global.fetch).not.toHaveBeenCalled()
    expect(mockGetDocumentFollowState).not.toHaveBeenCalled()
  })

  it('reads isFavorite from the warm shared Merged list cache and reacts to optimistic documentFavoriteKey updates', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const mergedKey = makeDocumentsKey({
      userId: 'u1',
      scope: 'all',
      searchQuery: '',
      sortKey: MERGED_DOCUMENTS_SORT
    })
    queryClient.setQueryData(mergedKey, {
      pages: [{ docs: [sampleDoc], total: 1 }],
      pageParams: [0]
    })

    const { result } = renderHook(
      () =>
        useOpenPadMembership({
          documentId: 'doc-1',
          userId: 'u1',
          listEnabled: true,
          followEnabled: false
        }),
      { wrapper: createWrapper(queryClient) }
    )

    // Hits the shared Merged list cache immediately without issuing a network request.
    expect(result.current.isFavorite).toBe(true)
    expect(result.current.docsList).toEqual([sampleDoc])
    expect(global.fetch).not.toHaveBeenCalled()
    expect(mockGetDocumentFollowState).not.toHaveBeenCalled()

    // Direct optimistic cache update takes precedence as soon as React Query notifies observers.
    act(() => {
      queryClient.setQueryData(documentFavoriteKey('u1', 'doc-1'), false)
    })
    await waitFor(() => expect(result.current.isFavorite).toBe(false))

    // Toggling favorite lazily imports `documentOperations` only on invocation.
    await act(async () => {
      await result.current.toggleFavorite()
    })
    expect(documentOperationsEvaluated).toBe(true)
    expect(mockToggleFavorite).toHaveBeenCalledWith({
      queryClient,
      userId: 'u1',
      documentId: 'doc-1',
      favorite: true
    })
  })

  it('isolates in-flight Favorite pending state per document across A -> B -> A switches and handles unmount cleanly', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const reqA = createDeferred<boolean>()
    const reqB = createDeferred<boolean>()
    mockToggleFavorite.mockImplementation((input: unknown) => {
      const { documentId } = input as { documentId: string }
      return documentId === 'doc-A' ? reqA.promise : reqB.promise
    })

    const { result, rerender, unmount } = renderHook(
      ({ documentId }: { documentId: string }) =>
        useOpenPadMembership({
          documentId,
          userId: 'u1',
          listEnabled: false,
          followEnabled: false
        }),
      {
        initialProps: { documentId: 'doc-A' },
        wrapper: createWrapper(queryClient)
      }
    )

    // Start in-flight toggle on Pad A.
    let promiseA!: Promise<void>
    act(() => {
      promiseA = result.current.toggleFavorite()
    })
    expect(result.current.favoritePending).toBe(true)

    // Switch to Pad B: B is independent and toggles + settles without disturbing A's pending state.
    rerender({ documentId: 'doc-B' })
    expect(result.current.favoritePending).toBe(false)

    let promiseB!: Promise<void>
    act(() => {
      promiseB = result.current.toggleFavorite()
    })
    expect(result.current.favoritePending).toBe(true)

    await act(async () => {
      reqB.resolve(true)
      await promiseB
    })
    expect(result.current.favoritePending).toBe(false)

    // Switch back to Pad A while Request A is still in flight: A must still be pending and dedupe clicks.
    rerender({ documentId: 'doc-A' })
    expect(result.current.favoritePending).toBe(true)
    await act(async () => {
      await result.current.toggleFavorite()
    })
    expect(mockToggleFavorite).toHaveBeenCalledTimes(2)

    // Unmount while Request A is still in flight: settling after unmount must not throw or warn.
    unmount()
    await act(async () => {
      reqA.resolve(true)
      await promiseA
    })
  })

  it('lazily hydrates Follow only when followEnabled becomes true, respects explicit null userId, and toggles via lazy @api', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    useAuthStore.setState({ profile: { id: 'store-user' } as never })

    // Explicit `userId: null` (or `''`) must NOT fall back to `useAuthStore` profile.
    const { result: anonResult } = renderHook(
      () =>
        useOpenPadMembership({
          documentId: 'doc-1',
          userId: null,
          listEnabled: false,
          followEnabled: true
        }),
      { wrapper: createWrapper(queryClient) }
    )
    expect(anonResult.current.isFollowing).toBe(false)
    expect(anonResult.current.canToggleFollow).toBe(false)
    expect(mockGetDocumentFollowState).not.toHaveBeenCalled()

    const { result, rerender } = renderHook(
      ({ followEnabled }: { followEnabled: boolean }) =>
        useOpenPadMembership({
          documentId: 'doc-1',
          userId: 'u1',
          listEnabled: false,
          followEnabled
        }),
      {
        initialProps: { followEnabled: false },
        wrapper: createWrapper(queryClient)
      }
    )

    expect(result.current.isFollowing).toBe(false)
    expect(result.current.canToggleFollow).toBe(false)
    expect(mockGetDocumentFollowState).not.toHaveBeenCalled()

    rerender({ followEnabled: true })

    await waitFor(() => {
      expect(result.current.isFollowing).toBe(true)
      expect(result.current.canToggleFollow).toBe(true)
    })
    expect(apiModuleEvaluated).toBe(true)
    expect(mockGetDocumentFollowState).toHaveBeenCalledWith({ documentId: 'doc-1' })

    await act(async () => {
      await result.current.toggleFollow()
    })
    expect(mockSetDocumentFollow).toHaveBeenCalledWith({ documentId: 'doc-1', follow: false })
  })
})
