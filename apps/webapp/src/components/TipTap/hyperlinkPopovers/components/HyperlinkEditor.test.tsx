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

const makeFakeEditor = (selectionEmpty = true): any => {
  const editor: any = {
    isDestroyed: false,
    state: {
      doc: { content: { childCount: 0 } },
      selection: { empty: selectionEmpty }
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
  it('renders the URL input with search-discoverable placeholder in create mode', () => {
    renderWithClient(
      <HyperlinkEditor
        mode="create"
        variant="desktop"
        editor={makeFakeEditor()}
        initialHref=""
        defaultSuggestionsState="collapsed"
        suggestionTargets={emptyTargets()}
        onApply={() => undefined}
        onClose={() => undefined}
      />
    )
    expect(screen.getByRole('button', { name: /^apply$/i })).toBeInTheDocument()
    expect(screen.queryByLabelText(/^text$/i)).not.toBeInTheDocument()
    expect(
      screen.getByPlaceholderText('Paste link or search headings, docs, bookmarks…')
    ).toBeInTheDocument()
  })

  it('renders both URL and Text inputs in edit mode', () => {
    renderWithClient(
      <HyperlinkEditor
        mode="edit"
        variant="desktop"
        editor={makeFakeEditor()}
        initialHref="https://example.com"
        initialText="Example"
        defaultSuggestionsState="collapsed"
        suggestionTargets={emptyTargets()}
        onApply={() => undefined}
        onClose={() => undefined}
      />
    )
    expect(screen.getByDisplayValue('https://example.com')).toBeInTheDocument()
    expect(screen.getByDisplayValue('Example')).toBeInTheDocument()
  })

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
        defaultSuggestionsState="collapsed"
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
      headings: [{ kind: 'heading', id: 'h1', title: 'Example Setup', level: 2 }]
    }
    const onApply = jest.fn()

    renderWithClient(
      <HyperlinkEditor
        mode="create"
        variant="desktop"
        editor={makeFakeEditor(false)}
        initialHref=""
        defaultSuggestionsState="collapsed"
        suggestionTargets={targets}
        onApply={onApply}
        onClose={() => undefined}
      />
    )

    const input = screen.getByTestId('hyperlink-editor-url')
    fireEvent.change(input, { target: { value: 'example.com' } })

    for (const row of screen.getAllByTestId('hyperlink-suggestion-row')) {
      expect(row).toHaveAttribute('aria-selected', 'false')
    }

    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onApply).toHaveBeenCalledTimes(1)
    expect(onApply).toHaveBeenCalledWith({ href: 'https://example.com' })
  })

  it('navigates across Headings → Documents → Bookmarks with ArrowDown and picks a document', () => {
    const targets: HyperlinkTargetSnapshot = {
      headings: [{ kind: 'heading', id: 'h1', title: 'Intro', level: 1 }],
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
        defaultSuggestionsState="collapsed"
        suggestionTargets={targets}
        onApply={onApply}
        onClose={() => undefined}
      />
    )

    const input = screen.getByTestId('hyperlink-editor-url')
    // 1st ArrowDown expands; 2nd selects heading[0]; 3rd selects document[0].
    fireEvent.keyDown(input, { key: 'ArrowDown' })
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
      headings: [{ kind: 'heading', id: 'h1', title: 'Roadmap', level: 2 }]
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
          defaultSuggestionsState="collapsed"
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
        defaultSuggestionsState="collapsed"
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
          defaultSuggestionsState="collapsed"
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
        defaultSuggestionsState="browsing"
        onApply={() => undefined}
        onClose={() => undefined}
      />
    )

    const initialLabels = screen
      .getAllByTestId('hyperlink-suggestion-row')
      .map((row) => row.textContent)
    expect(initialLabels).toEqual(['Doc Title', 'Setup', 'Conclusion'])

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
    expect(updatedLabels).toEqual(['Doc Title', 'Setup Guide', 'Conclusion'])
  })

  it('ignores Enter while an IME composition is active', () => {
    const onApply = jest.fn()
    renderWithClient(
      <HyperlinkEditor
        mode="create"
        variant="desktop"
        editor={makeFakeEditor(true)}
        initialHref=""
        defaultSuggestionsState="collapsed"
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
})
