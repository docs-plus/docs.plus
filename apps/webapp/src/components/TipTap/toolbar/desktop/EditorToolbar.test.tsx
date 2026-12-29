import { padSurfaceOpener } from '@services/padSurfaceOpener'
import { useAuthStore, useStore } from '@stores'
import type { Editor } from '@tiptap/core'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import EditorToolbar from './EditorToolbar'

jest.mock('@hooks/useReRenderOnEditorTransaction', () => () => {})
jest.mock('../useUndoRedoState', () => ({
  useUndoRedoState: () => ({ canUndo: false, canRedo: false })
}))
jest.mock('./StyleSelect', () => () => <div data-testid="mock-style-select" />)
jest.mock('@components/settings/SettingsTakeover', () => ({
  SettingsTakeover: () => null
}))
jest.mock('@components/settings/hooks/useSettingsOpener', () => ({
  useSettingsOpener: () => ({ open: jest.fn(), takeover: { open: false, onOpenChange: jest.fn() } })
}))
jest.mock('@components/TipTap/PadPopoverSurfaceHost', () => ({
  PadPopoverSurfaceHost: () => null
}))
jest.mock('./toolbarRows', () => {
  const actual = jest.requireActual('./toolbarRows')
  return {
    ...actual,
    insertRows: () => [],
    tableGroups: () => []
  }
})

const OWNER_ID = '11111111-1111-4111-8111-111111111111'

function makeEditorStub(): Editor {
  return {
    isDestroyed: false,
    isActive: () => false,
    can: () => ({
      clearFormatting: () => false,
      indentListItems: () => false,
      outdentListItems: () => false
    }),
    on: jest.fn(),
    off: jest.fn(),
    chain: () => ({
      focus: () => ({ run: () => true }),
      scrollIntoView: () => ({ openCreateHyperlinkPopover: () => ({ run: () => true }) })
    })
  } as unknown as Editor
}

describe('EditorToolbar', () => {
  const initialAuth = useAuthStore.getState()
  const initialSettings = useStore.getState().settings

  beforeEach(() => {
    padSurfaceOpener.resetHosts()
    useAuthStore.setState({ profile: { id: OWNER_ID } as never, session: null })
    useStore.setState({
      settings: {
        ...initialSettings,
        isAuthServiceAvailable: true,
        padMode: 'editing',
        authorizedScope: null,
        accessRemoved: false,
        providerStatus: 'saved',
        metadata: {
          ...initialSettings.metadata,
          documentId: 'doc-1',
          ownerId: OWNER_ID,
          effectiveRole: 'owner',
          generalAccess: 'edit'
        },
        editor: {
          ...initialSettings.editor,
          loading: false,
          providerSyncing: false,
          isMobile: false,
          instance: makeEditorStub() as never,
          filterResult: { sortedSlugs: [] } as never
        }
      }
    })
  })

  afterEach(() => {
    cleanup()
    padSurfaceOpener.resetHosts()
    useAuthStore.setState(initialAuth)
    useStore.setState({ settings: initialSettings })
  })

  it('renders the mode switcher as icon + chevron only in editing and viewing modes while keeping menu labels', () => {
    const { rerender } = render(<EditorToolbar showMenus />)

    const modeTrigger = screen.getByTestId('toolbar-pad-mode')
    expect(modeTrigger).toHaveAccessibleName('Editing mode')
    expect(modeTrigger.textContent).toBe('')

    fireEvent.click(modeTrigger)
    expect(screen.getByTestId('pad-mode-editing')).toHaveTextContent('Editing')
    expect(screen.getByTestId('pad-mode-viewing')).toHaveTextContent('Viewing')

    act(() => {
      useStore.getState().setWorkspaceSetting('padMode', 'viewing')
    })
    rerender(<EditorToolbar showMenus />)

    const viewingTrigger = screen.getByTestId('toolbar-pad-mode')
    expect(viewingTrigger).toHaveAccessibleName('Viewing mode')
    expect(viewingTrigger.textContent).toBe('')
  })

  it('renders Menus before Undo when showMenus is set, keeps it in viewing and view-only modes, and opens commandJump', () => {
    const openCommandJump = jest.fn()
    padSurfaceOpener.registerHost('commandJump', openCommandJump)

    const { rerender } = render(<EditorToolbar />)
    expect(screen.queryByTestId('toolbar-menus')).not.toBeInTheDocument()

    rerender(<EditorToolbar showMenus />)
    const menusBtn = screen.getByTestId('toolbar-menus')
    const undoBtn = screen.getByTestId('toolbar-undo')
    expect(
      menusBtn.compareDocumentPosition(undoBtn) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(menusBtn).toHaveAccessibleName('Search menus')

    fireEvent.click(menusBtn)
    expect(openCommandJump).toHaveBeenCalledTimes(1)

    act(() => {
      useStore.getState().setWorkspaceSetting('padMode', 'viewing')
    })
    rerender(<EditorToolbar showMenus />)
    expect(screen.getByTestId('toolbar-menus')).toBeInTheDocument()

    act(() => {
      useStore.setState((state) => ({
        settings: {
          ...state.settings,
          padMode: 'editing',
          authorizedScope: 'readonly',
          metadata: {
            ...state.settings.metadata,
            ownerId: '22222222-2222-4222-8222-222222222222',
            effectiveRole: 'view'
          }
        }
      }))
    })
    rerender(<EditorToolbar showMenus />)
    expect(screen.getByTestId('toolbar-access-chip')).toHaveTextContent('View only')
    expect(screen.getByTestId('toolbar-menus')).toBeInTheDocument()
  })
})
