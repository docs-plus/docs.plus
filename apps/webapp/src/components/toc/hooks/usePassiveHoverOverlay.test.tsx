import { overlayRegistry } from '@services/overlayRegistry'
import { act, cleanup, render } from '@testing-library/react'
import { useEffect, useRef } from 'react'

import {
  type PassiveHoverOverlayController,
  type PassiveHoverState,
  usePassiveHoverOverlay
} from './usePassiveHoverOverlay'

interface HarnessHandle {
  active: PassiveHoverState<string, string> | null
  isOpen: boolean
  controller: PassiveHoverOverlayController<string, string>
  navEl: HTMLDivElement | null
  cardEl: HTMLDivElement | null
  outsideEl: HTMLDivElement | null
}

function OverlayHarness({
  openDelayMs = 80,
  closeDelayMs = 120,
  disabled = false,
  withOutside = false,
  withScroll = false,
  onClose,
  onHandle
}: {
  openDelayMs?: number
  closeDelayMs?: number
  disabled?: boolean
  withOutside?: boolean
  withScroll?: boolean
  onClose?: () => void
  onHandle: (handle: HarnessHandle) => void
}) {
  const navRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const outsideRef = useRef<HTMLDivElement>(null)
  const exemptRefs = useRef([navRef, cardRef])

  const { active, isOpen, controller } = usePassiveHoverOverlay<string>({
    openDelayMs,
    closeDelayMs,
    disabled,
    outsideExemptRefs: withOutside ? exemptRefs.current : undefined,
    dismissOnScrollRef: withScroll ? navRef : undefined,
    onClose
  })

  useEffect(() => {
    onHandle({
      active,
      isOpen,
      controller,
      navEl: navRef.current,
      cardEl: cardRef.current,
      outsideEl: outsideRef.current
    })
  })

  return (
    <div>
      <div ref={navRef} data-testid="nav" />
      <div ref={cardRef} data-testid="card" />
      <div ref={outsideRef} data-testid="outside" />
    </div>
  )
}

beforeEach(() => {
  jest.useFakeTimers()
})

afterEach(() => {
  cleanup()
  jest.useRealTimers()
})

describe('usePassiveHoverOverlay', () => {
  it('starts close grace once per exit and cancels it when pointer returns or enters corridor', () => {
    let latest!: HarnessHandle
    const onClose = jest.fn()
    render(<OverlayHarness onClose={onClose} onHandle={(h) => (latest = h)} />)

    act(() => {
      latest.controller.hoverTarget('h1', () => 'h1')
    })
    expect(latest.isOpen).toBe(false)

    act(() => {
      jest.advanceTimersByTime(80)
    })
    expect(latest.isOpen).toBe(true)
    expect(latest.active?.key).toBe('h1')
    expect(overlayRegistry.hasLayer('passive')).toBe(true)

    // Continuous outside pointer moves must not push the 120ms close back.
    for (let i = 0; i < 6; i++) {
      act(() => {
        latest.controller.hoverAway({ held: false })
        jest.advanceTimersByTime(20)
      })
    }
    expect(latest.isOpen).toBe(false)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(overlayRegistry.hasLayer('passive')).toBe(false)

    // Reopen, leave for 40ms, then enter corridor (`held: true`): must stay open.
    act(() => {
      latest.controller.hoverTarget('h1', () => 'h1')
      jest.advanceTimersByTime(80)
    })
    expect(latest.isOpen).toBe(true)

    act(() => {
      latest.controller.hoverAway({ held: false })
      jest.advanceTimersByTime(40)
      latest.controller.hoverAway({ held: true })
      jest.advanceTimersByTime(300)
    })
    expect(latest.isOpen).toBe(true)
  })

  it('keeps keyboard ownership ahead of pointer scrubs and suppresses focus reopen until blur', () => {
    let latest!: HarnessHandle
    render(<OverlayHarness onHandle={(h) => (latest = h)} />)

    act(() => {
      expect(latest.controller.focusOpen('h2', 'h2')).toBe(true)
    })
    expect(latest.active).toEqual({ key: 'h2', value: 'h2', source: 'keyboard' })

    // Pointer scrubbing another target must not steal a keyboard-owned overlay.
    act(() => {
      latest.controller.hoverTarget('h3', () => 'h3')
      jest.advanceTimersByTime(300)
    })
    expect(latest.active?.key).toBe('h2')

    // Escape dismissal with focus suppression blocks immediate focus reopen on the same key.
    act(() => {
      latest.controller.dismiss({ suppressFocus: true })
    })
    expect(latest.isOpen).toBe(false)

    act(() => {
      expect(latest.controller.focusOpen('h2', 'h2')).toBe(false)
    })
    expect(latest.isOpen).toBe(false)

    // Blurring clears focus suppression so a fresh keyboard entry reopens.
    act(() => {
      latest.controller.releaseFocus('h2')
      expect(latest.controller.focusOpen('h2', 'h2')).toBe(true)
    })
    expect(latest.isOpen).toBe(true)
  })

  it('dismisses on Escape, outside pointerdown, and scroll while ignoring exempt containers', () => {
    let latest!: HarnessHandle
    render(<OverlayHarness withOutside withScroll onHandle={(h) => (latest = h)} />)

    act(() => {
      latest.controller.hoverTarget('h1', () => 'h1')
      jest.advanceTimersByTime(80)
    })
    expect(latest.isOpen).toBe(true)

    // Clicking inside exempt nav or card keeps the overlay open.
    act(() => {
      latest.cardEl?.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    expect(latest.isOpen).toBe(true)

    // Clicking outside dismisses immediately.
    act(() => {
      latest.outsideEl?.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    expect(latest.isOpen).toBe(false)

    // Scrolling the container cancels a pending dwell and drops an open overlay.
    act(() => {
      latest.controller.hoverTarget('h2', () => 'h2')
      jest.advanceTimersByTime(80)
    })
    expect(latest.isOpen).toBe(true)

    act(() => {
      latest.navEl?.dispatchEvent(new Event('scroll', { bubbles: false }))
    })
    expect(latest.isOpen).toBe(false)
    expect(overlayRegistry.hasLayer('passive')).toBe(false)
  })
})
