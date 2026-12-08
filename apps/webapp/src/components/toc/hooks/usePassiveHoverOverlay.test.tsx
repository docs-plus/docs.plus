import { overlayRegistry } from '@services/overlayRegistry'
import { act, cleanup, render } from '@testing-library/react'
import { useEffect } from 'react'

import { isFocusVisible, useDwellTimer, usePassiveHoverOverlay } from './usePassiveHoverOverlay'

type DwellHandle = ReturnType<typeof useDwellTimer<string>>

function OverlayHarness({
  open,
  delayMs = 80,
  onEscape,
  onDrop,
  onDwell
}: {
  open: boolean
  delayMs?: number
  onEscape: () => void
  onDrop?: () => void
  onDwell?: (dwell: DwellHandle) => void
}) {
  const dwell = useDwellTimer<string>(delayMs)
  usePassiveHoverOverlay(open, onEscape, onDrop)

  useEffect(() => {
    onDwell?.(dwell)
  }, [dwell, onDwell])

  return null
}

beforeEach(() => {
  jest.useFakeTimers()
})

afterEach(() => {
  cleanup()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

describe('usePassiveHoverOverlay & useDwellTimer', () => {
  it('attaches document keydown and passive overlay registration strictly while open', () => {
    const addSpy = jest.spyOn(document, 'addEventListener')
    const removeSpy = jest.spyOn(document, 'removeEventListener')
    const onEscape = jest.fn()
    const onDrop = jest.fn()

    const { rerender, unmount } = render(
      <OverlayHarness open={false} onEscape={onEscape} onDrop={onDrop} />
    )

    expect(addSpy.mock.calls.filter(([type]) => type === 'keydown')).toHaveLength(0)
    expect(overlayRegistry.hasLayer('passive')).toBe(false)

    rerender(<OverlayHarness open={true} onEscape={onEscape} onDrop={onDrop} />)
    expect(addSpy.mock.calls.filter(([type]) => type === 'keydown')).toHaveLength(1)
    expect(overlayRegistry.hasLayer('passive')).toBe(true)

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onEscape).toHaveBeenCalledTimes(1)

    act(() => {
      overlayRegistry.dismissTransient()
    })
    expect(onDrop).toHaveBeenCalledTimes(1)

    rerender(<OverlayHarness open={false} onEscape={onEscape} onDrop={onDrop} />)
    expect(removeSpy.mock.calls.filter(([type]) => type === 'keydown')).toHaveLength(1)
    expect(overlayRegistry.hasLayer('passive')).toBe(false)

    unmount()
  })

  it('replaces prior pending dwells and cancels cleanly on cancel() or unmount', () => {
    let dwell!: DwellHandle
    const first = jest.fn()
    const second = jest.fn()
    const { unmount } = render(
      <OverlayHarness open={false} delayMs={80} onEscape={jest.fn()} onDwell={(d) => (dwell = d)} />
    )

    act(() => {
      dwell.schedule('h1', first)
    })
    expect(dwell.isPending()).toBe(true)
    expect(dwell.key()).toBe('h1')

    act(() => {
      jest.advanceTimersByTime(40)
      dwell.schedule('h2', second)
      jest.advanceTimersByTime(79)
    })
    expect(first).not.toHaveBeenCalled()
    expect(second).not.toHaveBeenCalled()
    expect(dwell.key()).toBe('h2')

    act(() => {
      jest.advanceTimersByTime(1)
    })
    expect(second).toHaveBeenCalledTimes(1)
    expect(dwell.isPending()).toBe(false)
    expect(dwell.key()).toBeNull()

    const afterUnmount = jest.fn()
    act(() => {
      dwell.schedule('h3', afterUnmount)
    })
    expect(dwell.isPending()).toBe(true)
    unmount()
    act(() => {
      jest.advanceTimersByTime(200)
    })
    expect(afterUnmount).not.toHaveBeenCalled()
  })

  it('returns false safely from isFocusVisible when matches throws', () => {
    const el = document.createElement('button')
    jest.spyOn(el, 'matches').mockImplementation(() => {
      throw new Error('unsupported')
    })
    expect(isFocusVisible(el)).toBe(false)
  })
})
