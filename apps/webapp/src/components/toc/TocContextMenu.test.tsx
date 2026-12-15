import { MenuListProvider } from '@components/ui/ContextMenu'
import { useSectionChanges } from '@services/sectionChanges'
import {
  createInitialHistoryState,
  useAuthStore,
  useChatWindowsStore,
  useHistoryStore,
  useStore
} from '@stores'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'

import { canDeleteSection, tocActions } from './hooks'
import { TocContextMenu } from './TocContextMenu'
import { TocSurfaceProvider } from './TocSurfaceContext'
import { outlineOf } from './utils/outline'

jest.mock('@services/channelUnread', () => ({
  channelUnread: { markAsRead: jest.fn() },
  useChannelUnread: () => ({ unreadCount: 2, hasMessages: true, hasFoldedUnread: false })
}))

jest.mock('./utils/outline', () => ({
  outlineOf: jest.fn(() => [
    { id: 'h-1', level: 2, text: 'Architecture', pos: 0, sectionTo: 20, parentId: null, index: 0 }
  ])
}))

jest.mock('./hooks', () => ({
  canDeleteSection: jest.fn(() => false),
  tocActions: {
    navigateToDocTitle: jest.fn(),
    focusSection: jest.fn(),
    copyLink: jest.fn(),
    deleteSection: jest.fn()
  }
}))

const mockCanDelete = canDeleteSection as jest.Mock
const mockOutlineOf = outlineOf as jest.Mock

function MenuHarness({
  headingId = 'h-1',
  isOpen = true,
  isFullChat = false,
  isWorkspaceRoot = false,
  hasChildren = true,
  setIsOpen = jest.fn()
}: {
  headingId?: string | null
  isOpen?: boolean
  isFullChat?: boolean
  isWorkspaceRoot?: boolean
  hasChildren?: boolean
  setIsOpen?: jest.Mock
}) {
  const elementsRef = useRef<Array<HTMLElement | null>>([])
  const labelsRef = useRef<Array<string | null>>([])

  return (
    <TocSurfaceProvider density="desktop" isFullChat={isFullChat} onToggle={jest.fn()}>
      <MenuListProvider
        elementsRef={elementsRef}
        labelsRef={labelsRef}
        value={{
          isOpen: true,
          setIsOpen,
          activeIndex: null,
          getItemProps: (props) => props ?? {}
        }}>
        <ul role="menu">
          <TocContextMenu
            headingId={headingId}
            isOpen={isOpen}
            isWorkspaceRoot={isWorkspaceRoot}
            hasChildren={hasChildren}
          />
        </ul>
      </MenuListProvider>
    </TocSurfaceProvider>
  )
}

function getMenuStructure(): string[] {
  const menu = screen.getByRole('menu')
  return Array.from(menu.children).map((el) =>
    el.getAttribute('role') === 'separator' ? '---' : (el.textContent?.trim() ?? '')
  )
}

function setMockEditor({ canFold = true, readOnly = true } = {}) {
  useStore.getState().setWorkspaceSetting('metadata', {
    documentId: 'doc-menu-1',
    isPrivate: false,
    readOnly
  } as ReturnType<typeof useStore.getState>['settings']['metadata'])
  useStore.getState().setWorkspaceEditorSetting('instance', {
    isDestroyed: false,
    state: { doc: {} },
    can: () => ({ toggleFold: () => canFold })
  })
}

beforeEach(() => {
  jest.clearAllMocks()
  mockCanDelete.mockReturnValue(false)
  mockOutlineOf.mockReturnValue([
    { id: 'h-1', level: 2, text: 'Architecture', pos: 0, sectionTo: 20, parentId: null, index: 0 }
  ])
  useAuthStore.setState({ profile: null })
  useHistoryStore.setState(createInitialHistoryState())
  useSectionChanges.setState({ changedTocIds: new Set() })
  useChatWindowsStore.getState().resetAll()
  useStore.getState().setWorkspaceSetting('padMode', 'editing')
  useStore.getState().setWorkspaceEditorSetting('isMobile', false)
  setMockEditor()
  window.history.replaceState(null, '', '/doc-menu-1')
})

afterEach(() => {
  cleanup()
  useAuthStore.setState({ profile: null })
  useHistoryStore.setState(createInitialHistoryState())
  useSectionChanges.setState({ changedTocIds: new Set() })
  useStore.getState().setWorkspaceSetting('padMode', 'editing')
  useStore.getState().setWorkspaceEditorSetting('instance', undefined)
  window.history.replaceState(null, '', '/doc-menu-1')
})

describe('TocContextMenu grouping, accessibility, and section history', () => {
  it('orders standard TOC into 3 | 2 | 1 semantic groups with clean dividers and arms Section history for signed-out visitors', async () => {
    const setIsOpen = jest.fn()
    render(<MenuHarness isFullChat={false} setIsOpen={setIsOpen} />)

    expect(screen.queryByRole('menuitem', { name: 'Show changes' })).not.toBeInTheDocument()
    expect(getMenuStructure()).toEqual([
      'Open chat',
      'Fold',
      'Focus section',
      '---',
      'Copy link',
      'Section history'
    ])

    const item = screen.getByRole('menuitem', { name: 'Section history' })
    await act(async () => {
      fireEvent.click(item)
    })

    expect(setIsOpen).toHaveBeenCalledWith(false)
    const historyState = useHistoryStore.getState()
    expect(historyState.sectionScope.documentId).toBe('doc-menu-1')
    expect(historyState.sectionScope.tocId).toBe('h-1')
    expect(historyState.sectionScope.headingText).toBe('Architecture')
    expect(historyState.pendingCompare).toEqual({
      kind: 'section',
      documentId: 'doc-menu-1',
      tocId: 'h-1',
      since: null
    })
    expect(window.location.hash).toBe('#history?section=h-1')
  })

  it('isolates Delete section behind a trailing divider for writers and keeps 2 | 2 | 1 when Fold is omitted', () => {
    mockCanDelete.mockReturnValue(true)
    setMockEditor({ canFold: true, readOnly: false })

    const { rerender } = render(<MenuHarness isFullChat={false} />)
    expect(getMenuStructure()).toEqual([
      'Open chat',
      'Fold',
      'Focus section',
      '---',
      'Copy link',
      'Section history',
      '---',
      'Delete section'
    ])

    act(() => {
      setMockEditor({ canFold: false, readOnly: false })
    })
    rerender(<MenuHarness isFullChat={false} />)
    expect(getMenuStructure()).toEqual([
      'Open chat',
      'Focus section',
      '---',
      'Copy link',
      'Section history',
      '---',
      'Delete section'
    ])
  })

  it('adapts Open chat <-> Close chat, disables Focus section on empty headings, and shows changed dot on Section history', () => {
    mockOutlineOf.mockReturnValue([
      { id: 'h-1', level: 2, text: '   ', pos: 0, sectionTo: 10, parentId: null, index: 0 }
    ])
    useChatWindowsStore.getState().openDocked({ headingId: 'h-1', documentId: 'doc-menu-1' })
    useChatWindowsStore.getState().setMobilePaneMode('half')
    useSectionChanges.setState({ changedTocIds: new Set(['h-1']) })

    const setIsOpen = jest.fn()
    render(<MenuHarness isFullChat={false} isOpen={false} setIsOpen={setIsOpen} />)

    expect(screen.getByRole('menuitem', { name: 'Close chat' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Unfold' })).toBeInTheDocument()

    const focusItem = screen.getByRole('menuitem', { name: 'Focus section' })
    expect(focusItem).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(focusItem)
    expect(tocActions.focusSection).not.toHaveBeenCalled()
    expect(setIsOpen).not.toHaveBeenCalled()

    const historyItem = screen.getByRole('menuitem', {
      name: /Section history.*changed since you left/i
    })
    expect(historyItem.textContent).toBe('Section history, changed since you left')
    expect(historyItem.querySelector('.bg-info')).toBeInTheDocument()
  })

  it('aligns Full Chat Mode to Interact | Reference order and suppresses 1-item group dividers', async () => {
    const setIsOpen = jest.fn()
    const { rerender } = render(
      <MenuHarness
        isFullChat={true}
        isWorkspaceRoot={false}
        hasChildren={true}
        setIsOpen={setIsOpen}
      />
    )

    // Signed-out parent: 2 | 2 (Fold sits above Copy chat link).
    expect(screen.queryByRole('menuitem', { name: 'Mark as read' })).not.toBeInTheDocument()
    expect(getMenuStructure()).toEqual([
      'View in document',
      'Fold',
      '---',
      'Copy chat link',
      'Section history'
    ])

    // Signed-out leaf (no Fold): interact has 1 item -> divider suppressed (flat 3).
    rerender(
      <MenuHarness
        isFullChat={true}
        isWorkspaceRoot={false}
        hasChildren={false}
        setIsOpen={setIsOpen}
      />
    )
    expect(getMenuStructure()).toEqual(['View in document', 'Copy chat link', 'Section history'])

    const item = screen.getByRole('menuitem', { name: 'Section history' })
    await act(async () => {
      fireEvent.click(item)
    })

    expect(setIsOpen).toHaveBeenCalledWith(false)
    const historyState = useHistoryStore.getState()
    expect(historyState.sectionScope.headingText).toBe('Architecture')
    expect(historyState.pendingCompare).toEqual({
      kind: 'section',
      documentId: 'doc-menu-1',
      tocId: 'h-1',
      since: null,
      returnToHeadingChat: true
    })
    expect(historyState.returnToHeadingChat).toEqual({ documentId: 'doc-menu-1', tocId: 'h-1' })
  })

  it('never shows Section history or orphan dividers on the Workspace root (Document chat)', () => {
    const { rerender } = render(
      <MenuHarness headingId="doc-menu-1" isFullChat={true} isWorkspaceRoot={true} />
    )
    expect(getMenuStructure()).toEqual(['View in document', 'Copy chat link'])

    act(() => {
      useAuthStore.setState({
        profile: { id: 'user-1' } as ReturnType<typeof useAuthStore.getState>['profile']
      })
    })
    rerender(<MenuHarness headingId="doc-menu-1" isFullChat={true} isWorkspaceRoot={true} />)
    expect(getMenuStructure()).toEqual(['Mark as read', 'View in document', 'Copy chat link'])
  })

  it('omits Fold/Unfold when editor is missing or destroyed', () => {
    act(() => {
      useStore.getState().setWorkspaceSetting('padMode', 'editing')
      useStore.getState().setWorkspaceEditorSetting('instance', undefined)
    })
    const { rerender } = render(<MenuHarness isFullChat={false} isOpen={true} />)
    expect(screen.queryByRole('menuitem', { name: 'Fold' })).not.toBeInTheDocument()

    act(() => {
      useStore.getState().setWorkspaceEditorSetting('instance', {
        isDestroyed: true,
        state: { doc: {} },
        can: () => ({ toggleFold: () => true })
      })
    })
    rerender(<MenuHarness isFullChat={false} isOpen={false} />)
    expect(screen.queryByRole('menuitem', { name: 'Unfold' })).not.toBeInTheDocument()
  })

  it('hides Delete section in desktop Viewing mode while keeping non-mutating actions active', () => {
    mockCanDelete.mockReturnValue(true)
    setMockEditor({ canFold: true, readOnly: false })
    useStore.getState().setWorkspaceSetting('padMode', 'viewing')

    render(<MenuHarness isFullChat={false} />)
    expect(screen.queryByRole('menuitem', { name: 'Delete section' })).not.toBeInTheDocument()
    expect(getMenuStructure()).toEqual([
      'Open chat',
      'Fold',
      'Focus section',
      '---',
      'Copy link',
      'Section history'
    ])
  })
})
