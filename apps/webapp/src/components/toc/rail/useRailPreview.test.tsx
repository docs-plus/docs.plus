import { createInitialHistoryState, useHistoryStore, useStore } from '@stores'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'

import { TocSectionPreview } from './TocSectionPreview'
import { type RailPreviewApi, useRailPreview } from './useRailPreview'

jest.mock('../utils/sectionPreviewClone', () => ({
  buildSectionPreview: jest.fn(() => null)
}))

jest.mock('@services/channelUnread', () => ({
  useChannelUnread: () => ({ unreadCount: 0, hasMessages: false, hasFoldedUnread: false })
}))

const TICKS = [
  { id: 'h-1', label: 'Architecture', edited: true },
  { id: 'h-2', label: 'Appendix', edited: false }
] as const

function RailPreviewHarness({
  sectionEdited,
  onApi
}: {
  sectionEdited: boolean
  onApi?: (api: RailPreviewApi) => void
}) {
  const navRef = useRef<HTMLElement>(null)
  const tick1Ref = useRef<HTMLButtonElement>(null)
  const tick2Ref = useRef<HTMLButtonElement>(null)
  const { openId, api, cardRef } = useRailPreview(navRef)
  onApi?.(api)

  const openTick = TICKS.find((t) => t.id === openId) ?? null
  const referenceEl =
    openId === 'h-1' ? tick1Ref.current : openId === 'h-2' ? tick2Ref.current : null

  return (
    <div>
      <nav ref={navRef} aria-label="Table of contents">
        <button
          ref={tick1Ref}
          type="button"
          data-toc-id="h-1"
          onFocus={(e) => api.tickFocus(e, 'h-1')}
          onBlur={(e) => api.tickBlur(e, 'h-1')}
          onKeyDown={(e) => api.tickKeyDown(e, 'h-1')}>
          Tick 1
        </button>
        <button
          ref={tick2Ref}
          type="button"
          data-toc-id="h-2"
          onFocus={(e) => api.tickFocus(e, 'h-2')}
          onBlur={(e) => api.tickBlur(e, 'h-2')}
          onKeyDown={(e) => api.tickKeyDown(e, 'h-2')}>
          Tick 2
        </button>
      </nav>
      <TocSectionPreview
        headingId={openId}
        label={openTick?.label ?? ''}
        sectionEdited={openId === 'h-1' ? sectionEdited : false}
        referenceEl={referenceEl}
        api={api}
        cardRef={cardRef}
      />
    </div>
  )
}

const originalMatches = Element.prototype.matches
const originalGetClientRects = Element.prototype.getClientRects
const originalResizeObserver = globalThis.ResizeObserver
const JSDOM_RECURSIVE_PSEUDO_RE = /:(modal|popover-open|fullscreen|open|closed)\b/

beforeAll(() => {
  Element.prototype.matches = function (selector: string) {
    if (selector === ':focus-visible') return document.activeElement === this
    if (JSDOM_RECURSIVE_PSEUDO_RE.test(selector)) return false
    return originalMatches.call(this, selector)
  }
  Element.prototype.getClientRects = function () {
    if (!this.isConnected || this.hasAttribute('hidden')) {
      return [] as unknown as DOMRectList
    }
    return [{ width: 80, height: 24 }] as unknown as DOMRectList
  }
})

afterAll(() => {
  cleanup()
  Element.prototype.matches = originalMatches
  Element.prototype.getClientRects = originalGetClientRects
})

beforeEach(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver
  }
  useHistoryStore.setState(createInitialHistoryState())
  useStore.getState().setWorkspaceSetting('metadata', {
    documentId: 'doc-rail-1'
  } as ReturnType<typeof useStore.getState>['settings']['metadata'])
  window.history.replaceState(null, '', '/doc-rail-1')
})

afterEach(() => {
  cleanup()
  jest.restoreAllMocks()
  useHistoryStore.setState(createInitialHistoryState())
  window.history.replaceState(null, '', '/doc-rail-1')
  globalThis.ResizeObserver = originalResizeObserver
})

function focusTick(id: string): HTMLElement {
  const tick = document.querySelector<HTMLElement>(`[data-toc-id="${id}"]`)!
  act(() => {
    tick.focus()
  })
  return tick
}

describe('useRailPreview multi-tabbable stepping & TocSectionPreview edited cue', () => {
  it('steps Tab forward through Chat and Section edited buttons then out, and Shift+Tab back to the tick', () => {
    render(<RailPreviewHarness sectionEdited />)
    const tick1 = focusTick('h-1')
    const tick2 = document.querySelector<HTMLElement>('[data-toc-id="h-2"]')!

    const chatBtn = screen.getByRole('button', { name: 'Open chatroom for Architecture' })
    const editedBtn = screen.getByRole('button', { name: 'Section edited, view changes' })

    // Tick -> first button (Chat)
    act(() => {
      fireEvent.keyDown(tick1, { key: 'Tab' })
    })
    expect(document.activeElement).toBe(chatBtn)
    expect(document.querySelector('[data-toc-rail-preview="h-1"]')).toBeInTheDocument()

    // Chat -> second button (Section edited · View changes)
    act(() => {
      fireEvent.keyDown(chatBtn, { key: 'Tab' })
    })
    expect(document.activeElement).toBe(editedBtn)
    expect(document.querySelector('[data-toc-rail-preview="h-1"]')).toBeInTheDocument()

    // Shift+Tab: Section edited -> Chat (card stays open)
    act(() => {
      fireEvent.keyDown(editedBtn, { key: 'Tab', shiftKey: true })
    })
    expect(document.activeElement).toBe(chatBtn)
    expect(document.querySelector('[data-toc-rail-preview="h-1"]')).toBeInTheDocument()

    // Shift+Tab: Chat -> trigger tick (card stays open)
    act(() => {
      fireEvent.keyDown(chatBtn, { key: 'Tab', shiftKey: true })
    })
    expect(document.activeElement).toBe(tick1)
    expect(document.querySelector('[data-toc-rail-preview="h-1"]')).toBeInTheDocument()

    // Step forward through both buttons and out past tick-1 to tick-2
    act(() => {
      fireEvent.keyDown(tick1, { key: 'Tab' })
    })
    expect(document.activeElement).toBe(chatBtn)
    act(() => {
      fireEvent.keyDown(chatBtn, { key: 'Tab' })
    })
    expect(document.activeElement).toBe(editedBtn)
    act(() => {
      fireEvent.keyDown(editedBtn, { key: 'Tab' })
    })
    expect(document.activeElement).toBe(tick2)
    expect(document.querySelector('[data-toc-rail-preview="h-1"]')).not.toBeInTheDocument()
  })

  it('keeps 1-button card Tab / Shift+Tab behavior unchanged when sectionEdited is false', () => {
    render(<RailPreviewHarness sectionEdited={false} />)
    const tick1 = focusTick('h-1')
    const tick2 = document.querySelector<HTMLElement>('[data-toc-id="h-2"]')!

    const chatBtn = screen.getByRole('button', { name: 'Open chatroom for Architecture' })
    expect(document.querySelector('[data-toc-preview-edited]')).not.toBeInTheDocument()

    act(() => {
      fireEvent.keyDown(tick1, { key: 'Tab' })
    })
    expect(document.activeElement).toBe(chatBtn)

    // Shift+Tab returns straight to tick-1
    act(() => {
      fireEvent.keyDown(chatBtn, { key: 'Tab', shiftKey: true })
    })
    expect(document.activeElement).toBe(tick1)

    // Forward Tab from sole button exits straight to tick-2
    act(() => {
      fireEvent.keyDown(tick1, { key: 'Tab' })
    })
    expect(document.activeElement).toBe(chatBtn)
    act(() => {
      fireEvent.keyDown(chatBtn, { key: 'Tab' })
    })
    expect(document.activeElement).toBe(tick2)
    expect(document.querySelector('[data-toc-rail-preview="h-1"]')).not.toBeInTheDocument()
  })

  it('Escape from Section edited button dismisses card and restores focus to trigger without reopening', () => {
    render(<RailPreviewHarness sectionEdited />)
    const tick1 = focusTick('h-1')
    const chatBtn = screen.getByRole('button', { name: 'Open chatroom for Architecture' })
    const editedBtn = screen.getByRole('button', { name: 'Section edited, view changes' })

    act(() => {
      fireEvent.keyDown(tick1, { key: 'Tab' })
    })
    act(() => {
      fireEvent.keyDown(chatBtn, { key: 'Tab' })
    })
    expect(document.activeElement).toBe(editedBtn)

    act(() => {
      fireEvent.keyDown(editedBtn, { key: 'Escape' })
    })
    expect(document.activeElement).toBe(tick1)
    expect(document.querySelector('[data-toc-rail-preview]')).not.toBeInTheDocument()
  })

  it('clicking Section edited · View changes dismisses the preview and arms section compare with label', async () => {
    render(<RailPreviewHarness sectionEdited />)
    focusTick('h-1')

    const editedBtn = screen.getByRole('button', { name: 'Section edited, view changes' })
    await act(async () => {
      fireEvent.click(editedBtn)
    })

    expect(document.querySelector('[data-toc-rail-preview]')).not.toBeInTheDocument()
    const historyState = useHistoryStore.getState()
    expect(historyState.sectionScope.tocId).toBe('h-1')
    expect(historyState.sectionScope.headingText).toBe('Architecture')
    expect(historyState.pendingCompare).toEqual({
      kind: 'section',
      documentId: 'doc-rail-1',
      tocId: 'h-1',
      since: null
    })
    expect(window.location.hash).toBe('#history?section=h-1')
  })

  it('preserves the safe-triangle corridor when pointer moves diagonally across empty rail padding', () => {
    jest.useFakeTimers()
    let railApi: RailPreviewApi | null = null
    try {
      render(
        <RailPreviewHarness
          sectionEdited={false}
          onApi={(api) => {
            railApi = api
          }}
        />
      )

      // Dwell on tick h-1 to open preview and seed departure point `from` = (16, 100).
      act(() => {
        railApi!.pointer({ kind: 'rail', x: 16, y: 100, tickId: 'h-1' })
        jest.advanceTimersByTime(100)
      })
      const card = document.querySelector<HTMLElement>('[data-toc-rail-preview="h-1"]')
      expect(card).toBeInTheDocument()
      jest.spyOn(card!, 'getBoundingClientRect').mockReturnValue({
        top: 60,
        bottom: 220,
        left: 48,
        right: 368,
        width: 320,
        height: 160,
        x: 48,
        y: 60,
        toJSON: () => ({})
      } as DOMRect)

      // Pointer moves diagonally through empty rail padding (tickId: null), then into gap corridor.
      act(() => {
        railApi!.pointer({ kind: 'rail', x: 24, y: 112, tickId: null })
        railApi!.pointer({ kind: 'off', x: 36, y: 120 })
        jest.advanceTimersByTime(200)
      })

      expect(document.querySelector('[data-toc-rail-preview="h-1"]')).toBeInTheDocument()
    } finally {
      jest.useRealTimers()
    }
  })
})
