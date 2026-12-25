import '@testing-library/jest-dom'

import { fireEvent, render, screen } from '@testing-library/react'

import type { BookmarkSuggestion, DocumentSuggestion, HeadingSuggestion, LinkGroup } from '../types'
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

const groups: LinkGroup[] = [
  { label: 'Headings', rows: headings },
  { label: 'Bookmarks', rows: bookmarks }
]

const baseProps = {
  groups,
  highlightIndex: null,
  isBookmarksLoading: false,
  isDocumentsLoading: false,
  onPick: jest.fn(),
  onRowHover: jest.fn(),
  rowIdPrefix: 'hl-test'
}

describe('<HyperlinkSuggestions>', () => {
  it('renders each group and its rows', () => {
    render(<HyperlinkSuggestions {...baseProps} />)
    expect(screen.getByRole('group', { name: 'Headings' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Bookmarks' })).toBeInTheDocument()
    expect(screen.getAllByRole('option')).toHaveLength(4)
  })

  it('marks the highlighted row as aria-selected', () => {
    render(<HyperlinkSuggestions {...baseProps} highlightIndex={1} />)
    const rows = screen.getAllByRole('option')
    expect(rows[1]).toHaveAttribute('aria-selected', 'true')
    expect(rows[0]).toHaveAttribute('aria-selected', 'false')
  })

  it('says Archived on archived bookmark rows', () => {
    render(<HyperlinkSuggestions {...baseProps} />)
    expect(screen.getByText('Archived')).toBeInTheDocument()
  })

  it('emits onPick with the row when clicked', () => {
    const onPick = jest.fn()
    render(<HyperlinkSuggestions {...baseProps} onPick={onPick} />)
    fireEvent.click(screen.getAllByRole('option')[2])
    expect(onPick).toHaveBeenCalledWith(bookmarks[0])
  })

  it('shows "No matches" when there is no row and nothing loads', () => {
    render(<HyperlinkSuggestions {...baseProps} groups={[]} />)
    expect(screen.getByText('No matches. Paste a full link.')).toBeInTheDocument()
  })

  it('numbers rows across groups, names each context, and draws an unlabelled row', () => {
    const onPick = jest.fn()
    render(
      <HyperlinkSuggestions
        {...baseProps}
        groups={[
          { label: 'Headings', rows: headings },
          { label: 'Documents', rows: documents },
          { label: null, rows: [{ kind: 'more', id: 'more', title: 'Show all' }] }
        ]}
        highlightIndex={2}
        onPick={onPick}
      />
    )
    expect(screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual([
      'Headings',
      'Documents'
    ])
    const rows = screen.getAllByRole('option')
    expect(rows).toHaveLength(5)
    expect(rows[2]).toHaveAttribute('data-suggestion-kind', 'document')
    expect(rows[2]).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('Shared')).toBeInTheDocument()
    expect(screen.getByText('Joined')).toBeInTheDocument()
    expect(rows[4]).toHaveAttribute('id', 'hl-test-row-4')
    expect(screen.getByRole('status')).toHaveTextContent('4 suggestions')

    fireEvent.click(rows[2])
    expect(onPick).toHaveBeenCalledWith(documents[0])
  })

  it('highlights matchedRanges with font-semibold spans', () => {
    render(
      <HyperlinkSuggestions
        {...baseProps}
        groups={[
          {
            label: 'Headings',
            rows: [{ ...headings[1], title: 'Setup Guide', matchedRanges: [[0, 5]] }]
          }
        ]}
      />
    )
    expect(screen.getByText('Setup')).toHaveClass('text-base-content', 'font-semibold')
  })

  it('draws skeletons for a pending group only and keeps the loaded count in role=status', () => {
    render(<HyperlinkSuggestions {...baseProps} isDocumentsLoading />)
    expect(screen.getByTestId('hyperlink-suggestions-skeleton-documents')).toBeInTheDocument()
    expect(screen.queryByTestId('hyperlink-suggestions-skeleton-bookmarks')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('4 suggestions, loading more')
  })
})
