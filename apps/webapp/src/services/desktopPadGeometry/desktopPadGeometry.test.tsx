import { ChatroomPanelLayout } from '@components/chatroom/components/Chatroom/layouts/ChatroomPanelLayout'
import {
  desktopPadGeometryActions,
  useDesktopChatSash,
  useDesktopPadGeometry,
  useDesktopPadShell
} from '@services/desktopPadGeometry'
import { applyRaw, setActiveEditorRowEl } from '@services/desktopPadGeometry/store'
import { act, fireEvent, render } from '@testing-library/react'
import { CHAT_MIN_HEIGHT, PAD_CHAT_REGION_ID, PAD_MAIN_ID } from '@utils/resolveDesktopPadGeometry'
import { useEffect, useRef } from 'react'

function createRafDriver() {
  let now = 0
  let nextId = 1
  const callbacks = new Map<number, FrameRequestCallback>()

  const rafSpy = jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    const id = nextId++
    callbacks.set(id, cb)
    return id
  })
  const cafSpy = jest.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    callbacks.delete(id)
  })
  const perfSpy = jest.spyOn(performance, 'now').mockImplementation(() => now)

  const step = (deltaMs: number) => {
    now += deltaMs
    const pending = Array.from(callbacks.entries())
    callbacks.clear()
    for (const [, cb] of pending) {
      cb(now)
    }
  }

  return {
    step,
    restore: () => {
      rafSpy.mockRestore()
      cafSpy.mockRestore()
      perfSpy.mockRestore()
    }
  }
}

function ChatSashHarness({ onSnapClose }: { onSnapClose: () => void }) {
  const { containerRef, sashProps } = useDesktopChatSash({ onSnapClose })
  return (
    <div ref={containerRef} data-testid="chat-panel">
      {sashProps && (
        <div
          data-testid="chat-sash"
          onPointerDown={sashProps.onPointerDown}
          onMouseDown={sashProps.onMouseDown}
        />
      )}
    </div>
  )
}

function PadShellHarness({ onRender }: { onRender: () => void }) {
  onRender()
  const editorRowRef = useRef<HTMLDivElement>(null)
  const tocRef = useRef<HTMLDivElement>(null)
  const padPaneRef = useRef<HTMLDivElement>(null)
  const toolbarsRef = useRef<HTMLDivElement>(null)

  useDesktopPadShell({ editorRowRef, tocRef, padPaneRef, toolbarsRef })

  return (
    <div>
      <div ref={toolbarsRef} />
      <div ref={editorRowRef}>
        <div ref={padPaneRef} />
        <div ref={tocRef} />
      </div>
    </div>
  )
}

beforeEach(() => {
  localStorage.clear()
  desktopPadGeometryActions.syncViewportMetrics(1440, 900)
  applyRaw({
    chatOpen: false,
    preferredDock: 'bottom',
    desktopLayout: 'bottom',
    tocMode: 'wide',
    chatStoredHeight: 410,
    chatStoredWidth: 420,
    activeDrag: 'none',
    isSettlingChat: false
  })
})

afterEach(() => {
  setActiveEditorRowEl(null)
  jest.restoreAllMocks()
})

describe('desktopPadGeometry', () => {
  it('commits settle-hide and settle-min atomically without bouncing --chat-panel-height or double-notifying subscribers', () => {
    const raf = createRafDriver()
    const editorRow = document.createElement('div')
    document.body.appendChild(editorRow)
    setActiveEditorRowEl(editorRow)

    const recordedHeights: string[] = []
    const origSetProperty = editorRow.style.setProperty.bind(editorRow.style)
    jest.spyOn(editorRow.style, 'setProperty').mockImplementation((prop, value, priority) => {
      if (prop === '--chat-panel-height') recordedHeights.push(value ?? '')
      origSetProperty(prop, value, priority)
    })

    try {
      // 1. settle-hide: drag Bottom Dock from 410px down to 100px (< 160px snap), release, settle to 0px.
      desktopPadGeometryActions.syncChatOpen(true, 'bottom')
      const { getByTestId, unmount } = render(
        <ChatSashHarness onSnapClose={() => desktopPadGeometryActions.syncChatOpen(false)} />
      )
      const panel = getByTestId('chat-panel')
      Object.defineProperty(panel, 'offsetHeight', { configurable: true, value: 410 })

      fireEvent.mouseDown(getByTestId('chat-sash'), { button: 0, clientY: 500 })
      fireEvent.mouseMove(document, { clientY: 810 }) // delta +310 -> sign -1 -> 100px
      act(() => raf.step(16))
      fireEvent.mouseUp(document)

      expect(useDesktopPadGeometry.getState().isSettlingChat).toBe(true)
      recordedHeights.length = 0

      let settleNotifications = 0
      const unsub = useDesktopPadGeometry.subscribe(() => {
        settleNotifications += 1
      })

      // Complete the 120ms settle tween.
      act(() => raf.step(200))
      unsub()

      expect(useDesktopPadGeometry.getState().effectiveLayout).toBe('closed')
      expect(useDesktopPadGeometry.getState().isSettlingChat).toBe(false)
      expect(settleNotifications).toBe(1)
      expect(recordedHeights.length).toBeGreaterThanOrEqual(2)
      expect(recordedHeights.every((v) => v === '0px')).toBe(true) // never bounces back to 410px

      // 2. settle-min: drag Bottom Dock from 410px down to 220px (between 160px and 320px), settle to 320px.
      act(() => {
        desktopPadGeometryActions.syncChatOpen(true, 'bottom')
      })
      fireEvent.mouseDown(getByTestId('chat-sash'), { button: 0, clientY: 500 })
      fireEvent.mouseMove(document, { clientY: 690 }) // 410 - 190 = 220px
      act(() => raf.step(16))
      fireEvent.mouseUp(document)

      expect(useDesktopPadGeometry.getState().isSettlingChat).toBe(true)
      recordedHeights.length = 0

      let minNotifications = 0
      const unsubMin = useDesktopPadGeometry.subscribe(() => {
        minNotifications += 1
      })

      act(() => raf.step(200))
      unsubMin()

      expect(useDesktopPadGeometry.getState().effectiveChatHeight).toBe(CHAT_MIN_HEIGHT)
      expect(useDesktopPadGeometry.getState().isSettlingChat).toBe(false)
      expect(minNotifications).toBe(1)
      expect(recordedHeights).not.toContain('410px')
      expect(recordedHeights[recordedHeights.length - 1]).toBe(`${CHAT_MIN_HEIGHT}px`)

      unmount()
    } finally {
      raf.restore()
      editorRow.remove()
    }
  })

  it('keeps useDesktopPadShell immune to chat-only drag, settle, and height commits', () => {
    const origResizeObserver = global.ResizeObserver
    global.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver

    let renders = 0
    try {
      const { unmount } = render(<PadShellHarness onRender={() => (renders += 1)} />)
      const baseline = renders

      act(() => {
        desktopPadGeometryActions.syncChatOpen(true, 'bottom')
        applyRaw({ activeDrag: 'chat-bottom' })
        applyRaw({ isSettlingChat: true, activeDrag: 'none' })
        applyRaw({ chatStoredHeight: 520, isSettlingChat: false })
        desktopPadGeometryActions.syncChatOpen(false)
      })

      expect(renders).toBe(baseline)
      unmount()
    } finally {
      global.ResizeObserver = origResizeObserver
    }
  })

  it('persists dock and opens chat in one atomic store write via syncChatOpen({ persistDock: true })', () => {
    let notifications = 0
    const unsub = useDesktopPadGeometry.subscribe(() => {
      notifications += 1
    })
    try {
      const effective = desktopPadGeometryActions.syncChatOpen(true, 'right', { persistDock: true })
      expect(effective).toBe('right')
      expect(useDesktopPadGeometry.getState().preferredDock).toBe('right')
      expect(notifications).toBe(1)
    } finally {
      unsub()
    }
  })

  it('exposes strictly one main landmark in Full Chat Mode, rescues focus before hiding #padPane, and keeps ChatroomPanelLayout mounted across transitions', () => {
    const origResizeObserver = global.ResizeObserver
    global.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver

    let childMounts = 0
    function FeedProbe() {
      useEffect(() => {
        childMounts += 1
      }, [])
      return <div data-testid="feed-probe" />
    }

    function FullChatLandmarkHarness() {
      const editorRowRef = useRef<HTMLDivElement>(null)
      const tocRef = useRef<HTMLDivElement>(null)
      const padPaneRef = useRef<HTMLDivElement>(null)
      const toolbarsRef = useRef<HTMLDivElement>(null)

      useDesktopPadShell({ editorRowRef, tocRef, padPaneRef, toolbarsRef })

      return (
        <div>
          <div ref={toolbarsRef} />
          <div ref={editorRowRef}>
            <div id="padPane" ref={padPaneRef}>
              <main id={PAD_MAIN_ID} tabIndex={-1}>
                <button type="button" data-testid="pad-focus-target">
                  Edit
                </button>
              </main>
            </div>
            <ChatroomPanelLayout>
              <FeedProbe />
            </ChatroomPanelLayout>
            <div ref={tocRef} />
          </div>
        </div>
      )
    }

    const exposedMains = (container: HTMLElement) =>
      Array.from(container.querySelectorAll('main, [role="main"]')).filter(
        (el) => !el.closest('[hidden], [aria-hidden="true"], [inert]')
      )

    try {
      desktopPadGeometryActions.syncChatOpen(true, 'bottom')
      const { container, getByTestId, unmount } = render(<FullChatLandmarkHarness />)
      const padPane = container.querySelector<HTMLDivElement>('#padPane')!
      const chatRegion = container.querySelector<HTMLDivElement>(`#${PAD_CHAT_REGION_ID}`)!

      // Bottom Dock: #pad-main is the sole main landmark; chat is a region.
      expect(chatRegion.getAttribute('role')).toBe('region')
      expect(padPane.inert).toBe(false)
      expect(padPane.hidden).toBe(false)
      expect(padPane.getAttribute('aria-hidden')).toBeNull()
      expect(exposedMains(container).map((el) => el.id)).toEqual([PAD_MAIN_ID])
      expect(childMounts).toBe(1)

      // Right Dock: still #pad-main as sole main landmark, zero remounts.
      act(() => {
        desktopPadGeometryActions.setDesktopLayout('right', false)
      })
      expect(chatRegion.getAttribute('role')).toBe('region')
      expect(exposedMains(container).map((el) => el.id)).toEqual([PAD_MAIN_ID])
      expect(childMounts).toBe(1)

      // Focus inside #padPane, then enter Full Chat Mode: focus must rescue to #pad-chat-region
      // before #padPane becomes inert + hidden + aria-hidden, and #pad-chat-region becomes the sole main.
      getByTestId('pad-focus-target').focus()
      expect(document.activeElement).toBe(getByTestId('pad-focus-target'))

      act(() => {
        desktopPadGeometryActions.setDesktopLayout('full', false)
      })
      expect(document.activeElement).toBe(chatRegion)
      expect(chatRegion.getAttribute('role')).toBe('main')
      expect(chatRegion.className).toContain('focus-visible:ring-2')
      expect(chatRegion.className).toContain('focus-visible:ring-primary')
      expect(chatRegion.className).toContain('focus-visible:ring-inset')
      expect(padPane.inert).toBe(true)
      expect(padPane.hidden).toBe(true)
      expect(padPane.getAttribute('aria-hidden')).toBe('true')
      expect(exposedMains(container).map((el) => el.id)).toEqual([PAD_CHAT_REGION_ID])
      expect(childMounts).toBe(1)

      // Step down to Right Dock: #padPane restores, #pad-chat-region returns to region, zero remounts.
      act(() => {
        desktopPadGeometryActions.setDesktopLayout('right', false)
      })
      expect(chatRegion.getAttribute('role')).toBe('region')
      expect(padPane.inert).toBe(false)
      expect(padPane.hidden).toBe(false)
      expect(padPane.getAttribute('aria-hidden')).toBeNull()
      expect(exposedMains(container).map((el) => el.id)).toEqual([PAD_MAIN_ID])
      expect(childMounts).toBe(1)

      unmount()
    } finally {
      global.ResizeObserver = origResizeObserver
    }
  })
})
