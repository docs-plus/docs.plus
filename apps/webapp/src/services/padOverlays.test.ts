import { composerEditorRegistry } from '@components/chatroom/services/composerEditorRegistry'
import { beginReplyToMessage } from '@components/chatroom/utils/composerMemory'
import { desktopPadGeometryActions } from '@services/desktopPadGeometry'
import { overlayRegistry, usePadOverlay } from '@services/overlayRegistry'
import { padOverlays } from '@services/padOverlays'
import {
  authStore,
  DOCKED_WINDOW_ID,
  useChatStore,
  useChatWindowsStore,
  useSheetStore,
  useStore,
  type Workspace
} from '@stores'
import { render } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import type { TMsgRow } from '@types'
import { createElement } from 'react'

const initialAuth = authStore.getState()
const initialWorkspace = useStore.getState().settings

const cleanupHandles: Array<() => void> = []

function registerForTest(...args: Parameters<typeof padOverlays.register>): () => void {
  const unreg = padOverlays.register(...args)
  cleanupHandles.push(unreg)
  return unreg
}

beforeEach(() => {
  document.body.innerHTML = ''
  authStore.setState(initialAuth)
  useStore.setState({ settings: initialWorkspace })
  useStore.getState().setWorkspaceEditorSetting('isMobile', false)
  useSheetStore.getState().closeSheet()
  useChatStore.getState().resetPadChatState()
  useChatWindowsStore.getState().resetAll()
  composerEditorRegistry.unregister(DOCKED_WINDOW_ID)
  desktopPadGeometryActions.syncChatOpen(false)
})

afterEach(() => {
  while (cleanupHandles.length > 0) {
    cleanupHandles.pop()?.()
  }
  authStore.setState(initialAuth)
  useStore.setState({ settings: initialWorkspace })
  useChatStore.getState().resetPadChatState()
  useChatWindowsStore.getState().resetAll()
  composerEditorRegistry.unregister(DOCKED_WINDOW_ID)
  document.body.innerHTML = ''
})

describe('padOverlays', () => {
  it('detects registered modal layers, native open dialogs, and aria-modal via overlayRegistry.hasActiveModal', () => {
    expect(overlayRegistry.hasActiveModal()).toBe(false)

    // Registered modal layer blocks.
    const unregModal = registerForTest({ layer: 'modal' })
    expect(overlayRegistry.hasActiveModal()).toBe(true)
    unregModal()
    expect(overlayRegistry.hasActiveModal()).toBe(false)

    // Non-modal layers do not trigger hasActiveModal.
    const unregPopover = registerForTest({ layer: 'popover' })
    expect(overlayRegistry.hasActiveModal()).toBe(false)
    unregPopover()

    // Closed native <dialog> is ignored; <dialog open> triggers fallback.
    const dialog = document.createElement('dialog')
    document.body.appendChild(dialog)
    expect(overlayRegistry.hasActiveModal()).toBe(false)
    dialog.setAttribute('open', '')
    expect(overlayRegistry.hasActiveModal()).toBe(true)
    dialog.remove()
    expect(overlayRegistry.hasActiveModal()).toBe(false)

    // Unregistered [aria-modal="true"] triggers fallback.
    const ariaModal = document.createElement('div')
    ariaModal.setAttribute('aria-modal', 'true')
    document.body.appendChild(ariaModal)
    expect(overlayRegistry.hasActiveModal()).toBe(true)
    ariaModal.remove()
    expect(overlayRegistry.hasActiveModal()).toBe(false)
  })

  it('enforces the layer blocking matrix across modal, menu, popover, passive, and native dialog fallback', () => {
    // Baseline: every scope allowed on desktop live pad.
    expect(padOverlays.canRun('chat-toggle')).toBe(true)
    expect(padOverlays.canRun('chat-layout')).toBe(true)
    expect(padOverlays.canRun('channel-step')).toBe(true)
    expect(padOverlays.canRun('command-jump')).toBe(true)
    expect(padOverlays.canRun('full-chat-exit')).toBe(true)
    expect(padOverlays.canRun('pad-find')).toBe(true)

    // `modal` blocks all scopes.
    const unregModal = registerForTest({ layer: 'modal' })
    expect(padOverlays.canRun('chat-toggle')).toBe(false)
    expect(padOverlays.canRun('chat-layout')).toBe(false)
    expect(padOverlays.canRun('channel-step')).toBe(false)
    expect(padOverlays.canRun('command-jump')).toBe(false)
    expect(padOverlays.canRun('full-chat-exit')).toBe(false)
    expect(padOverlays.canRun('pad-find')).toBe(false)
    unregModal()

    // `menu` and `popover` block layout/step/Escape-L6 while allowing chat-toggle & command-jump.
    for (const layer of ['menu', 'popover'] as const) {
      const unreg = registerForTest({ layer })
      expect(padOverlays.canRun('chat-toggle')).toBe(true)
      expect(padOverlays.canRun('command-jump')).toBe(true)
      expect(padOverlays.canRun('chat-layout')).toBe(false)
      expect(padOverlays.canRun('channel-step')).toBe(false)
      expect(padOverlays.canRun('full-chat-exit')).toBe(false)
      unreg()
    }

    // `passive` (e.g. TocSectionPreview) NEVER blocks shortcuts, yet still yields Escape Layer 6.
    const unregPassive = registerForTest({ layer: 'passive', dismissOnLayoutSwitch: true })
    expect(padOverlays.canRun('chat-toggle')).toBe(true)
    expect(padOverlays.canRun('chat-layout')).toBe(true)
    expect(padOverlays.canRun('channel-step')).toBe(true)
    expect(padOverlays.canRun('command-jump')).toBe(true)
    expect(padOverlays.canRun('pad-find')).toBe(true)
    expect(padOverlays.canRun('full-chat-exit')).toBe(false)
    unregPassive()

    // Q1 safety net: an unregistered native `<dialog open>` still blocks shortcuts.
    const dialog = document.createElement('dialog')
    dialog.setAttribute('open', '')
    document.body.appendChild(dialog)
    expect(padOverlays.canRun('chat-toggle')).toBe(false)
    expect(padOverlays.canRun('pad-find')).toBe(false)
    dialog.remove()
    expect(padOverlays.canRun('chat-toggle')).toBe(true)
  })

  it('gates pad-find on desktop Full Chat Mode and mobile open Chat pane while allowing desktop dock/closed', () => {
    // Desktop: closed, bottom, right all allow Find; full blocks Find.
    useStore.getState().setWorkspaceEditorSetting('isMobile', false)
    desktopPadGeometryActions.syncChatOpen(false)
    expect(padOverlays.canRun('pad-find')).toBe(true)

    desktopPadGeometryActions.syncChatOpen(true, 'bottom')
    expect(padOverlays.canRun('pad-find')).toBe(true)

    desktopPadGeometryActions.syncChatOpen(true, 'right')
    expect(padOverlays.canRun('pad-find')).toBe(true)

    desktopPadGeometryActions.syncChatOpen(true, 'full')
    expect(padOverlays.canRun('pad-find')).toBe(false)

    // Mobile: closed pane allows Find; half/expanded block Find.
    desktopPadGeometryActions.syncChatOpen(false)
    useStore.getState().setWorkspaceEditorSetting('isMobile', true)
    useChatWindowsStore.getState().setMobilePaneMode('closed')
    expect(padOverlays.canRun('pad-find')).toBe(true)

    useChatWindowsStore.getState().setMobilePaneMode('half')
    expect(padOverlays.canRun('pad-find')).toBe(false)

    useChatWindowsStore.getState().setMobilePaneMode('expanded')
    expect(padOverlays.canRun('pad-find')).toBe(false)
  })

  it('gates pad-mode on modals, menus, popovers, mobile, and desktop Full Chat Mode', () => {
    useStore.getState().setWorkspaceEditorSetting('isMobile', false)
    desktopPadGeometryActions.syncChatOpen(false)
    expect(padOverlays.canRun('pad-mode')).toBe(true)

    const unregPassive = registerForTest({ layer: 'passive' })
    expect(padOverlays.canRun('pad-mode')).toBe(true)
    unregPassive()

    for (const layer of ['modal', 'menu', 'popover'] as const) {
      const unreg = registerForTest({ layer })
      expect(padOverlays.canRun('pad-mode')).toBe(false)
      unreg()
    }

    desktopPadGeometryActions.syncChatOpen(true, 'right')
    expect(padOverlays.canRun('pad-mode')).toBe(true)

    desktopPadGeometryActions.syncChatOpen(true, 'full')
    expect(padOverlays.canRun('pad-mode')).toBe(false)

    desktopPadGeometryActions.syncChatOpen(false)
    useStore.getState().setWorkspaceEditorSetting('isMobile', true)
    expect(padOverlays.canRun('pad-mode')).toBe(false)
  })

  it('suppresses desktop chat and pad-mode shortcuts during fullRead and gates full-read nav/exit by layer', () => {
    useStore.getState().setWorkspaceEditorSetting('isMobile', false)
    useStore.getState().setWorkspaceSetting('fullRead', true)

    expect(padOverlays.canRun('chat-toggle')).toBe(false)
    expect(padOverlays.canRun('chat-layout')).toBe(false)
    expect(padOverlays.canRun('channel-step')).toBe(false)
    expect(padOverlays.canRun('pad-mode')).toBe(false)
    expect(padOverlays.canRun('command-jump')).toBe(true)
    expect(padOverlays.canRun('full-read-nav')).toBe(true)
    expect(padOverlays.canRun('full-read-exit')).toBe(true)

    // Passive overlay (e.g. TocSectionPreview) yields Escape before full-read exit without blocking arrow nav.
    const unregPassive = registerForTest({ layer: 'passive' })
    expect(padOverlays.canRun('full-read-nav')).toBe(true)
    expect(padOverlays.canRun('full-read-exit')).toBe(false)
    unregPassive()

    // Modal (e.g. PresentQrCodeDialog) blocks both full-read nav and full-read exit.
    const unregModal = registerForTest({ layer: 'modal' })
    expect(padOverlays.canRun('full-read-nav')).toBe(false)
    expect(padOverlays.canRun('full-read-exit')).toBe(false)
    unregModal()

    useStore.getState().setWorkspaceSetting('fullRead', false)
    expect(padOverlays.canRun('chat-toggle')).toBe(true)
    expect(padOverlays.canRun('pad-mode')).toBe(true)
  })

  it('dismissTransient calls only dismissOnLayoutSwitch handles, isolates throws, and preserves modals and composer memory', () => {
    const dismissModal = jest.fn()
    const dismissNonTransientPopover = jest.fn()
    const throwingMenu = jest.fn(() => {
      throw new Error('boom')
    })
    const dismissPassive = jest.fn()
    const dismissTransientPopover = jest.fn()

    registerForTest({ layer: 'modal', dismissOnLayoutSwitch: true, dismiss: dismissModal })
    registerForTest({
      layer: 'popover',
      dismissOnLayoutSwitch: false,
      dismiss: dismissNonTransientPopover
    })
    registerForTest({ layer: 'menu', dismissOnLayoutSwitch: true, dismiss: throwingMenu })
    registerForTest({ layer: 'passive', dismissOnLayoutSwitch: true, dismiss: dismissPassive })
    registerForTest({
      layer: 'popover',
      dismissOnLayoutSwitch: true,
      dismiss: dismissTransientPopover
    })

    useChatStore.getState().setReplyMessageMemory('ch-1', { id: 'msg-1' } as never)

    expect(() => padOverlays.dismissTransient()).not.toThrow()
    expect(dismissModal).not.toHaveBeenCalled()
    expect(dismissNonTransientPopover).not.toHaveBeenCalled()
    expect(throwingMenu).toHaveBeenCalledTimes(1)
    expect(dismissPassive).toHaveBeenCalledTimes(1)
    expect(dismissTransientPopover).toHaveBeenCalledTimes(1)
    expect(
      useChatStore.getState().workspaceSettings.channels.get('ch-1')?.replyMessageMemory
    ).toEqual({
      id: 'msg-1'
    })
    useChatStore.getState().setReplyMessageMemory('ch-1', null)
  })

  it('dismissLayer dismisses only the targeted layer, isolates throws, and spares popover, menu, and modal overlays', () => {
    const dismissModal = jest.fn()
    const dismissMenu = jest.fn()
    const dismissPopover = jest.fn()
    const throwingPassive = jest.fn(() => {
      throw new Error('boom')
    })
    const dismissPassive = jest.fn()
    const dismissNonTransientPassive = jest.fn()

    registerForTest({ layer: 'modal', dismissOnLayoutSwitch: true, dismiss: dismissModal })
    registerForTest({ layer: 'menu', dismissOnLayoutSwitch: true, dismiss: dismissMenu })
    registerForTest({ layer: 'popover', dismissOnLayoutSwitch: true, dismiss: dismissPopover })
    registerForTest({ layer: 'passive', dismissOnLayoutSwitch: true, dismiss: throwingPassive })
    registerForTest({ layer: 'passive', dismissOnLayoutSwitch: true, dismiss: dismissPassive })
    registerForTest({
      layer: 'passive',
      dismissOnLayoutSwitch: false,
      dismiss: dismissNonTransientPassive
    })

    expect(() => overlayRegistry.dismissLayer('passive')).not.toThrow()
    expect(dismissModal).not.toHaveBeenCalled()
    expect(dismissMenu).not.toHaveBeenCalled()
    expect(dismissPopover).not.toHaveBeenCalled()
    expect(throwingPassive).toHaveBeenCalledTimes(1)
    expect(dismissPassive).toHaveBeenCalledTimes(1)
    expect(dismissNonTransientPassive).toHaveBeenCalledTimes(1)
  })

  it('keeps unregister idempotent so duplicate unregister never breaks sibling handle counts', () => {
    const unregA = registerForTest({ layer: 'popover' })
    const unregB = registerForTest({ layer: 'popover' })
    expect(padOverlays.canRun('chat-layout')).toBe(false)

    // Calling unregA twice must not remove sibling handle B.
    unregA()
    unregA()
    expect(padOverlays.canRun('chat-layout')).toBe(false)

    unregB()
    expect(padOverlays.canRun('chat-layout')).toBe(true)
  })

  it('invokes a dismiss callback added after initial open in usePadOverlay', () => {
    function Harness({ dismiss }: { dismiss?: () => void }) {
      usePadOverlay(true, { layer: 'popover', dismissOnLayoutSwitch: true, dismiss })
      return null
    }

    const lateDismiss = jest.fn()
    const { rerender, unmount } = render(createElement(Harness, { dismiss: undefined }))
    rerender(createElement(Harness, { dismiss: lateDismiss }))

    overlayRegistry.dismissTransient()
    expect(lateDismiss).toHaveBeenCalledTimes(1)
    unmount()
  })

  it('gates full-chat-exit composer memory checks on a registered composer editor', () => {
    const fakeEditor = { isDestroyed: false } as Editor
    const msg = { id: 'msg-1', channel_id: 'ch-1' } as never
    const comment = { channel_id: 'h-1', content: 'quote', html: '<p>quote</p>' } as never

    useChatWindowsStore.getState().openDocked({ headingId: 'h-1', documentId: 'doc-1' })
    useChatWindowsStore.getState().setWindowChannelId(DOCKED_WINDOW_ID, 'h-1', 'ch-1')

    // Without a mounted MessageComposer (editor not registered), stale reply/edit/comment memory
    // on either `channelId` or `headingId` must never block `full-chat-exit`.
    useChatStore.getState().setReplyMessageMemory('ch-1', msg)
    useChatStore.getState().setEditMessageMemory('ch-1', msg)
    useChatStore.getState().setCommentMessageMemory('h-1', comment)
    expect(padOverlays.canRun('full-chat-exit')).toBe(true)

    // With a registered composer editor, active memory yields Escape first.
    composerEditorRegistry.register(DOCKED_WINDOW_ID, fakeEditor)
    expect(padOverlays.canRun('full-chat-exit')).toBe(false)

    // Clearing reply and edit leaves comment memory on `headingId`, still blocking until cleared.
    useChatStore.getState().setReplyMessageMemory('ch-1', null)
    useChatStore.getState().setEditMessageMemory('ch-1', null)
    expect(padOverlays.canRun('full-chat-exit')).toBe(false)

    useChatStore.getState().setCommentMessageMemory('h-1', null)
    expect(padOverlays.canRun('full-chat-exit')).toBe(true)

    // Unmounting the composer while reply memory is active immediately unblocks `full-chat-exit`.
    useChatStore.getState().setReplyMessageMemory('ch-1', msg)
    expect(padOverlays.canRun('full-chat-exit')).toBe(false)
    composerEditorRegistry.unregister(DOCKED_WINDOW_ID, fakeEditor)
    expect(padOverlays.canRun('full-chat-exit')).toBe(true)
  })

  it('blocks beginReplyToMessage in Can view and anonymous-view channels so full-chat-exit stays unblocked', () => {
    const message = { id: 'msg-1', channel_id: 'ch-1' } as TMsgRow
    useChatWindowsStore.getState().openDocked({ headingId: 'h-1', documentId: 'doc-1' })
    useChatWindowsStore.getState().setWindowChannelId(DOCKED_WINDOW_ID, 'h-1', 'ch-1')

    // Signed-in Can view reader.
    authStore.setState({ profile: { id: 'viewer-1' } as never, session: null })
    useStore.getState().setWorkspaceSettings({
      metadata: {
        documentId: 'doc-1',
        ownerId: 'owner-1',
        generalAccess: 'invite',
        effectiveRole: 'view',
        isPrivate: true,
        readOnly: true
      } as Workspace['metadata'],
      providerStatus: 'saved',
      authorizedScope: 'readonly',
      accessRemoved: false
    })
    expect(beginReplyToMessage(message)).toBe(false)
    expect(
      useChatStore.getState().workspaceSettings.channels.get('ch-1')?.replyMessageMemory
    ).toBeFalsy()
    expect(padOverlays.canRun('full-chat-exit')).toBe(true)

    // Anonymous viewer on a public Can view document.
    authStore.setState({ profile: null, session: null })
    useStore.getState().setWorkspaceSettings({
      metadata: {
        documentId: 'doc-1',
        ownerId: 'owner-1',
        generalAccess: 'view',
        effectiveRole: 'view',
        isPrivate: false,
        readOnly: true
      } as Workspace['metadata'],
      providerStatus: 'saved',
      authorizedScope: 'readonly',
      accessRemoved: false
    })
    expect(beginReplyToMessage(message)).toBe(false)
    expect(
      useChatStore.getState().workspaceSettings.channels.get('ch-1')?.replyMessageMemory
    ).toBeFalsy()
    expect(padOverlays.canRun('full-chat-exit')).toBe(true)

    // Can comment user populates reply memory and yields Escape only while composer is mounted.
    authStore.setState({ profile: { id: 'viewer-1' } as never, session: null })
    useStore.getState().setWorkspaceSettings({
      metadata: {
        documentId: 'doc-1',
        ownerId: 'owner-1',
        generalAccess: 'comment',
        effectiveRole: 'comment',
        isPrivate: false,
        readOnly: true
      } as Workspace['metadata'],
      providerStatus: 'saved',
      authorizedScope: 'readonly',
      accessRemoved: false
    })
    expect(beginReplyToMessage(message)).toBe(true)
    expect(
      useChatStore.getState().workspaceSettings.channels.get('ch-1')?.replyMessageMemory
    ).toEqual(message)
    expect(padOverlays.canRun('full-chat-exit')).toBe(true)

    composerEditorRegistry.register(DOCKED_WINDOW_ID, { isDestroyed: false } as Editor)
    expect(padOverlays.canRun('full-chat-exit')).toBe(false)
  })
})
