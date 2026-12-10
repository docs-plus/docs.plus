import { useChatWindowsStore, useStore } from '@stores'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { TIPTAP_NODES, TRANSACTION_META } from '@types'

import { useHeadingBreadcrumbPath } from './useHeadingBreadcrumbPath'

type HeadingNode = { id: string; level: number; text: string }

type TxListener = (payload: {
  transaction: { docChanged: boolean; getMeta: (key: unknown) => unknown }
}) => void

function createFakeEditor(initialHeadings: HeadingNode[]) {
  const listeners = new Set<TxListener>()
  let headings = initialHeadings

  const doc = {
    content: {
      get childCount() {
        return headings.length
      },
      child(index: number) {
        const heading = headings[index]
        return {
          type: { name: TIPTAP_NODES.HEADING_TYPE },
          attrs: { level: heading.level, 'toc-id': heading.id },
          textContent: heading.text
        }
      }
    }
  }

  const editor = {
    isDestroyed: false,
    state: { doc },
    on: jest.fn((event: string, fn: TxListener) => {
      if (event === 'transaction') listeners.add(fn)
    }),
    off: jest.fn((event: string, fn: TxListener) => {
      if (event === 'transaction') listeners.delete(fn)
    })
  } as unknown as Editor

  return {
    editor,
    setHeadings(next: HeadingNode[]) {
      headings = next
      for (const fn of listeners) {
        fn({
          transaction: {
            docChanged: true,
            getMeta: (key: unknown) => key === TRANSACTION_META.RENDER_TOC
          }
        })
      }
    }
  }
}

describe('useHeadingBreadcrumbPath', () => {
  const initialWorkspaceSettings = useStore.getState().settings

  beforeEach(() => {
    window.history.replaceState(null, '', '/test-pad')
    useChatWindowsStore.getState().resetAll()
    useStore.setState({
      settings: {
        ...initialWorkspaceSettings,
        metadata: { ...initialWorkspaceSettings.metadata, documentId: 'doc-1' },
        editor: {
          ...initialWorkspaceSettings.editor,
          instance: undefined,
          providerSyncing: false,
          loading: false
        }
      }
    })
  })

  afterEach(() => {
    cleanup()
    useChatWindowsStore.getState().resetAll()
    useStore.setState({ settings: initialWorkspaceSettings })
  })

  const setEditorPatch = (patch: Partial<typeof initialWorkspaceSettings.editor>) => {
    const current = useStore.getState().settings
    useStore.setState({
      settings: {
        ...current,
        editor: {
          ...current.editor,
          ...patch
        }
      }
    })
  }

  it('syncs one headingPath truth in useChatWindowsStore and avoids stale paths across room switches', () => {
    const fake = createFakeEditor([
      { id: 'doc-title', level: 1, text: 'Doc' },
      { id: 'h-1', level: 2, text: 'Intro' },
      { id: 'h-2', level: 2, text: 'Details' }
    ])

    setEditorPatch({ instance: fake.editor })
    useChatWindowsStore.getState().openDocked({ headingId: 'h-1', documentId: 'doc-1' })

    const { result } = renderHook(() => useHeadingBreadcrumbPath())

    expect(result.current?.map((c) => ({ id: c.id, text: c.text }))).toEqual([
      { id: 'doc-title', text: 'Doc' },
      { id: 'h-1', text: 'Intro' }
    ])
    expect(result.current?.[1]?.url).toContain('id=h-1')
    // Returns the exact store slice — no parallel local state copy.
    expect(result.current).toBe(useChatWindowsStore.getState().docked?.headingPath)

    // Live rename updates store and hook together on heading transaction.
    act(() => {
      fake.setHeadings([
        { id: 'doc-title', level: 1, text: 'Doc' },
        { id: 'h-1', level: 2, text: 'Introduction' },
        { id: 'h-2', level: 2, text: 'Details' }
      ])
    })
    expect(result.current?.[1]?.text).toBe('Introduction')
    expect(useChatWindowsStore.getState().docked?.headingPath[1]?.text).toBe('Introduction')

    // Missing heading resolves to [] (confirmed removed, not null skeleton and not stale h-1).
    act(() => {
      useChatWindowsStore.getState().openDocked({ headingId: 'h-removed', documentId: 'doc-1' })
    })
    expect(result.current).toEqual([])
    expect(useChatWindowsStore.getState().docked?.headingPath).toEqual([])

    // Switching while providerSyncing stays null (skeleton) until sync completes.
    act(() => {
      setEditorPatch({ providerSyncing: true })
      useChatWindowsStore.getState().openDocked({ headingId: 'h-2', documentId: 'doc-1' })
    })
    expect(result.current).toBeNull()

    act(() => {
      setEditorPatch({ providerSyncing: false })
    })
    expect(result.current?.[1]?.id).toBe('h-2')
  })
})
