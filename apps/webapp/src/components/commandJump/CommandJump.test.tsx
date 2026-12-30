import type { DocumentsListScope } from '@components/settings/documentsQueryKey'
import type { OwnedDocument } from '@components/settings/types'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { useAuthStore, useChatStore, useChatWindowsStore, useStore } from '@stores'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { isApplePlatform } from '@utils/platform'

import { CommandJump } from './CommandJump'
import { recordCommandJumpRecent, resetCommandJumpRecents } from './commandJumpSearch'

const mockPush = jest.fn()
const mockExitFullReadMode = jest.fn()
const mockOpenOverlayHash = jest.fn()
const mockPadUrlGo = jest.fn()
const mockOutlineOf = jest.fn()

jest.mock('next/router', () => ({
  __esModule: true,
  default: { events: { on: jest.fn(), off: jest.fn() } },
  useRouter: () => ({ push: mockPush, asPath: '/', pathname: '/' })
}))

const mockUseOwnerDocuments = jest.fn()

jest.mock('@components/settings/hooks/useOwnerDocuments', () => ({
  useOwnerDocuments: (...args: unknown[]) => mockUseOwnerDocuments(...args)
}))

jest.mock('@services/desktopReadingMode', () => {
  const actual = jest.requireActual('@services/desktopReadingMode')
  return {
    ...actual,
    exitFullReadMode: (...args: unknown[]) => mockExitFullReadMode(...args)
  }
})

jest.mock('@hooks/useHashOverlay', () => ({
  openOverlayHash: (...args: unknown[]) => mockOpenOverlayHash(...args)
}))

jest.mock('@services/padUrl', () => ({
  padUrl: {
    link: (target: { kind: string; slug?: string }) => (target.slug ? `/${target.slug}` : '/doc'),
    go: (...args: unknown[]) => mockPadUrlGo(...args)
  }
}))

jest.mock('@components/toc/utils/outline', () => ({
  outlineOf: (...args: unknown[]) => mockOutlineOf(...args)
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

const joinedDoc: OwnedDocument = {
  documentId: 'joined-1',
  slug: 'community-notes',
  title: 'Community Notes',
  readOnly: false,
  isPrivate: false,
  generalAccess: 'edit',
  isOwner: false,
  isFavorite: false,
  updatedAt: '2026-09-04T00:00:00.000Z',
  createdAt: '2026-09-01T00:00:00.000Z'
}

const modKey = () => (isApplePlatform() ? { metaKey: true } : { ctrlKey: true })

describe('CommandJump', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = jest.fn()
  })

  beforeEach(() => {
    mockPush.mockClear()
    mockExitFullReadMode.mockClear()
    mockOpenOverlayHash.mockClear()
    mockPadUrlGo.mockClear()
    mockOutlineOf.mockReset().mockReturnValue([])
    mockUseOwnerDocuments.mockReset()
    resetCommandJumpRecents()

    useAuthStore.setState({
      profile: { id: 'user-1', username: 'reader', full_name: 'Reader' } as never
    })
    useChatStore.setState({
      channels: new Map(),
      workspaceSettings: {
        ...useChatStore.getState().workspaceSettings,
        channels: new Map()
      }
    })
    useStore.setState((state) => ({
      settings: {
        ...state.settings,
        isAuthServiceAvailable: true,
        fullRead: false,
        metadata: {
          ...state.settings.metadata,
          documentId: 'doc-live',
          slug: 'live-doc',
          title: 'Live Doc'
        },
        editor: {
          ...state.settings.editor,
          isMobile: false,
          instance: null
        }
      }
    }))

    mockUseOwnerDocuments.mockImplementation((scope: DocumentsListScope) => {
      if (scope.scope === 'all') {
        return {
          data: { pages: [{ docs: [ownedDoc, sharedDoc, joinedDoc], total: 3 }] },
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

  const openWithModShiftK = () => {
    fireEvent.keyDown(window, { key: 'k', shiftKey: true, ...modKey() })
  }

  const openWithModK = (target: EventTarget = document.body) => {
    fireEvent.keyDown(target, { key: 'k', ...modKey() })
  }

  it('queries unified scope: all with updatedAt_desc and surfaces Owned, Shared, and Joined docs', async () => {
    render(<CommandJump surface="home" />)

    openWithModShiftK()

    const docsGroup = await screen.findByRole('group', { name: 'Documents' })
    const calls = mockUseOwnerDocuments.mock.calls.map(([scope]) => scope as DocumentsListScope)
    expect(calls).toContainEqual({
      userId: 'user-1',
      scope: 'all',
      searchQuery: '',
      sortKey: 'updatedAt_desc'
    })
    expect(calls.some((call) => call.scope === 'owned' || call.scope === 'shared')).toBe(false)

    expect(within(docsGroup).getByText('My Roadmap')).toBeInTheDocument()
    expect(within(docsGroup).getByText('Team Spec')).toBeInTheDocument()
    expect(within(docsGroup).getByText('Shared · Can edit')).toBeInTheDocument()
    expect(within(docsGroup).getByText('Community Notes')).toBeInTheDocument()
    expect(within(docsGroup).getByText('Joined')).toBeInTheDocument()
    expect(within(docsGroup).getByLabelText('Favorite')).toBeInTheDocument()
    expect(within(docsGroup).getByLabelText('Invite only')).toBeInTheDocument()
  })

  it('navigates when selecting a Shared or Joined document and retries a failed load', async () => {
    render(<CommandJump surface="home" />)

    openWithModShiftK()
    const docsGroup = await screen.findByRole('group', { name: 'Documents' })
    fireEvent.click(within(docsGroup).getByText('Team Spec'))

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/team-spec'))

    const refetch = jest.fn()
    mockUseOwnerDocuments.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      refetch
    })

    openWithModShiftK()
    fireEvent.click(await screen.findByRole('option', { name: /Could not load documents\./ }))
    expect(refetch).toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('context-smart Mod+K opens outside editable targets and yields to inputs, editable editors, and defaultPrevented', async () => {
    const { container } = render(
      <div>
        <button type="button">Plain focus</button>
        <input aria-label="plain-input" />
        <div contentEditable suppressContentEditableWarning className="ProseMirror">
          Editor text
        </div>
        <CommandJump surface="home" />
      </div>
    )

    const input = screen.getByLabelText('plain-input')
    const prose = container.querySelector('.ProseMirror') as HTMLElement
    const btn = screen.getByRole('button', { name: 'Plain focus' })

    // Ignored inside native input
    openWithModK(input)
    expect(screen.queryByRole('combobox', { name: 'Jump to' })).not.toBeInTheDocument()

    // Ignored inside editable ProseMirror
    openWithModK(prose)
    expect(screen.queryByRole('combobox', { name: 'Jump to' })).not.toBeInTheDocument()

    // Ignored when a prior handler already prevented default (e.g. extension-hyperlink Mod-k)
    const prevented = new KeyboardEvent('keydown', {
      key: 'k',
      bubbles: true,
      cancelable: true,
      ...modKey()
    })
    prevented.preventDefault()
    btn.dispatchEvent(prevented)
    expect(screen.queryByRole('combobox', { name: 'Jump to' })).not.toBeInTheDocument()

    // Opens cleanly from non-editable target via Mod+K
    openWithModK(btn)
    expect(await screen.findByRole('combobox', { name: 'Jump to' })).toBeInTheDocument()
  })

  it('floats unread channels ahead of read headings and attaches parent breadcrumbs', async () => {
    const mockEditor = {
      isDestroyed: false,
      state: { doc: {} },
      commands: { openCaretFind: jest.fn(), setCaretFindQuery: jest.fn() }
    }
    useStore.setState((state) => ({
      settings: {
        ...state.settings,
        editor: { ...state.settings.editor, instance: mockEditor as never }
      }
    }))
    useChatStore.setState({
      channels: new Map([
        [
          'h-nested',
          { id: 'h-nested', count: { message_count: 5 }, unread_message_count: 3 } as never
        ]
      ])
    })
    mockOutlineOf.mockReturnValue([
      {
        id: 'h-title',
        level: 1,
        text: 'Live Doc',
        pos: 0,
        sectionTo: 100,
        parentId: null,
        index: 0,
        isTitle: true
      },
      {
        id: 'h-arch',
        level: 2,
        text: 'Architecture',
        pos: 10,
        sectionTo: 50,
        parentId: 'h-title',
        index: 0,
        isTitle: false
      },
      {
        id: 'h-nested',
        level: 3,
        text: 'Auth Flow',
        pos: 20,
        sectionTo: 40,
        parentId: 'h-arch',
        index: 0,
        isTitle: false
      }
    ])

    render(<CommandJump surface="pad" />)
    openWithModShiftK()

    const headingsGroup = await screen.findByRole('group', { name: 'Headings' })
    const options = within(headingsGroup).getAllByRole('option')
    // Unread "Auth Flow" floats ahead of read "Live Doc" and "Architecture"
    expect(options[0]).toHaveTextContent('Auth Flow')
    expect(options[0]).toHaveTextContent('Architecture')
    expect(options[0]).toHaveTextContent('3')
  })

  it('offers dynamic Find and Filter rows on query and supports ? filter prefix', async () => {
    const openCaretFind = jest.fn()
    const setCaretFindQuery = jest.fn()
    const mockEditor = {
      isDestroyed: false,
      state: { doc: {} },
      commands: { openCaretFind, setCaretFindQuery }
    }
    useStore.setState((state) => ({
      settings: {
        ...state.settings,
        editor: { ...state.settings.editor, instance: mockEditor as never }
      }
    }))

    render(<CommandJump surface="pad" />)
    openWithModShiftK()

    const input = await screen.findByRole('combobox', { name: 'Jump to' })
    fireEvent.change(input, { target: { value: 'billing' } })

    const findOption = screen.getByText('Find “billing” in document')
    expect(screen.getByText('Filter sections by “billing”')).toBeInTheDocument()
    fireEvent.click(findOption)

    await waitFor(() => {
      expect(openCaretFind).toHaveBeenCalled()
      expect(setCaretFindQuery).toHaveBeenCalledWith('billing')
    })

    // `?` prefix promotes Filter sections as #1 option
    openWithModShiftK()
    const input2 = await screen.findByRole('combobox', { name: 'Jump to' })
    fireEvent.change(input2, { target: { value: '? security' } })

    const filterOptions = screen.getAllByRole('option')
    expect(filterOptions[0]).toHaveTextContent('Filter sections by “security”')
    fireEvent.click(filterOptions[0])

    await waitFor(() => {
      expect(mockPadUrlGo).toHaveBeenCalledWith({ kind: 'filterAdd', term: 'security' })
    })
  })

  it('exits fullRead before opening Notifications and supports Home/End keyboard navigation', async () => {
    useStore.setState((state) => ({
      settings: {
        ...state.settings,
        fullRead: true
      }
    }))

    render(<CommandJump surface="pad" />)
    openWithModShiftK()

    const input = await screen.findByRole('combobox', { name: 'Jump to' })
    const allOptions = screen.getAllByRole('option')
    expect(allOptions[0]).toHaveTextContent('Exit full screen')

    // End jumps to last option, Home jumps back to first
    fireEvent.keyDown(input, { key: 'End' })
    expect(allOptions[allOptions.length - 1]).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(input, { key: 'Home' })
    expect(allOptions[0]).toHaveAttribute('aria-selected', 'true')

    fireEvent.click(screen.getByText('Notifications'))
    await waitFor(() => {
      expect(mockExitFullReadMode).toHaveBeenCalledWith({ announce: false })
      expect(mockOpenOverlayHash).toHaveBeenCalledWith('notifications')
    })
  })

  it('stays useful for signed-out visitors with theme switching and keyboard shortcuts', async () => {
    useAuthStore.setState({ profile: null })
    render(<CommandJump surface="pad" />)
    openWithModShiftK()

    const input = await screen.findByRole('combobox', { name: 'Jump to' })
    expect(
      within(screen.getByRole('group', { name: 'Documents' })).getByRole('option')
    ).toHaveTextContent('Sign in to search your documents')
    expect(screen.queryByText('Notifications')).not.toBeInTheDocument()

    fireEvent.change(input, { target: { value: '> theme' } })
    fireEvent.click(screen.getByRole('option', { name: 'Show all' }))
    const themeLabels = screen.getAllByRole('option').map((el) => el.textContent)
    expect(themeLabels.some((text) => text?.includes('Flip light / dark theme'))).toBe(true)
    expect(themeLabels.some((text) => text?.includes('Theme: Graphite Dark'))).toBe(true)

    // The `>` is now a chip, so the next text is the query alone.
    fireEvent.change(input, { target: { value: 'shortcuts' } })
    const shortcutLabels = screen.getAllByRole('option').map((el) => el.textContent)
    expect(shortcutLabels.some((text) => text?.includes('Keyboard shortcuts'))).toBe(true)
  })

  it('focuses the search input on mount and labels the dialog immediately', async () => {
    render(<CommandJump surface="home" />)
    openWithModShiftK()

    const dialog = await screen.findByRole('dialog', { name: 'Command jump' })
    const input = await within(dialog).findByRole('combobox', { name: 'Jump to' })
    await waitFor(() => {
      expect(input).toHaveFocus()
    })
  })

  it('@ channels scope opens heading chat even when chat was closed', async () => {
    const mockEditor = { isDestroyed: false, state: { doc: {} } }
    useChatWindowsStore.setState({ docked: null, floating: [] })
    useStore.setState((state) => ({
      settings: {
        ...state.settings,
        editor: { ...state.settings.editor, instance: mockEditor as never }
      }
    }))
    mockOutlineOf.mockReturnValue([
      { id: 'doc-live', level: 1, text: 'Live Doc', isTitle: true, parentId: null },
      { id: 'h-sec', level: 2, text: 'Security Review', isTitle: false, parentId: 'doc-live' }
    ])

    const openSpy = jest.spyOn(headingChat, 'open').mockImplementation(() => {})
    try {
      render(<CommandJump surface="pad" />)
      openWithModShiftK()

      const input = await screen.findByRole('combobox', { name: 'Jump to' })
      fireEvent.change(input, { target: { value: '@ security' } })

      const channelsGroup = screen.getByRole('group', { name: 'Channels' })
      const option = within(channelsGroup).getByRole('option')
      fireEvent.click(option)

      await waitFor(() => {
        expect(openSpy).toHaveBeenCalledWith({
          kind: 'heading',
          headingId: 'h-sec',
          focusComposer: true,
          unfoldAncestors: true,
          syncUrl: 'replace'
        })
      })
    } finally {
      openSpy.mockRestore()
    }
  })

  it('surfaces a picked non-featured document action in Recent on subsequent open', async () => {
    const mockEditor = { isDestroyed: false, state: { doc: {} } }
    useStore.setState((state) => ({
      settings: {
        ...state.settings,
        editor: { ...state.settings.editor, instance: mockEditor as never }
      }
    }))

    const printSpy = jest.spyOn(window, 'print').mockImplementation(() => {})
    try {
      render(<CommandJump surface="pad" />)
      openWithModShiftK()

      const input = await screen.findByRole('combobox', { name: 'Jump to' })
      fireEvent.change(input, { target: { value: 'print' } })

      const printOption = screen
        .getAllByRole('option')
        .find((el) => el.textContent?.includes('Print'))
      expect(printOption).toBeDefined()
      fireEvent.click(printOption!)

      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        expect(printSpy).toHaveBeenCalled()
      })

      // Reopen on empty query: non-featured "Print" must resolve in Recent
      openWithModShiftK()
      const recentGroup = await screen.findByRole('group', { name: 'Recent' })
      expect(within(recentGroup).getByText('Print')).toBeInTheDocument()
    } finally {
      printSpy.mockRestore()
    }
  })

  it('reveals the document from Full Chat when picking dynamic Filter sections', async () => {
    const mockEditor = { isDestroyed: false, state: { doc: {} } }
    useStore.setState((state) => ({
      settings: {
        ...state.settings,
        fullRead: false,
        editor: { ...state.settings.editor, instance: mockEditor as never }
      }
    }))
    const prevLayout = useDesktopPadGeometry.getState().effectiveLayout
    useDesktopPadGeometry.setState({ effectiveLayout: 'full' })
    const setLayoutSpy = jest.spyOn(headingChat, 'setLayout').mockImplementation(() => {})

    try {
      render(<CommandJump surface="pad" />)
      openWithModShiftK()

      const input = await screen.findByRole('combobox', { name: 'Jump to' })
      fireEvent.change(input, { target: { value: '? architecture' } })

      const filterOption = screen.getAllByRole('option')[0]
      expect(filterOption).toHaveTextContent('Filter sections by “architecture”')
      fireEvent.click(filterOption)

      await waitFor(() => {
        expect(setLayoutSpy).toHaveBeenCalledWith('reveal-document')
        expect(mockPadUrlGo).toHaveBeenCalledWith({ kind: 'filterAdd', term: 'architecture' })
      })
    } finally {
      setLayoutSpy.mockRestore()
      useDesktopPadGeometry.setState({ effectiveLayout: prevLayout })
    }
  })

  it('cancels debounced document search synchronously when clearing query (no stale skeleton flash)', async () => {
    render(<CommandJump surface="home" />)
    openWithModShiftK()

    const input = await screen.findByRole('combobox', { name: 'Jump to' })
    // Type a query that matches no cached docs so searching skeleton appears while debounce is pending.
    fireEvent.change(input, { target: { value: 'zzznomatch' } })
    expect(screen.queryByRole('group', { name: 'Documents' })).not.toBeInTheDocument()

    // Clear input immediately: debounce cancels and live Documents return synchronously without "Searching…".
    fireEvent.change(input, { target: { value: '' } })
    expect(screen.getByRole('group', { name: 'Documents' })).toBeInTheDocument()
    expect(screen.queryByText('Searching…')).not.toBeInTheDocument()
  })

  it('keeps the picked row when a late Recent row lands above it', async () => {
    let docs: OwnedDocument[] = []
    mockUseOwnerDocuments.mockImplementation(() => ({
      data: { pages: [{ docs }] },
      isLoading: false,
      isError: false
    }))
    recordCommandJumpRecent('pad:own-1')
    const view = render(<CommandJump surface="home" />)
    openWithModShiftK()

    const input = await screen.findByRole('combobox', { name: 'Jump to' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    const picked = screen.getByRole('option', { selected: true }).textContent

    docs = [ownedDoc]
    view.rerender(<CommandJump surface="home" />)

    expect(screen.getByRole('group', { name: 'Recent' })).toBeInTheDocument()
    expect(screen.getByRole('option', { selected: true })).toHaveTextContent(picked!)
  })

  const manyDocs = Array.from({ length: 7 }, (_, index) => ({
    ...ownedDoc,
    documentId: `doc-${index}`,
    slug: `plan-${index}`,
    title: `Plan ${index}`
  }))
  const useManyDocs = () =>
    mockUseOwnerDocuments.mockReturnValue({
      data: { pages: [{ docs: manyDocs }] },
      isLoading: false,
      isError: false
    })
  const optionsIn = (name: string) =>
    within(screen.getByRole('group', { name }))
      .getAllByRole('option')
      .map((option) => option.textContent)

  it('starts short, keeps Recent rows out of the groups, and opens All rows in place', async () => {
    useManyDocs()
    recordCommandJumpRecent('pad:doc-1')
    render(<CommandJump surface="home" />)
    openWithModShiftK()
    await screen.findByRole('combobox', { name: 'Jump to' })

    expect(optionsIn('Recent')).toEqual(['Plan 1Document'])
    expect(optionsIn('Documents')).toEqual([
      'Plan 0',
      'Plan 2',
      'Plan 3',
      'Plan 4',
      'Plan 5',
      'All documents'
    ])
    expect(optionsIn('Go to')).toEqual(['New document', 'Settings', 'All places'])
    expect(screen.queryByText('Theme: Graphite Dark')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('option', { name: 'All documents' }))
    expect(optionsIn('Documents')).toHaveLength(6)
    // The row that took the place of "All documents" is the picked one.
    expect(screen.getByRole('option', { selected: true })).toHaveTextContent('Plan 6')

    fireEvent.click(screen.getByRole('option', { name: 'All commands' }))
    expect(screen.getByText('Theme: Graphite Dark')).toBeInTheDocument()
  })

  it('puts a label-prefix match on top and cuts each typed group at five rows', async () => {
    useManyDocs()
    render(<CommandJump surface="home" />)
    openWithModShiftK()

    const input = await screen.findByRole('combobox', { name: 'Jump to' })
    fireEvent.change(input, { target: { value: 'plan' } })

    expect(optionsIn('Top result')).toEqual(['Plan 0Document'])
    await waitFor(() => expect(optionsIn('Documents')).toHaveLength(6))
    expect(optionsIn('Documents').at(-1)).toBe('Show all')

    fireEvent.change(input, { target: { value: 'zzz' } })
    await waitFor(() =>
      expect(screen.getAllByText('No matches for “zzz”.').length).toBeGreaterThan(0)
    )
    expect(optionsIn('Actions')).toEqual(['New document'])
  })

  it('keeps cached matches when the server title search answers with fewer rows', async () => {
    const serverOnly = { ...ownedDoc, documentId: 'old-1', slug: 'old', title: 'Old roadmap' }
    let found: OwnedDocument[] = []
    mockUseOwnerDocuments.mockImplementation(({ searchQuery }: DocumentsListScope) => ({
      data: { pages: [{ docs: searchQuery ? found : [ownedDoc, sharedDoc, joinedDoc] }] },
      isLoading: false,
      isError: false
    }))
    render(<CommandJump surface="home" />)
    openWithModShiftK()

    const input = await screen.findByRole('combobox', { name: 'Jump to' })
    const search = async (value: string) => {
      fireEvent.change(input, { target: { value } })
      await waitFor(() =>
        expect(mockUseOwnerDocuments).toHaveBeenCalledWith(
          expect.objectContaining({ searchQuery: value }),
          expect.anything()
        )
      )
    }

    await search('road')
    expect(optionsIn('Documents')).toEqual(['My Roadmap'])

    // A server row joins the cached ones, and a row in both lists shows once.
    found = [ownedDoc, serverOnly]
    await search('roadmap')
    expect(optionsIn('Documents')).toEqual(['My Roadmap', 'Old roadmap'])
  })

  it('turns a prefix into a chip, and Escape clears before it closes', async () => {
    render(<CommandJump surface="home" />)
    openWithModShiftK()

    const input = await screen.findByRole('combobox', { name: 'Jump to' })
    fireEvent.change(input, { target: { value: '>' } })
    expect(input).toHaveValue('')
    expect(screen.getByTestId('command-jump-scope')).toHaveTextContent('Commands')

    fireEvent.keyDown(input, { key: 'Backspace' })
    expect(screen.queryByTestId('command-jump-scope')).not.toBeInTheDocument()

    fireEvent.change(input, { target: { value: '#' } })
    fireEvent.click(screen.getByTestId('command-jump-scope'))
    expect(screen.queryByTestId('command-jump-scope')).not.toBeInTheDocument()

    fireEvent.change(input, { target: { value: '> theme' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input).toHaveValue('')
    expect(screen.queryByTestId('command-jump-scope')).not.toBeInTheDocument()
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    fireEvent.keyDown(input, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})
