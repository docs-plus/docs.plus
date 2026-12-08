import { overlayRegistry } from '@services/overlayRegistry'
import { padOverlays } from '@services/padOverlays'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'

import { TocDelegatedTooltip } from './TocDelegatedTooltip'

function TooltipHarness({ disabled = false }: { disabled?: boolean }) {
  const containerRef = useRef<HTMLDivElement>(null)
  return (
    <div ref={containerRef}>
      <button type="button" data-toc-tip="Toggle" data-toc-tip-placement="top">
        Fold
      </button>
      <TocDelegatedTooltip containerRef={containerRef} disabled={disabled} />
    </div>
  )
}

const originalMatchMedia = window.matchMedia
const originalResizeObserver = globalThis.ResizeObserver
const originalMatches = Element.prototype.matches

const JSDOM_RECURSIVE_PSEUDO_RE = /:(modal|popover-open|fullscreen|open|closed)\b/

beforeAll(() => {
  // jsdom 26 / nwsapi 2.2.27 recurses via `matchesNative` on top-layer pseudo-classes
  // (queried by Floating UI `isTopLayer` for `strategy: 'fixed'`) until stack overflow.
  Element.prototype.matches = function (selector: string) {
    if (JSDOM_RECURSIVE_PSEUDO_RE.test(selector)) return false
    return originalMatches.call(this, selector)
  }
})

afterAll(() => {
  cleanup()
  Element.prototype.matches = originalMatches
})

beforeEach(() => {
  jest.useFakeTimers()
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: query === '(hover: hover)',
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false
    })
  })
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver
  }
})

afterEach(() => {
  cleanup()
  jest.useRealTimers()
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: originalMatchMedia
  })
  globalThis.ResizeObserver = originalResizeObserver
})

function openTooltipByHover(trigger: HTMLElement) {
  act(() => {
    fireEvent(trigger, new Event('pointerover', { bubbles: true }))
  })
  act(() => {
    jest.advanceTimersByTime(200)
  })
}

describe('TocDelegatedTooltip overlayRegistry integration', () => {
  it('closes only the tooltip on first Escape before Full Chat capture exit runs, then allows exit on second Escape', () => {
    render(<TooltipHarness />)
    const trigger = screen.getByRole('button', { name: 'Fold' })

    const onFullChatExit = jest.fn()
    const onKeyDownCapture = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (!padOverlays.canRun('full-chat-exit')) return
      onFullChatExit()
    }
    window.addEventListener('keydown', onKeyDownCapture, true)

    try {
      expect(overlayRegistry.hasLayer('passive')).toBe(false)
      expect(padOverlays.canRun('full-chat-exit')).toBe(true)

      openTooltipByHover(trigger)

      expect(screen.getByRole('tooltip')).toHaveTextContent('Toggle')
      expect(overlayRegistry.hasLayer('passive')).toBe(true)
      expect(padOverlays.canRun('full-chat-exit')).toBe(false)
      // Passive overlays must never block layout shortcuts.
      expect(padOverlays.canRun('chat-layout')).toBe(true)

      // First Escape: closes tooltip and stays in Full Chat Mode.
      act(() => {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      })

      expect(onFullChatExit).not.toHaveBeenCalled()
      expect(screen.queryByRole('tooltip')).toBeNull()
      expect(overlayRegistry.hasLayer('passive')).toBe(false)
      expect(padOverlays.canRun('full-chat-exit')).toBe(true)

      // Second Escape: Full Chat capture listener is now unblocked.
      act(() => {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      })

      expect(onFullChatExit).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener('keydown', onKeyDownCapture, true)
    }
  })

  it('dismisses and unregisters on overlayRegistry.dismissTransient (layout switch)', () => {
    render(<TooltipHarness />)
    openTooltipByHover(screen.getByRole('button', { name: 'Fold' }))

    expect(screen.getByRole('tooltip')).toBeInTheDocument()
    expect(overlayRegistry.hasLayer('passive')).toBe(true)

    act(() => {
      overlayRegistry.dismissTransient()
    })

    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(overlayRegistry.hasLayer('passive')).toBe(false)
  })

  it('unregisters cleanly when disabled or unmounted while open', () => {
    const { rerender, unmount } = render(<TooltipHarness />)
    openTooltipByHover(screen.getByRole('button', { name: 'Fold' }))
    expect(overlayRegistry.hasLayer('passive')).toBe(true)

    rerender(<TooltipHarness disabled />)
    expect(overlayRegistry.hasLayer('passive')).toBe(false)
    expect(screen.queryByRole('tooltip')).toBeNull()

    rerender(<TooltipHarness disabled={false} />)
    openTooltipByHover(screen.getByRole('button', { name: 'Fold' }))
    expect(overlayRegistry.hasLayer('passive')).toBe(true)

    unmount()
    expect(overlayRegistry.hasLayer('passive')).toBe(false)
  })
})
