import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'

import type { DocumentsListScope } from '../documentsQueryKey'
import type { DocumentMembersEntry } from '../hooks/useDocumentMembers'
import type { OwnedDocument } from '../types'
import DocumentGridTile from './DocumentGridTile'
import DocumentListRow from './DocumentListRow'

jest.mock('next/router', () => ({
  useRouter: () => ({ push: jest.fn(), asPath: '/', pathname: '/' })
}))

jest.mock('@utils/supabase', () => ({
  supabaseClient: {
    auth: { getSession: async () => ({ data: { session: null } }) },
    rpc: async () => ({ data: true, error: null })
  }
}))

const scope: DocumentsListScope = {
  userId: 'u1',
  scope: 'shared',
  searchQuery: '',
  sortKey: 'updatedAt_desc'
}

const members: DocumentMembersEntry = {
  member_count: 4,
  previews: [
    { member_id: 'm1', display_name: 'Alice', avatar_url: null, avatar_updated_at: null },
    { member_id: 'm2', display_name: 'Bob', avatar_url: null, avatar_updated_at: null }
  ]
}

const makeSharedDoc = (overrides: Partial<OwnedDocument> = {}): OwnedDocument => ({
  documentId: 'shared-1',
  slug: 'shared-doc',
  title: 'Architecture Notes',
  readOnly: false,
  isPrivate: true,
  generalAccess: 'invite',
  myRole: 'edit',
  isOwner: false,
  isFavorite: true,
  ownerId: 'owner-1',
  ownerDisplay: {
    id: 'owner-1',
    full_name: 'Ada Lovelace',
    username: 'ada',
    avatar_url: null
  },
  preview: {
    heading: 'Architecture Notes',
    lines: ['Shared summary line']
  },
  updatedAt: '2026-09-01T00:00:00.000Z',
  createdAt: '2026-09-01T00:00:00.000Z',
  ...overrides
})

const createClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })

describe('DocumentListRow shared document display', () => {
  it('shows owner name, role badge, Invite only lock, Favorite star, and hides Visitors on shared rows', () => {
    render(
      <QueryClientProvider client={createClient()}>
        <ul>
          <DocumentListRow
            doc={makeSharedDoc()}
            scope={scope}
            members={members}
            index={0}
            isActive
            onActivate={jest.fn()}
            onDelete={jest.fn()}
          />
        </ul>
      </QueryClientProvider>
    )

    expect(screen.getByText('Architecture Notes')).toBeInTheDocument()
    expect(screen.getByText('Ada Lovelace')).toBeInTheDocument()
    expect(screen.getByText('Can edit')).toBeInTheDocument()
    expect(screen.getByLabelText('Invite only')).toBeInTheDocument()
    expect(screen.getByLabelText('Favorite')).toBeInTheDocument()
    expect(screen.queryByLabelText('Private')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: '4 people have this document' })
    ).not.toBeInTheDocument()
  })

  it.each([
    ['full', 'Full access'],
    ['edit', 'Can edit'],
    ['comment', 'Can comment'],
    ['view', 'Can view']
  ] as const)('renders the %s role badge as %s', (myRole, expectedLabel) => {
    render(
      <QueryClientProvider client={createClient()}>
        <ul>
          <DocumentListRow
            doc={makeSharedDoc({ myRole })}
            scope={scope}
            members={members}
            index={0}
            isActive
            onActivate={jest.fn()}
            onDelete={jest.fn()}
          />
        </ul>
      </QueryClientProvider>
    )

    expect(screen.getByText(expectedLabel)).toBeInTheDocument()
  })

  it('shows Visitors and Invite only lock label on owned rows', () => {
    render(
      <QueryClientProvider client={createClient()}>
        <ul>
          <DocumentListRow
            doc={makeSharedDoc({
              isOwner: true,
              myRole: undefined,
              isPrivate: true,
              generalAccess: 'invite'
            })}
            scope={{ ...scope, scope: 'owned' }}
            members={members}
            index={0}
            isActive
            onActivate={jest.fn()}
            onDelete={jest.fn()}
          />
        </ul>
      </QueryClientProvider>
    )

    expect(screen.getByRole('button', { name: '4 people have this document' })).toBeInTheDocument()
    expect(screen.getByLabelText('Invite only')).toBeInTheDocument()
    expect(screen.queryByLabelText('Private')).not.toBeInTheDocument()
  })
})

describe('DocumentGridTile shared document display', () => {
  it('renders preview paper, owner name, role badge, Invite only lock, and hides Visitors on shared cards', () => {
    render(
      <QueryClientProvider client={createClient()}>
        <DocumentGridTile
          doc={makeSharedDoc({ myRole: 'full' })}
          scope={scope}
          members={members}
          index={0}
          isActive
          onActivate={jest.fn()}
          onDelete={jest.fn()}
        />
      </QueryClientProvider>
    )

    expect(screen.getByText('Shared summary line')).toBeInTheDocument()
    expect(screen.getByText('Ada Lovelace')).toBeInTheDocument()
    expect(screen.getByText('Full access')).toBeInTheDocument()
    expect(screen.getByLabelText('Invite only')).toBeInTheDocument()
    expect(screen.getByLabelText('Favorite')).toBeInTheDocument()
    expect(screen.queryByLabelText('Private')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: '4 people have this document' })
    ).not.toBeInTheDocument()
  })

  it('shows Visitors on owned grid tiles', () => {
    render(
      <QueryClientProvider client={createClient()}>
        <DocumentGridTile
          doc={makeSharedDoc({ isOwner: true, myRole: undefined })}
          scope={{ ...scope, scope: 'owned' }}
          members={members}
          index={0}
          isActive
          onActivate={jest.fn()}
          onDelete={jest.fn()}
        />
      </QueryClientProvider>
    )

    expect(screen.getByRole('button', { name: '4 people have this document' })).toBeInTheDocument()
    expect(screen.getByLabelText('Invite only')).toBeInTheDocument()
  })

  it('distinguishes Can comment from Can view on non-shared list rows and grid tiles', () => {
    const { rerender } = render(
      <QueryClientProvider client={createClient()}>
        <ul>
          <DocumentListRow
            doc={makeSharedDoc({
              isOwner: true,
              myRole: undefined,
              isPrivate: false,
              readOnly: true,
              generalAccess: 'comment'
            })}
            scope={{ ...scope, scope: 'owned' }}
            index={0}
            isActive
            onActivate={jest.fn()}
            onDelete={jest.fn()}
          />
        </ul>
      </QueryClientProvider>
    )

    expect(screen.getByLabelText('Can comment')).toBeInTheDocument()
    expect(screen.queryByLabelText('Read-only')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Can view')).not.toBeInTheDocument()

    rerender(
      <QueryClientProvider client={createClient()}>
        <DocumentGridTile
          doc={makeSharedDoc({
            isOwner: true,
            myRole: undefined,
            isPrivate: false,
            readOnly: true,
            generalAccess: 'view'
          })}
          scope={{ ...scope, scope: 'owned' }}
          index={0}
          isActive
          onActivate={jest.fn()}
          onDelete={jest.fn()}
        />
      </QueryClientProvider>
    )

    expect(screen.getByLabelText('Can view')).toBeInTheDocument()
    expect(screen.queryByLabelText('Read-only')).not.toBeInTheDocument()
  })
})
