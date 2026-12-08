import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { useRovingToolbar } from './useRovingToolbar'

function ToolbarHarness({
  showShare = false,
  hideNotify = false,
  disableMore = false
}: {
  showShare?: boolean
  hideNotify?: boolean
  disableMore?: boolean
}) {
  const syncKey = `${showShare}:${hideNotify}:${disableMore}`
  const { toolbarRef, onKeyDown, onFocusCapture } = useRovingToolbar(syncKey)

  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label="Channel controls"
      onKeyDown={onKeyDown}
      onFocusCapture={onFocusCapture}>
      {showShare && <button type="button">Share</button>}
      <button type="button" hidden={hideNotify}>
        Notifications
      </button>
      <button type="button" disabled={disableMore}>
        More
      </button>
      <button type="button">Close</button>
    </div>
  )
}

afterEach(() => {
  cleanup()
})

describe('useRovingToolbar', () => {
  it('assigns a single tabIndex=0 stop and moves clamped left/right without wrapping onto Close', () => {
    render(<ToolbarHarness showShare />)

    const share = screen.getByRole('button', { name: 'Share' })
    const notify = screen.getByRole('button', { name: 'Notifications' })
    const more = screen.getByRole('button', { name: 'More' })
    const close = screen.getByRole('button', { name: 'Close' })

    expect(share.tabIndex).toBe(0)
    expect(notify.tabIndex).toBe(-1)
    expect(more.tabIndex).toBe(-1)
    expect(close.tabIndex).toBe(-1)

    share.focus()
    // Clamps at start: ArrowLeft must never wrap onto trailing Close.
    fireEvent.keyDown(share, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(share)
    expect(share.tabIndex).toBe(0)
    expect(close.tabIndex).toBe(-1)

    fireEvent.keyDown(share, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(notify)
    expect(notify.tabIndex).toBe(0)
    expect(share.tabIndex).toBe(-1)

    fireEvent.keyDown(notify, { key: 'End' })
    expect(document.activeElement).toBe(close)
    expect(close.tabIndex).toBe(0)

    // Clamps at end: ArrowRight stops at Close.
    fireEvent.keyDown(close, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(close)

    fireEvent.keyDown(close, { key: 'Home' })
    expect(document.activeElement).toBe(share)
    expect(share.tabIndex).toBe(0)
  })

  it('skips hidden and disabled buttons and updates tabIndex when focus enters a later control', () => {
    render(<ToolbarHarness hideNotify disableMore />)

    const close = screen.getByRole('button', { name: 'Close' })
    expect(close.tabIndex).toBe(0)

    const { rerender } = render(<ToolbarHarness showShare />)
    const moreButtons = screen.getAllByRole('button', { name: 'More' })
    const secondMore = moreButtons[moreButtons.length - 1]
    fireEvent.focus(secondMore)
    expect(secondMore.tabIndex).toBe(0)

    // Hiding the currently active stop falls back to the next visible button.
    rerender(<ToolbarHarness showShare disableMore />)
    const shareButtons = screen.getAllByRole('button', { name: 'Share' })
    expect(shareButtons[shareButtons.length - 1].tabIndex).toBe(0)
  })

  it('ignores non-navigation keys', () => {
    render(<ToolbarHarness showShare />)
    const share = screen.getByRole('button', { name: 'Share' })
    share.focus()

    fireEvent.keyDown(share, { key: 'Tab' })
    fireEvent.keyDown(share, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(share)
    expect(share.tabIndex).toBe(0)
  })
})
