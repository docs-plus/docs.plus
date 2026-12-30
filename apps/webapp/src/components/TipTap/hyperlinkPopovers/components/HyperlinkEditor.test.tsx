import '@testing-library/jest-dom'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { Schema } from '@tiptap/pm/model'
import { EditorState } from '@tiptap/pm/state'

import type { HyperlinkTargetSnapshot } from '../types'
import { HyperlinkEditor } from './HyperlinkEditor'

jest.mock('@utils/supabase', () => ({ supabaseClient: {} }))

const testSchema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: {
      group: 'block',
      content: 'text*',
      toDOM: () => ['p', 0]
    },
    heading: {
      group: 'block',
      content: 'text*',
      attrs: {
        level: { default: 1 },
        'toc-id': { default: null }
      },
      toDOM: (node) => [`h${node.attrs.level}`, 0]
    },
    text: { group: 'inline' }
  }
})

const emptyTargets = (): HyperlinkTargetSnapshot => ({
  headings: [],
  documents: [],
  bookmarks: []
})

const makeFakeEditor = (selectionEmpty = true, selected = 'some words'): any => {
  const editor: any = {
    isDestroyed: false,
    state: {
      doc: { content: { childCount: 0 }, textBetween: () => selected },
      selection: { empty: selectionEmpty, from: 1, to: 1 + selected.length }
    },
    on: () => undefined,
    off: () => undefined,
    chain: () => editor,
    focus: () => editor,
    run: () => true,
    view: { posAtDOM: () => 0 }
  }
  return editor
}

const makeLiveDocEditor = (docJson: Record<string, unknown>) => {
  let state = EditorState.create({ doc: testSchema.nodeFromJSON(docJson) })
  const listeners = new Map<string, Set<(payload: any) => void>>()

  const editor: any = {
    isDestroyed: false,
    get state() {
      return state
    },
    on: (event: string, fn: (payload: any) => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event)!.add(fn)
    },
    off: (event: string, fn: (payload: any) => void) => {
      listeners.get(event)?.delete(fn)
    },
    dispatch: (tr: any) => {
      state = state.apply(tr)
      for (const fn of listeners.get('transaction') ?? []) {
        fn({ transaction: tr })
      }
    },
    chain: () => editor,
    focus: () => editor,
    run: () => true,
    view: { posAtDOM: () => 0 }
  }
  return editor
}

const renderWithClient = (ui: React.ReactElement) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

describe('<HyperlinkEditor>', () => {
  it('auto-highlights top match on search and picks it on Enter instead of showing a URL error', () => {
    const targets: HyperlinkTargetSnapshot = {
      ...emptyTargets(),
      documents: [{ kind: 'document', id: 'd1', slug: 'q3-roadmap', title: 'Q3 Roadmap' }]
    }
    const onApply = jest.fn()

    renderWithClient(
      <HyperlinkEditor
        mode="create"
        variant="desktop"
        editor={makeFakeEditor(true)}
        initialHref=""
        suggestionTargets={targets}
        onApply={onApply}
        onClose={() => undefined}
      />
    )

    const input = screen.getByTestId('hyperlink-editor-url')
    fireEvent.change(input, { target: { value: 'roadmap' } })

    const rows = screen.getAllByTestId('hyperlink-suggestion-row')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toHaveAttribute('aria-selected', 'true')

    fireEvent.keyDown(input, { key: 'Enter' })

    expect(screen.queryByTestId('hyperlink-editor-error')).not.toBeInTheDocument()
    expect(onApply).toHaveBeenCalledTimes(1)
    expect(onApply).toHaveBeenCalledWith({
      href: `${window.location.origin}/q3-roadmap`,
      text: 'Q3 Roadmap'
    })
  })

  it('submits URL-shaped inputs directly on Enter even when suggestions exist', () => {
    const targets: HyperlinkTargetSnapshot = {
      ...emptyTargets(),
      headings: [{ kind: 'heading', id: 'h1', title: 'Example Setup' }]
    }
    const onApply = jest.fn()

    renderWithClient(
      <HyperlinkEditor
        mode="create"
        variant="desktop"
        editor={makeFakeEditor(false)}
        initialHref=""
        suggestionTargets={targets}
        onApply={onApply}
        onClose={() => undefined}
      />
    )

    const input = screen.getByTestId('hyperlink-editor-url')
    fireEvent.change(input, { target: { value: 'example.com' } })

    const [address, ...matches] = screen.getAllByRole('option')
    expect(address).toHaveTextContent('Link to https://example.com')
    expect(address).toHaveAttribute('aria-selected', 'true')
    expect(matches).toHaveLength(1)
    expect(matches[0]).toHaveAttribute('aria-selected', 'false')

    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onApply).toHaveBeenCalledTimes(1)
    expect(onApply).toHaveBeenCalledWith({ href: 'https://example.com' })
  })

  it('offers no row for an incomplete address, so Enter reports it', () => {
    const onApply = jest.fn()
    renderWithClient(
      <HyperlinkEditor
        mode="create"
        variant="desktop"
        editor={makeFakeEditor()}
        initialHref=""
        suggestionTargets={emptyTargets()}
        onApply={onApply}
        onClose={() => undefined}
      />
    )

    const input = screen.getByTestId('hyperlink-editor-url')
    fireEvent.change(input, { target: { value: 'http://' } })
    expect(screen.queryByRole('option')).not.toBeInTheDocument()

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onApply).not.toHaveBeenCalled()
    expect(screen.getByTestId('hyperlink-editor-error')).toBeInTheDocument()
  })

  it('navigates across Headings → Documents → Bookmarks with ArrowDown and picks a document', () => {
    const targets: HyperlinkTargetSnapshot = {
      headings: [{ kind: 'heading', id: 'h1', title: 'Intro' }],
      documents: [{ kind: 'document', id: 'd1', slug: 'spec', title: 'Spec Doc' }],
      bookmarks: [
        {
          kind: 'bookmark',
          id: 'b1',
          title: 'Pinned note',
          messageId: 'm1',
          channelId: 'c1',
          archived: false,
          createdAt: ''
        }
      ]
    }
    const onApply = jest.fn()

    renderWithClient(
      <HyperlinkEditor
        mode="create"
        variant="desktop"
        editor={makeFakeEditor(true)}
        initialHref=""
        suggestionTargets={targets}
        onApply={onApply}
        onClose={() => undefined}
      />
    )

    const input = screen.getByTestId('hyperlink-editor-url')
    // 1st ArrowDown selects heading[0]; 2nd selects document[0].
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onApply).toHaveBeenCalledWith({
      href: `${window.location.origin}/spec`,
      text: 'Spec Doc'
    })
  })

  it('flattens Escape during search to max 2 steps and stops propagation on every step', () => {
    const targets: HyperlinkTargetSnapshot = {
      ...emptyTargets(),
      headings: [{ kind: 'heading', id: 'h1', title: 'Roadmap' }]
    }
    const onClose = jest.fn()
    const parentKeyDown = jest.fn()

    renderWithClient(
      <div onKeyDown={parentKeyDown}>
        <HyperlinkEditor
          mode="create"
          variant="desktop"
          editor={makeFakeEditor()}
          initialHref=""
          suggestionTargets={targets}
          onApply={() => undefined}
          onClose={onClose}
        />
      </div>
    )

    const input = screen.getByTestId('hyperlink-editor-url')
    fireEvent.change(input, { target: { value: 'roadmap' } })
    expect(screen.getAllByTestId('hyperlink-suggestion-row')[0]).toHaveAttribute(
      'aria-selected',
      'true'
    )

    // 1st Escape clears query + highlight without closing or bubbling.
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input).toHaveValue('')
    expect(onClose).not.toHaveBeenCalled()
    expect(parentKeyDown).not.toHaveBeenCalled()
    expect(screen.getAllByTestId('hyperlink-suggestion-row')[0]).toHaveAttribute(
      'aria-selected',
      'false'
    )

    // 2nd Escape closes cleanly and still does not bubble.
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(parentKeyDown).not.toHaveBeenCalled()
  })

  it('clears validation error and aria-invalid on 1st Escape after submitting a non-matching query', () => {
    const onClose = jest.fn()

    renderWithClient(
      <HyperlinkEditor
        mode="create"
        variant="desktop"
        editor={makeFakeEditor()}
        initialHref=""
        suggestionTargets={emptyTargets()}
        onApply={() => undefined}
        onClose={onClose}
      />
    )

    const input = screen.getByTestId('hyperlink-editor-url')
    fireEvent.change(input, { target: { value: 'not a url' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(screen.getByTestId('hyperlink-editor-error')).toBeInTheDocument()
    expect(input).toHaveAttribute('aria-invalid', 'true')

    // 1st Escape clears the invalid query AND clears the error state without closing.
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input).toHaveValue('')
    expect(screen.queryByTestId('hyperlink-editor-error')).not.toBeInTheDocument()
    expect(input).not.toHaveAttribute('aria-invalid')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('closes on the 1st Escape when browsing or typing a URL, stopping propagation', () => {
    const onClose = jest.fn()
    const parentKeyDown = jest.fn()

    renderWithClient(
      <div onKeyDown={parentKeyDown}>
        <HyperlinkEditor
          mode="create"
          variant="desktop"
          editor={makeFakeEditor()}
          initialHref=""
          suggestionTargets={emptyTargets()}
          onApply={() => undefined}
          onClose={onClose}
        />
      </div>
    )

    const input = screen.getByTestId('hyperlink-editor-url')
    fireEvent.change(input, { target: { value: 'https://partial.com' } })
    fireEvent.keyDown(input, { key: 'Escape' })

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(parentKeyDown).not.toHaveBeenCalled()
  })

  it('reads live headings via cached outlineOf(doc) and refreshes on heading edits', () => {
    const editor = makeLiveDocEditor({
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 1, 'toc-id': 'h-title' },
          content: [{ type: 'text', text: 'Doc Title' }]
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'Body paragraph' }] },
        {
          type: 'heading',
          attrs: { level: 2, 'toc-id': null },
          content: [{ type: 'text', text: 'No ID' }]
        },
        { type: 'heading', attrs: { level: 2, 'toc-id': 'h-empty' } },
        {
          type: 'heading',
          attrs: { level: 2, 'toc-id': 'h-setup' },
          content: [{ type: 'text', text: 'Setup' }]
        },
        {
          type: 'heading',
          attrs: { level: 1, 'toc-id': 'h-end' },
          content: [{ type: 'text', text: 'Conclusion' }]
        }
      ]
    })

    renderWithClient(
      <HyperlinkEditor
        mode="create"
        variant="desktop"
        editor={editor}
        initialHref=""
        onApply={() => undefined}
        onClose={() => undefined}
      />
    )

    const initialLabels = screen
      .getAllByTestId('hyperlink-suggestion-row')
      .map((row) => row.textContent)
    expect(initialLabels).toEqual(['Doc Title', 'Setupin Doc Title', 'Conclusion'])

    // Zero-width text insertion inside an existing heading refreshes via transactionRequiresTocRebuild.
    const setupTextStart =
      editor.state.doc.child(0).nodeSize +
      editor.state.doc.child(1).nodeSize +
      editor.state.doc.child(2).nodeSize +
      editor.state.doc.child(3).nodeSize +
      1 +
      'Setup'.length
    act(() => {
      editor.dispatch(editor.state.tr.insertText(' Guide', setupTextStart))
    })

    const updatedLabels = screen
      .getAllByTestId('hyperlink-suggestion-row')
      .map((row) => row.textContent)
    expect(updatedLabels).toEqual(['Doc Title', 'Setup Guidein Doc Title', 'Conclusion'])
  })

  it('ignores Enter while an IME composition is active', () => {
    const onApply = jest.fn()
    renderWithClient(
      <HyperlinkEditor
        mode="create"
        variant="desktop"
        editor={makeFakeEditor(true)}
        initialHref=""
        suggestionTargets={{
          ...emptyTargets(),
          documents: [{ kind: 'document', id: 'd1', slug: 'q3-roadmap', title: 'Q3 Roadmap' }]
        }}
        onApply={onApply}
        onClose={() => undefined}
      />
    )
    const input = screen.getByTestId('hyperlink-editor-url')
    fireEvent.change(input, { target: { value: 'roadmap' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(onApply).not.toHaveBeenCalled()
  })

  it('leaves Escape and arrows to an active IME composition', () => {
    const onClose = jest.fn()
    const parentKeyDown = jest.fn()
    renderWithClient(
      <div onKeyDown={parentKeyDown}>
        <HyperlinkEditor
          mode="create"
          variant="desktop"
          editor={makeFakeEditor(true)}
          initialHref=""
          suggestionTargets={{
            ...emptyTargets(),
            headings: [
              { kind: 'heading', id: 'h1', title: 'Roadmap' },
              { kind: 'heading', id: 'h2', title: 'Roadmap notes' }
            ]
          }}
          onApply={() => undefined}
          onClose={onClose}
        />
      </div>
    )
    const input = screen.getByTestId('hyperlink-editor-url')
    fireEvent.change(input, { target: { value: 'roadmap' } })

    fireEvent.keyDown(input, { key: 'ArrowDown', isComposing: true })
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true')

    fireEvent.keyDown(input, { key: 'Escape', isComposing: true })
    expect(input).toHaveValue('roadmap')
    expect(onClose).not.toHaveBeenCalled()
    // The popover shell closes on an Escape that bubbles to it.
    expect(parentKeyDown).not.toHaveBeenCalled()
  })
})

describe('<HyperlinkEditor> picks and messages', () => {
  const bookmark = {
    kind: 'bookmark' as const,
    id: 'b1',
    title: 'Pinned note',
    messageId: 'm1',
    channelId: 'c1',
    archived: false,
    createdAt: ''
  }
  const editorUi = (targets: HyperlinkTargetSnapshot, onApply = jest.fn()) => (
    <HyperlinkEditor
      mode="create"
      variant="desktop"
      editor={makeFakeEditor(true)}
      initialHref=""
      suggestionTargets={targets}
      onApply={onApply}
      onClose={() => undefined}
    />
  )
  const urlField = () => screen.getByTestId('hyperlink-editor-url')

  it('keeps the picked bookmark when documents load late, and scrolls it into view', () => {
    const scrollIntoView = jest.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    const onApply = jest.fn()
    const client = new QueryClient()
    const tree = (targets: HyperlinkTargetSnapshot) => (
      <QueryClientProvider client={client}>{editorUi(targets, onApply)}</QueryClientProvider>
    )
    const { rerender } = render(tree({ ...emptyTargets(), bookmarks: [bookmark] }))

    fireEvent.keyDown(urlField(), { key: 'ArrowDown' })
    expect(scrollIntoView.mock.contexts.at(-1)).toBe(screen.getByRole('option'))

    rerender(
      tree({
        ...emptyTargets(),
        documents: [{ kind: 'document', id: 'd1', slug: 'spec', title: 'Spec Doc' }],
        bookmarks: [bookmark]
      })
    )

    expect(screen.getByRole('option', { selected: true })).toHaveTextContent('Pinned note')
  })

  it('links a typed address on Enter while the pointer is over a row', () => {
    const onApply = jest.fn()
    const match = { ...bookmark, title: 'Example note' }
    renderWithClient(editorUi({ ...emptyTargets(), bookmarks: [match] }, onApply))

    fireEvent.change(urlField(), { target: { value: 'example.com' } })
    const row = screen.getByRole('option', { name: 'Example note' })
    fireEvent.mouseMove(row, { clientX: 5, clientY: 5 })
    fireEvent.keyDown(urlField(), { key: 'Enter' })

    expect(onApply).toHaveBeenCalledWith({ href: 'https://example.com' })
  })

  it('names a failed load instead of saying there are no matches', () => {
    renderWithClient(
      editorUi({ ...emptyTargets(), isDocumentsError: true, isBookmarksError: true })
    )

    expect(screen.getByText('Could not load documents.')).toBeInTheDocument()
    expect(screen.getByText('Could not load bookmarks.')).toBeInTheDocument()
    expect(screen.queryByText(/No matches/)).not.toBeInTheDocument()
  })

  it('tells a refused apply apart from an address that is not a link', () => {
    renderWithClient(editorUi(emptyTargets(), jest.fn().mockReturnValue(false)))

    fireEvent.change(urlField(), { target: { value: 'not a link' } })
    fireEvent.keyDown(urlField(), { key: 'Enter' })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Enter a full link, such as https://example.com.'
    )

    fireEvent.change(urlField(), { target: { value: 'example.com' } })
    fireEvent.keyDown(urlField(), { key: 'Enter' })
    expect(screen.getByRole('alert')).toHaveTextContent('Could not apply the link here.')
    expect(urlField()).not.toHaveAttribute('aria-invalid')
  })
})

describe('<HyperlinkEditor> link box states', () => {
  const documents = Array.from({ length: 7 }, (_, i) => ({
    kind: 'document' as const,
    id: `d${i}`,
    slug: `doc-${i}`,
    title: i === 6 ? 'Spring plan' : `Doc ${i}`
  }))
  const targets = { ...emptyTargets(), documents }
  const box = (props: Partial<React.ComponentProps<typeof HyperlinkEditor>>) => (
    <HyperlinkEditor
      mode="create"
      variant="desktop"
      editor={makeFakeEditor(true)}
      initialHref=""
      suggestionTargets={targets}
      onApply={() => undefined}
      onClose={() => undefined}
      {...props}
    />
  )
  const urlField = () => screen.getByTestId('hyperlink-editor-url')
  const titles = () => screen.getAllByTestId('hyperlink-suggestion-title').map((n) => n.textContent)

  it('lists matches for the selected words first, picks nothing, and keeps the Link text', () => {
    const onApply = jest.fn()
    renderWithClient(box({ editor: makeFakeEditor(false, 'spring plan'), onApply }))

    expect(screen.getByLabelText('Link text')).toHaveValue('spring plan')
    expect(screen.getByRole('group', { name: 'Matches your words' })).toHaveTextContent(
      'Spring plan'
    )
    expect(titles()).toEqual([
      'Spring plan',
      'Doc 0',
      'Doc 1',
      'Doc 2',
      'Doc 3',
      'Doc 4',
      'Show all'
    ])
    expect(screen.queryByRole('option', { selected: true })).not.toBeInTheDocument()

    // Unchanged Link text sends none, so the selection keeps its own formatting.
    fireEvent.click(screen.getByRole('option', { name: 'Doc 0' }))
    expect(onApply).toHaveBeenCalledWith({ href: `${window.location.origin}/doc-0` })
    expect(onApply.mock.calls[0][0].text).toBeUndefined()
  })

  it('puts a selected address in the URL field', () => {
    renderWithClient(box({ editor: makeFakeEditor(false, 'example.com') }))

    expect(urlField()).toHaveValue('example.com')
  })

  it('opens every group from "Show all" by keyboard and picks the first new row', () => {
    renderWithClient(box({}))

    fireEvent.keyDown(urlField(), { key: 'ArrowUp' })
    fireEvent.keyDown(urlField(), { key: 'Enter' })

    expect(titles()).toHaveLength(7)
    expect(screen.getByRole('option', { selected: true })).toHaveTextContent('Doc 5')
  })

  it('keeps the link on Enter before the user types, and offers Remove link', () => {
    const onApply = jest.fn()
    const onRemove = jest.fn()
    renderWithClient(
      box({
        mode: 'edit',
        initialHref: 'https://old.example',
        initialText: 'Old',
        onApply,
        onRemove
      })
    )

    expect(screen.getByLabelText('Link text')).toHaveValue('Old')
    expect(screen.queryByRole('option', { selected: true })).not.toBeInTheDocument()
    fireEvent.keyDown(urlField(), { key: 'Enter' })
    expect(onApply).toHaveBeenCalledWith({ href: 'https://old.example' })

    fireEvent.click(screen.getByRole('button', { name: 'Remove link' }))
    expect(onRemove).toHaveBeenCalledTimes(1)
  })
})
