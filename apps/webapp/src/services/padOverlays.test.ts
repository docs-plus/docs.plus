import { desktopPadGeometryActions } from '@services/desktopPadGeometry'
import { overlayRegistry, usePadOverlay } from '@services/overlayRegistry'
import { padOverlays } from '@services/padOverlays'
import { useChatStore, useSheetStore, useStore } from '@stores'
import { render } from '@testing-library/react'
import { createElement } from 'react'

const cleanupHandles: Array<() => void> = []

function registerForTest(...args: Parameters<typeof padOverlays.register>): () => void {
  const unreg = padOverlays.register(...args)
  cleanupHandles.push(unreg)
  return unreg
}

beforeEach(() => {
  document.body.innerHTML = ''
  useStore.getState().setWorkspaceEditorSetting('isMobile', false)
  useSheetStore.getState().closeSheet()
  useChatStore.getState().destroyChatRoom()
  desktopPadGeometryActions.syncChatOpen(false)
})

afterEach(() => {
  while (cleanupHandles.length > 0) {
    cleanupHandles.pop()?.()
  }
  document.body.innerHTML = ''
})

describe('padOverlays', () => {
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
    useChatStore.getState().setPaneMode('closed')
    expect(padOverlays.canRun('pad-find')).toBe(true)

    useChatStore.getState().setPaneMode('half')
    expect(padOverlays.canRun('pad-find')).toBe(false)

    useChatStore.getState().setPaneMode('expanded')
    expect(padOverlays.canRun('pad-find')).toBe(false)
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
})
