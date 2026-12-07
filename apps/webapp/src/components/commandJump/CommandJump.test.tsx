import type { DocumentsListScope } from '@components/settings/documentsQueryKey'
import type { OwnedDocument } from '@components/settings/types'
import { useAuthStore, useStore } from '@stores'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { isApplePlatform } from '@utils/platform'

import { CommandJump } from './CommandJump'

const mockPush = jest.fn()

jest.mock('next/router', () => ({
  __esModule: true,
  default: { events: { on: jest.fn(), off: jest.fn() } },
  useRouter: () => ({ push: mockPush, asPath: '/', pathname: '/' })
}))

const mockUseOwnerDocuments = jest.fn()

jest.mock('@components/settings/hooks/useOwnerDocuments', () => ({
  useOwnerDocuments: (...args: unknown[]) => mockUseOwnerDocuments(...args)
}))

const ownedDoc: OwnedDocument = {
  documentId: 'own-1',
  slug: 'my-roadmap',
  title: 'My Roadmap',
  readOnly: false,
  isPrivate: false,
  isOwner: true,
  isFavorite: false,
  updatedAt: '2026-09-01T00:00:00.000Z',
  createdAt: '2026-09-01T00:00:00.000Z',
  lastOpenedAt: '2026-09-02T00:00:00.000Z'
}

const sharedDoc: OwnedDocument = {
  documentId: 'shared-1',
  slug: 'team-spec',
  title: 'Team Spec',
  readOnly: false,
  isPrivate: true,
  generalAccess: 'invite',
  myRole: 'edit',
  isOwner: false,
  isFavorite: true,
  ownerDisplay: { id: 'owner-2', full_name: 'Grace Hopper' },
  updatedAt: '2026-09-03T00:00:00.000Z',
  createdAt: '2026-09-01T00:00:00.000Z'
}

describe('CommandJump shared documents group', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = jest.fn()
  })

  beforeEach(() => {
    mockPush.mockClear()
    mockUseOwnerDocuments.mockReset()
    useAuthStore.setState({
      profile: { id: 'user-1', username: 'reader', full_name: 'Reader' } as never
    })
    useStore.setState((state) => ({
      settings: {
        ...state.settings,
        isAuthServiceAvailable: true
      }
    }))
    mockUseOwnerDocuments.mockImplementation((scope: DocumentsListScope) => {
      if (scope.scope === 'owned') {
        return {
          data: { pages: [{ docs: [ownedDoc], total: 1 }] },
          isLoading: false,
          isError: false
        }
      }
      if (scope.scope === 'shared') {
        return {
          data: { pages: [{ docs: [sharedDoc], total: 1 }] },
          isLoading: false,
          isError: false
        }
      }
      return { data: undefined, isLoading: false, isError: false }
    })
  })

  afterEach(() => {
    cleanup()
    useAuthStore.setState({ profile: null })
  })

  const openCommandJump = () => {
    const modKey = isApplePlatform() ? { metaKey: true } : { ctrlKey: true }
    fireEvent.keyDown(window, { key: 'k', shiftKey: true, ...modKey })
  }

  it('queries owned docs with lastOpenedAt_desc and shared docs separately with updatedAt_desc', () => {
    render(<CommandJump surface="home" />)

    openCommandJump()

    const calls = mockUseOwnerDocuments.mock.calls.map(([scope]) => scope as DocumentsListScope)
    expect(calls).toContainEqual({
      userId: 'user-1',
      scope: 'owned',
      searchQuery: '',
      sortKey: 'lastOpenedAt_desc'
    })
    expect(calls).toContainEqual({
      userId: 'user-1',
      scope: 'shared',
      searchQuery: '',
      sortKey: 'updatedAt_desc'
    })
    expect(calls.some((call) => call.scope === 'all')).toBe(false)

    const ownedGroup = screen.getByRole('group', { name: 'Documents' })
    expect(within(ownedGroup).getByText('My Roadmap')).toBeInTheDocument()

    const sharedGroup = screen.getByRole('group', { name: 'Shared with me' })
    expect(within(sharedGroup).getByText('Team Spec')).toBeInTheDocument()
    expect(within(sharedGroup).getByText('Can edit')).toBeInTheDocument()
    expect(within(sharedGroup).getByLabelText('Favorite')).toBeInTheDocument()
    expect(within(sharedGroup).getByLabelText('Invite only')).toBeInTheDocument()
  })

  it('navigates to a shared document when selected from the Shared with me group', async () => {
    render(<CommandJump surface="home" />)

    openCommandJump()
    const sharedGroup = screen.getByRole('group', { name: 'Shared with me' })
    fireEvent.click(within(sharedGroup).getByText('Team Spec'))

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/team-spec'))
  })

  it('shows Invite only lock on owned Invite only pads and surfaces single-scope load errors', () => {
    mockUseOwnerDocuments.mockImplementation((scope: DocumentsListScope) => {
      if (scope.scope === 'owned') {
        return {
          data: {
            pages: [{ docs: [{ ...ownedDoc, isPrivate: true, generalAccess: 'invite' }], total: 1 }]
          },
          isLoading: false,
          isError: false
        }
      }
      if (scope.scope === 'shared') {
        return { data: undefined, isLoading: false, isError: true }
      }
      return { data: undefined, isLoading: false, isError: false }
    })

    render(<CommandJump surface="home" />)
    openCommandJump()

    const ownedGroup = screen.getByRole('group', { name: 'Documents' })
    expect(within(ownedGroup).getByLabelText('Invite only')).toBeInTheDocument()
    expect(screen.getByText('Could not load shared documents.')).toBeInTheDocument()
  })
})
