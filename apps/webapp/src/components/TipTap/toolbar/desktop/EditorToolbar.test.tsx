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
    useAuthStore.setState(initialAuth)
    useStore.setState({ settings: initialSettings })
  })

  it('renders the mode switcher as icon + chevron only in editing and viewing modes while keeping menu labels', () => {
    const { rerender } = render(<EditorToolbar />)

    const modeTrigger = screen.getByTestId('toolbar-pad-mode')
    expect(modeTrigger).toHaveAccessibleName('Editing mode')
    expect(modeTrigger.textContent).toBe('')

    fireEvent.click(modeTrigger)
    expect(screen.getByTestId('pad-mode-editing')).toHaveTextContent('Editing')
    expect(screen.getByTestId('pad-mode-viewing')).toHaveTextContent('Viewing')

    act(() => {
      useStore.getState().setWorkspaceSetting('padMode', 'viewing')
    })
    rerender(<EditorToolbar />)

    const viewingTrigger = screen.getByTestId('toolbar-pad-mode')
    expect(viewingTrigger).toHaveAccessibleName('Viewing mode')
    expect(viewingTrigger.textContent).toBe('')
  })
})
