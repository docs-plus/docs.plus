import { GlobalDialog } from '@components/ui/GlobalDialog'
import { useSheetStore, useStore } from '@stores'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { makeDocumentsKey } from '../documentsQueryKey'
import type { DocumentsPage, OwnedDocument } from '../types'
import DocumentRowMenu, { DocumentRowMenuSheet, type DocumentRowMenuProps } from './DocumentRowMenu'

const mockRpc = jest.fn(async () => ({ data: true, error: null }))

jest.mock('@utils/supabase', () => ({
  supabaseClient: {
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'tok-1' } } })
    },
    rpc: (...args: unknown[]) => mockRpc(...args)
  }
}))

const baseDoc: OwnedDocument = {
  documentId: 'd1',
  slug: 'd1',
  title: 'Doc',
  readOnly: false,
  isPrivate: false,
  generalAccess: 'edit',
  isFavorite: false,
  updatedAt: '2026-09-01T00:00:00.000Z',
  createdAt: '2026-09-01T00:00:00.000Z'
}

const props: DocumentRowMenuProps = {
  doc: baseDoc,
  scope: { userId: 'u1', scope: 'all', searchQuery: '', sortKey: 'updatedAt_desc' },
  isOwner: true
}

const createClient = () =>
  new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })

const openSheet = () => {
  useSheetStore.getState().openSheet('documentRowMenu', props)
  render(
    <QueryClientProvider client={createClient()}>
      <DocumentRowMenuSheet {...props} />
    </QueryClientProvider>
  )
}

const renderSheet = (
  override: Partial<DocumentRowMenuProps> = {},
  client: QueryClient = createClient()
) => {
  const merged: DocumentRowMenuProps = {
    ...props,
    ...override,
    doc: { ...props.doc, ...override.doc },
    scope: { ...props.scope, ...override.scope }
  }
  useSheetStore.getState().openSheet('documentRowMenu', merged)
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <DocumentRowMenuSheet {...merged} />
        <GlobalDialog />
      </QueryClientProvider>
    )
  }
}

// Settings and the sheet both dismiss on a document keydown. Reaching it closes both.
describe('DocumentRowMenuSheet Escape', () => {
  const settingsDismiss = jest.fn()
  beforeEach(() => document.addEventListener('keydown', settingsDismiss))
  afterEach(() => {
    cleanup()
    document.removeEventListener('keydown', settingsDismiss)
    settingsDismiss.mockClear()
    useStore.getState().closeDialog()
    useSheetStore.getState().closeSheet()
  })

  it('closes only the sheet, and never reaches the Settings dismiss', () => {
    openSheet()
    fireEvent.keyDown(document.body, { key: 'Escape' })

    expect(useSheetStore.getState().activeSheet).toBeNull()
    expect(settingsDismiss).not.toHaveBeenCalled()
  })

  it('keeps the sheet open while a confirm is open', () => {
    openSheet()
    useStore.getState().openDialog(null)
    fireEvent.keyDown(document.body, { key: 'Escape' })

    expect(useSheetStore.getState().activeSheet).toBe('documentRowMenu')
  })
})

describe('DocumentRowMenuSheet actions across owned, shared, and joined rows', () => {
  const realFetch = global.fetch
  const restApiUrl = process.env.NEXT_PUBLIC_RESTAPI_URL

  beforeAll(() => {
    process.env.NEXT_PUBLIC_RESTAPI_URL = 'http://rest.test/api'
  })

  afterAll(() => {
    global.fetch = realFetch
    process.env.NEXT_PUBLIC_RESTAPI_URL = restApiUrl
  })

  afterEach(() => {
    cleanup()
    useStore.getState().closeDialog()
    useSheetStore.getState().closeSheet()
    global.fetch = realFetch
  })

  it('exposes Duplicate on joined public read-only rows without owner or shared controls', () => {
    renderSheet({
      isOwner: false,
      doc: { ...baseDoc, isOwner: false, isPrivate: false, readOnly: true, generalAccess: 'view' }
    })

    expect(screen.getByRole('button', { name: 'Open in new tab' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Duplicate' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Rename' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Favorite/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Leave document' })).not.toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Private' })).not.toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Read-only' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
  })

  it('enables Copy link and omits legacy Private and Read-only toggles on owned Invite only rows', () => {
    renderSheet({
      isOwner: true,
      doc: { ...baseDoc, isPrivate: true, generalAccess: 'invite' }
    })

    expect(screen.getByRole('button', { name: 'Open in new tab' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rename' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Duplicate' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Favorite' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Leave document' })).not.toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Private' })).not.toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Read-only' })).not.toBeInTheDocument()
  })

  it('shows Copy link, Favorite, Duplicate, and Leave document on shared Invite only rows', () => {
    renderSheet({
      isOwner: false,
      scope: { userId: 'u1', scope: 'shared', searchQuery: '', sortKey: 'updatedAt_desc' },
      doc: {
        ...baseDoc,
        isOwner: false,
        isPrivate: true,
        generalAccess: 'invite',
        myRole: 'edit'
      }
    })

    expect(screen.getByRole('button', { name: 'Open in new tab' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Duplicate' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Favorite' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Leave document' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Rename' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Private' })).not.toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Read-only' })).not.toBeInTheDocument()
  })

  it('toggles Favorite on a shared row via the favorite endpoint', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ success: true, data: { documentId: 'd1', isFavorite: true } })
    }))
    global.fetch = fetchMock as unknown as typeof fetch

    renderSheet({
      isOwner: false,
      doc: { ...baseDoc, isOwner: false, myRole: 'comment', isFavorite: false }
    })

    fireEvent.click(screen.getByRole('button', { name: 'Favorite' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(fetchMock).toHaveBeenCalledWith(
      'http://rest.test/api/documents/d1/favorite',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ favorite: true })
      })
    )
  })

  it('confirms Leave document on Invite only rows, calls grants/me DELETE, and removes the row from cache', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ success: true, data: { revoked: true } })
    }))
    global.fetch = fetchMock as unknown as typeof fetch

    const sharedDoc: OwnedDocument = {
      ...baseDoc,
      documentId: 'shared-1',
      slug: 'shared-1',
      title: 'Team Notes',
      isOwner: false,
      isPrivate: true,
      generalAccess: 'invite',
      myRole: 'edit'
    }
    const client = createClient()
    const sharedKey = makeDocumentsKey({
      userId: 'u1',
      scope: 'shared',
      searchQuery: '',
      sortKey: 'updatedAt_desc'
    })
    const allKey = makeDocumentsKey({
      userId: 'u1',
      scope: 'all',
      searchQuery: '',
      sortKey: 'updatedAt_desc'
    })
    const seeded = { pages: [{ total: 1, docs: [sharedDoc] }], pageParams: [0] }
    client.setQueryData(sharedKey, seeded)
    client.setQueryData(allKey, seeded)

    renderSheet(
      {
        isOwner: false,
        scope: { userId: 'u1', scope: 'shared', searchQuery: '', sortKey: 'updatedAt_desc' },
        doc: sharedDoc
      },
      client
    )

    fireEvent.click(screen.getByRole('button', { name: 'Leave document' }))

    expect(
      screen.getByText(/This document is Invite only\. You will lose access right away/)
    ).toBeInTheDocument()

    const confirmButtons = screen.getAllByRole('button', { name: 'Leave document' })
    fireEvent.click(confirmButtons[confirmButtons.length - 1])

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(fetchMock).toHaveBeenCalledWith(
      'http://rest.test/api/documents/shared-1/grants/me',
      expect.objectContaining({
        method: 'DELETE',
        headers: expect.objectContaining({ token: 'tok-1' })
      })
    )

    await waitFor(() => {
      const sharedData = client.getQueryData<{ pages: DocumentsPage[] }>(sharedKey)
      const allData = client.getQueryData<{ pages: DocumentsPage[] }>(allKey)
      expect(sharedData?.pages[0].docs).toEqual([])
      expect(allData?.pages[0].docs).toEqual([])
    })
    expect(client.getQueryState(sharedKey)?.isInvalidated).toBe(true)
    expect(client.getQueryState(allKey)?.isInvalidated).toBe(true)
  })

  it('explains link access fallback when leaving a public shared document', () => {
    renderSheet({
      isOwner: false,
      doc: {
        ...baseDoc,
        title: 'Public Guide',
        isOwner: false,
        isPrivate: false,
        generalAccess: 'view',
        myRole: 'edit'
      }
    })

    fireEvent.click(screen.getByRole('button', { name: 'Leave document' }))

    expect(
      screen.getByText(/still open it with the link using its general access level/)
    ).toBeInTheDocument()
  })

  it('renders Leave document and omits legacy access checkboxes in desktop dropdown menu', async () => {
    render(
      <QueryClientProvider client={createClient()}>
        <DocumentRowMenu
          doc={{
            ...baseDoc,
            isOwner: false,
            isPrivate: true,
            generalAccess: 'invite',
            myRole: 'full'
          }}
          scope={{ userId: 'u1', scope: 'shared', searchQuery: '', sortKey: 'updatedAt_desc' }}
          isOwner={false}
        />
      </QueryClientProvider>
    )

    const triggers = screen.getAllByRole('button', { name: 'Document actions for “Doc”' })
    fireEvent.click(triggers[triggers.length - 1])

    expect(await screen.findByRole('menuitem', { name: 'Copy link' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Favorite' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Leave document' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Private' })).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Read-only' })).not.toBeInTheDocument()
  })
})
