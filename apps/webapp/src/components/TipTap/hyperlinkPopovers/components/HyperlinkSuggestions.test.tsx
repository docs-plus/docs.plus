import '@testing-library/jest-dom'

import { fireEvent, render, screen } from '@testing-library/react'

import type { BookmarkSuggestion, DocumentSuggestion, HeadingSuggestion } from '../types'
import { HyperlinkSuggestions } from './HyperlinkSuggestions'

const headings: HeadingSuggestion[] = [
  { kind: 'heading', id: 'h1', title: 'Intro', level: 1 },
  { kind: 'heading', id: 'h2', title: 'Setup', level: 2 }
]

const documents: DocumentSuggestion[] = [
  { kind: 'document', id: 'd1', slug: 'q3-roadmap', title: 'Q3 Roadmap', badge: 'Shared' },
  { kind: 'document', id: 'd2', slug: 'team-notes', title: 'Team Notes', badge: 'Joined' }
]

const bookmarks: BookmarkSuggestion[] = [
  {
    kind: 'bookmark',
    id: 'b1',
    title: 'Active note',
    messageId: 'm1',
    channelId: 'c1',
    archived: false,
    createdAt: ''
  },
  {
    kind: 'bookmark',
    id: 'b2',
    title: 'Old note',
    messageId: 'm2',
    channelId: 'c1',
    archived: true,
    createdAt: ''
  }
]

const baseProps = {
  headings,
  documents: [] as DocumentSuggestion[],
  bookmarks,
  highlightIndex: null,
  isLoading: false,
  onPick: jest.fn(),
  onExpand: jest.fn(),
  onBack: jest.fn(),
  onRowHover: jest.fn(),
  rowIdPrefix: 'hl-test'
}

describe('<HyperlinkSuggestions>', () => {
  it('renders only the collapsed expander when panel=collapsed', () => {
    render(<HyperlinkSuggestions {...baseProps} panel="collapsed" />)
    expect(screen.getByRole('button', { name: /browse headings/i })).toBeInTheDocument()
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('renders both sections when populated and panel=browsing', () => {
    render(<HyperlinkSuggestions {...baseProps} panel="browsing" />)
    expect(screen.getByRole('group', { name: 'Headings' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Bookmarks' })).toBeInTheDocument()
    expect(screen.getAllByRole('option')).toHaveLength(4)
  })

  it('marks the highlighted row as aria-selected', () => {
    render(<HyperlinkSuggestions {...baseProps} panel="browsing" highlightIndex={1} />)
    const rows = screen.getAllByRole('option')
    expect(rows[1]).toHaveAttribute('aria-selected', 'true')
    expect(rows[0]).toHaveAttribute('aria-selected', 'false')
  })

  it('renders an Archived badge on archived bookmark rows', () => {
    render(<HyperlinkSuggestions {...baseProps} panel="browsing" />)
    expect(screen.getByText(/archived/i)).toBeInTheDocument()
  })

  it('emits onPick with the row suggestion when clicked', () => {
    const onPick = jest.fn()
    render(<HyperlinkSuggestions {...baseProps} panel="browsing" onPick={onPick} />)
    fireEvent.click(screen.getAllByRole('option')[2])
    expect(onPick).toHaveBeenCalledWith(bookmarks[0])
  })

  it('shows "No matches" when both lists are empty and not loading', () => {
    render(<HyperlinkSuggestions {...baseProps} panel="searching" headings={[]} bookmarks={[]} />)
    expect(screen.getByText(/no matches/i)).toBeInTheDocument()
  })

  it('renders Documents between Headings and Bookmarks with badges and contiguous flat indices', () => {
    const onPick = jest.fn()
    render(
      <HyperlinkSuggestions
        {...baseProps}
        documents={documents}
        panel="browsing"
        highlightIndex={2}
        onPick={onPick}
      />
    )
    const groups = screen.getAllByRole('group')
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual([
      'Headings',
      'Documents',
      'Bookmarks'
    ])
    const rows = screen.getAllByRole('option')
    expect(rows).toHaveLength(6)
    expect(rows[2]).toHaveAttribute('data-suggestion-kind', 'document')
    expect(rows[2]).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('Shared')).toBeInTheDocument()
    expect(screen.getByText('Joined')).toBeInTheDocument()

    fireEvent.click(rows[2])
    expect(onPick).toHaveBeenCalledWith(documents[0])
  })

  it('highlights matchedRanges with font-semibold spans', () => {
    render(
      <HyperlinkSuggestions
        {...baseProps}
        headings={[
          {
            kind: 'heading',
            id: 'h1',
            title: 'Setup Guide',
            level: 2,
            matchedRanges: [[0, 5]]
          }
        ]}
        bookmarks={[]}
        panel="searching"
      />
    )
    const bold = screen.getByText('Setup')
    expect(bold).toHaveClass('text-base-content', 'font-semibold')
  })

  it('renders accurate Documents vs Bookmarks skeletons and preserves loaded counts in role=status', () => {
    render(
      <HyperlinkSuggestions
        {...baseProps}
        documents={[]}
        bookmarks={[]}
        isLoading
        isDocumentsLoading
        isBookmarksLoading={false}
        panel="browsing"
      />
    )
    expect(screen.getByTestId('hyperlink-suggestions-skeleton-documents')).toBeInTheDocument()
    expect(screen.queryByTestId('hyperlink-suggestions-skeleton-bookmarks')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('2 suggestions, loading more')
  })
})
