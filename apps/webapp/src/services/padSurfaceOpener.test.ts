import { createPadSurfaceOpener } from '@services/padSurfaceOpener'
import { authStore, useSheetStore, useStore, type Workspace } from '@stores'
import type { Editor } from '@tiptap/core'
import { PAD_MAIN_ID } from '@utils/resolveDesktopPadGeometry'

const OWNER_ID = '11111111-1111-4111-8111-111111111111'
type AuthState = ReturnType<typeof authStore.getState>
const fakeProfile = (id: string) => ({ id }) as NonNullable<AuthState['profile']>

function makeFakeEditor(destroyed = false): Editor {
  return {
    isDestroyed: destroyed
  } as unknown as Editor
}

describe('padSurfaceOpener', () => {
  const initialAuth = authStore.getState()
  const initialWorkspace = useStore.getState().settings

  beforeEach(() => {
    authStore.setState({ profile: fakeProfile(OWNER_ID), session: null })
    useSheetStore.getState().closeSheet()
    useStore.setState({
      settings: {
        ...initialWorkspace,
        metadata: {
          ...initialWorkspace.metadata,
          documentId: 'doc-1',
          ownerId: OWNER_ID,
          generalAccess: 'edit',
          isPrivate: false,
          effectiveRole: 'owner'
        } as Workspace['metadata'],
        providerStatus: 'saved',
        authorizedScope: null,
        accessRemoved: false,
        padMode: 'editing',
        fullRead: false,
        editor: {
          ...initialWorkspace.editor,
          isMobile: false,
          instance: makeFakeEditor() as never
        }
      }
    })
  })

  afterEach(() => {
    authStore.setState(initialAuth)
    useStore.setState({ settings: initialWorkspace })
    useSheetStore.getState().closeSheet()
    document.body.innerHTML = ''
  })

  it('dispatches mobile sheets directly and dismisses the soft keyboard before switching to mediaInsert', () => {
    useStore.getState().setWorkspaceEditorSetting('isMobile', true)
    const order: string[] = []
    const dismissKeyboard = jest.fn(() => {
      order.push('dismissKeyboard')
    })
    const sheetStore = useSheetStore.getState()
    const origOpenSheet = sheetStore.openSheet
    const origSwitchSheet = sheetStore.switchSheet
    const openSheetSpy = jest.spyOn(sheetStore, 'openSheet')
    const switchSheetSpy = jest
      .spyOn(sheetStore, 'switchSheet')
      .mockImplementation((sheet, data) => {
        order.push(`switchSheet:${sheet}`)
        useSheetStore.setState({ activeSheet: sheet, sheetData: (data ?? {}) as never })
      })

    try {
      const opener = createPadSurfaceOpener({ dismissKeyboard })
      expect(opener.canOpen('filter')).toBe(true)
      expect(opener.canOpen('documentSettings')).toBe(true)
      expect(opener.canOpen('insertMedia')).toBe(true)

      expect(opener.open('filter')).toBe(true)
      expect(openSheetSpy).toHaveBeenCalledWith('filters')
      expect(useSheetStore.getState().activeSheet).toBe('filters')

      // When a sheet is already open, opening another sheet switches cleanly instead of colliding.
      expect(opener.open('share')).toBe(true)
      expect(switchSheetSpy).toHaveBeenCalledWith('share')

      const editor = makeFakeEditor()
      order.length = 0
      expect(opener.open('insertMedia', { editor })).toBe(true)
      expect(dismissKeyboard).toHaveBeenCalledWith(editor)
      expect(switchSheetSpy).toHaveBeenLastCalledWith('mediaInsert', { editor })
      expect(order).toEqual(['dismissKeyboard', 'switchSheet:mediaInsert'])

      // Editing-locked mobile pads block insertMedia before the mobile shortcut returns true.
      useStore.getState().setWorkspaceSetting('authorizedScope', 'readonly')
      expect(opener.canOpen('insertMedia')).toBe(false)
      expect(opener.open('insertMedia', { editor })).toBe(false)
    } finally {
      openSheetSpy.mockRestore()
      switchSheetSpy.mockRestore()
      useSheetStore.setState({ openSheet: origOpenSheet, switchSheet: origSwitchSheet })
    }
  })

  it('exits fullRead and reveals document before invoking desktop pad-hosted surfaces, and gates insertMedia on desktop editability', () => {
    const order: string[] = []
    const exitFullRead = jest.fn(() => {
      order.push('exitFullRead')
      useStore.getState().setWorkspaceSetting('fullRead', false)
      return true
    })
    const revealDocument = jest.fn((afterReveal: () => void) => {
      order.push('revealDocument')
      afterReveal()
    })

    const opener = createPadSurfaceOpener({ exitFullRead, revealDocument })
    const onSettings = jest.fn(() => order.push('host:documentSettings'))
    const onInsertMedia = jest.fn(() => order.push('host:insertMedia'))
    const onFilter = jest.fn(() => order.push('host:filter'))
    opener.registerHost('documentSettings', onSettings)
    opener.registerHost('insertMedia', onInsertMedia)
    opener.registerHost('filter', onFilter)

    // In fullRead: insertMedia and filter are blocked; Details exits fullRead silently, reveals document, then invokes the desktop host.
    useStore.getState().setWorkspaceSetting('fullRead', true)
    expect(opener.canOpen('insertMedia')).toBe(false)
    expect(opener.open('insertMedia')).toBe(false)
    expect(onInsertMedia).not.toHaveBeenCalled()
    expect(opener.canOpen('filter')).toBe(false)
    expect(opener.open('filter')).toBe(false)
    expect(onFilter).not.toHaveBeenCalled()

    expect(opener.canOpen('documentSettings')).toBe(true)
    expect(opener.open('documentSettings')).toBe(true)
    expect(exitFullRead).toHaveBeenCalledWith({ announce: false })
    expect(order).toEqual(['exitFullRead', 'revealDocument', 'host:documentSettings'])

    // In Viewing mode: insertMedia stays blocked; returning to Editing re-enables it.
    useStore.getState().setWorkspaceSetting('padMode', 'viewing')
    expect(opener.canOpen('insertMedia')).toBe(false)
    useStore.getState().setWorkspaceSetting('padMode', 'editing')
    expect(opener.canOpen('insertMedia')).toBe(true)
    expect(opener.open('insertMedia')).toBe(true)
    expect(onInsertMedia).toHaveBeenCalledTimes(1)
  })

  it('gates presentQr on public access, preserves fullRead, and defaults returnEl to #pad-main during fullRead', () => {
    const exitFullRead = jest.fn(() => true)
    const revealDocument = jest.fn((afterReveal: () => void) => afterReveal())
    const opener = createPadSurfaceOpener({ exitFullRead, revealDocument })
    const onPresentQr = jest.fn()
    opener.registerHost('presentQr', onPresentQr)

    const padMain = document.createElement('main')
    padMain.id = PAD_MAIN_ID
    document.body.appendChild(padMain)

    // Invite-only document blocks presentQr centrally.
    useStore.setState((state) => ({
      settings: {
        ...state.settings,
        metadata: { ...state.settings.metadata, generalAccess: 'invite', isPrivate: true }
      }
    }))
    expect(opener.canOpen('presentQr')).toBe(false)
    expect(opener.open('presentQr')).toBe(false)
    expect(onPresentQr).not.toHaveBeenCalled()

    // Public document in fullRead: NEVER exits fullRead; missing returnEl falls back to #pad-main.
    useStore.setState((state) => ({
      settings: {
        ...state.settings,
        fullRead: true,
        metadata: { ...state.settings.metadata, generalAccess: 'edit', isPrivate: false }
      }
    }))
    expect(opener.canOpen('presentQr')).toBe(true)
    expect(opener.open('presentQr')).toBe(true)
    expect(exitFullRead).not.toHaveBeenCalled()
    expect(revealDocument).not.toHaveBeenCalled()
    expect(onPresentQr).toHaveBeenLastCalledWith({ returnEl: padMain })

    // Explicit returnEl (e.g. FullReadBar QR button) wins over #pad-main fallback.
    const qrButton = document.createElement('button')
    expect(opener.open('presentQr', { returnEl: qrButton })).toBe(true)
    expect(onPresentQr).toHaveBeenLastCalledWith({ returnEl: qrButton })
  })

  it('protects the live host from StrictMode or HMR stale cleanup via identity-checked unregister', () => {
    const opener = createPadSurfaceOpener({
      revealDocument: (afterReveal) => afterReveal()
    })
    const firstHost = jest.fn()
    const secondHost = jest.fn()

    const unregisterFirst = opener.registerHost('filter', firstHost)
    const unregisterSecond = opener.registerHost('filter', secondHost)

    // Stale unmount of the first host must NOT wipe the live second host.
    unregisterFirst()
    expect(opener.canOpen('filter')).toBe(true)
    expect(opener.open('filter')).toBe(true)
    expect(firstHost).not.toHaveBeenCalled()
    expect(secondHost).toHaveBeenCalledTimes(1)

    // Unmounting the live second host clears the registration cleanly.
    unregisterSecond()
    expect(opener.canOpen('filter')).toBe(false)
    expect(opener.open('filter')).toBe(false)
  })

  it('supports bookmarks on desktop (exiting fullRead and revealing document) and mobile (sheet open/switch gated by sign-in)', () => {
    const order: string[] = []
    const exitFullRead = jest.fn(() => {
      order.push('exitFullRead')
      useStore.getState().setWorkspaceSetting('fullRead', false)
      return true
    })
    const revealDocument = jest.fn((afterReveal: () => void) => {
      order.push('revealDocument')
      afterReveal()
    })
    const opener = createPadSurfaceOpener({ exitFullRead, revealDocument })
    const onBookmarks = jest.fn(() => order.push('host:bookmarks'))

    expect(opener.canOpen('bookmarks')).toBe(false)
    const unregister = opener.registerHost('bookmarks', onBookmarks)
    useStore.getState().setWorkspaceSetting('fullRead', true)
    expect(opener.canOpen('bookmarks')).toBe(true)
    expect(opener.open('bookmarks')).toBe(true)
    expect(order).toEqual(['exitFullRead', 'revealDocument', 'host:bookmarks'])
    unregister()

    // Mobile opens bookmarks sheet when signed in and blocks when signed out.
    useStore.getState().setWorkspaceEditorSetting('isMobile', true)
    expect(opener.canOpen('bookmarks')).toBe(true)
    expect(opener.open('bookmarks')).toBe(true)
    expect(useSheetStore.getState().activeSheet).toBe('bookmarks')

    authStore.setState({ profile: null, session: null })
    expect(opener.canOpen('bookmarks')).toBe(false)
    expect(opener.open('bookmarks')).toBe(false)
  })

  it('opens commandJump without exiting fullRead or revealing document on desktop, and switches sheet on mobile', () => {
    const exitFullRead = jest.fn(() => true)
    const revealDocument = jest.fn((afterReveal: () => void) => afterReveal())
    const opener = createPadSurfaceOpener({ exitFullRead, revealDocument })
    const onCommandJump = jest.fn()

    expect(opener.canOpen('commandJump')).toBe(false)
    opener.registerHost('commandJump', onCommandJump)
    useStore.getState().setWorkspaceSetting('fullRead', true)

    expect(opener.canOpen('commandJump')).toBe(true)
    expect(opener.open('commandJump')).toBe(true)
    expect(exitFullRead).not.toHaveBeenCalled()
    expect(revealDocument).not.toHaveBeenCalled()
    expect(onCommandJump).toHaveBeenCalledTimes(1)

    useStore.getState().setWorkspaceEditorSetting('isMobile', true)
    useSheetStore.getState().openSheet('filters')
    expect(opener.open('commandJump')).toBe(true)
    expect(useSheetStore.getState().activeSheet).toBe('commandJump')
  })
})
