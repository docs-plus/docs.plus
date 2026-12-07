import { useAuthStore } from '@stores'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen } from '@testing-library/react'

import { useDocumentsListPrefs } from '../hooks/useDocumentsListPrefs'
import DocumentsSection from './DocumentsSection'

jest.mock('next/router', () => ({
  useRouter: () => ({
    push: jest.fn(),
    asPath: '/',
    pathname: '/',
    events: { on: jest.fn(), off: jest.fn() }
  })
}))

jest.mock('../hooks/useOwnerDocuments', () => ({
  useOwnerDocuments: () => ({
    data: { pages: [{ docs: [], total: 0 }] },
    isLoading: false,
    isError: false,
    isFetching: false,
    isFetchingNextPage: false,
    fetchNextPage: jest.fn(),
    hasNextPage: false,
    refetch: jest.fn()
  })
}))

jest.mock('../hooks/useTrashedDocuments', () => ({
  useTrashedDocuments: () => ({ data: { pages: [{ docs: [], total: 0 }] } })
}))

jest.mock('@utils/supabase', () => ({
  supabaseClient: {
    auth: { getSession: async () => ({ data: { session: null } }) },
    rpc: async () => ({ data: [], error: null })
  }
}))

function SetScope({ scope }: { scope: 'owned' | 'shared' | 'joined' }) {
  const { setListScope } = useDocumentsListPrefs()
  return (
    <button type="button" onClick={() => setListScope(scope)}>
      set-scope
    </button>
  )
}

describe('DocumentsSection empty states', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
    useAuthStore.setState({
      profile: { id: 'u1', username: 'reader', full_name: 'Reader' } as never
    })
  })

  afterEach(() => {
    cleanup()
    useAuthStore.setState({ profile: null })
  })

  it('shows No shared documents yet without a Create CTA when Shared with me is empty', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <SetScope scope="shared" />
        <DocumentsSection />
      </QueryClientProvider>
    )

    act(() => {
      screen.getByRole('button', { name: 'set-scope' }).click()
    })

    expect(screen.getByText('No shared documents yet.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Create document' })).not.toBeInTheDocument()
  })

  it('keeps the Create CTA when Owned by me is empty', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <SetScope scope="owned" />
        <DocumentsSection />
      </QueryClientProvider>
    )

    act(() => {
      screen.getByRole('button', { name: 'set-scope' }).click()
    })

    expect(screen.getByText('No documents yet.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Create document' })).toBeInTheDocument()
  })
})
