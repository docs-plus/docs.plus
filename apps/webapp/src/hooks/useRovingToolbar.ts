import {
  type FocusEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef
} from 'react'

/** Clamped roving focus step for a horizontal `role="toolbar"` (no wrap at ends). */
function resolveRovingToolbarIndex(
  currentIndex: number,
  key: string,
  count: number
): number | null {
  if (count <= 0 || currentIndex < 0 || currentIndex >= count) return null

  switch (key) {
    case 'ArrowRight':
      return Math.min(count - 1, currentIndex + 1)
    case 'ArrowLeft':
      return Math.max(0, currentIndex - 1)
    case 'Home':
      return 0
    case 'End':
      return count - 1
    default:
      return null
  }
}

function isNotHiddenWithin(el: HTMLElement, root: HTMLElement): boolean {
  let node: HTMLElement | null = el
  while (node && node !== root) {
    if (node.hidden) return false
    node = node.parentElement
  }
  return true
}

function getVisibleToolbarButtons(root: HTMLElement): HTMLButtonElement[] {
  return Array.from(root.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')).filter(
    (btn) => isNotHiddenWithin(btn, root)
  )
}

function applyRovingTabIndex(root: HTMLElement, activeButton: HTMLButtonElement | null): void {
  const allButtons = Array.from(root.querySelectorAll<HTMLButtonElement>('button'))
  for (const btn of allButtons) {
    const nextTabIndex = btn === activeButton ? 0 : -1
    if (btn.tabIndex !== nextTabIndex) {
      btn.tabIndex = nextTabIndex
    }
  }
}

/**
 * Manages WAI-ARIA clamped roving `tabIndex` inside a horizontal `role="toolbar"`.
 * `ArrowLeft` / `ArrowRight` stop at the ends; `Home` / `End` jump to ends.
 */
export function useRovingToolbar(syncKey?: string) {
  const toolbarRef = useRef<HTMLDivElement>(null)

  const syncTabStops = useCallback(() => {
    const root = toolbarRef.current
    if (!root) return
    const visible = getVisibleToolbarButtons(root)
    if (visible.length === 0) return

    const active = document.activeElement
    const currentVisible =
      active instanceof HTMLButtonElement && visible.includes(active)
        ? active
        : (visible.find((btn) => btn.tabIndex === 0) ?? visible[0])

    applyRovingTabIndex(root, currentVisible)
  }, [])

  useLayoutEffect(() => {
    syncTabStops()
  }, [syncKey, syncTabStops])

  // One persistent observer catches child-owned button mounts/disabled toggles
  // without tearing down on syncKey changes.
  useEffect(() => {
    const root = toolbarRef.current
    if (!root || typeof MutationObserver === 'undefined') return

    const observer = new MutationObserver(() => {
      syncTabStops()
    })
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled', 'hidden']
    })
    return () => observer.disconnect()
  }, [syncTabStops])

  const onFocusCapture = useCallback((event: FocusEvent<HTMLDivElement>) => {
    const root = toolbarRef.current
    if (!root) return
    const target = event.target
    if (!(target instanceof HTMLButtonElement) || target.disabled) return
    if (!root.contains(target)) return
    applyRovingTabIndex(root, target)
  }, [])

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    const root = toolbarRef.current
    if (!root) return
    const active = document.activeElement
    if (!(active instanceof HTMLButtonElement) || !root.contains(active)) return
    // An open combobox keeps focus on its trigger and owns these keys.
    if (event.defaultPrevented) return
    if (active.getAttribute('role') === 'combobox' && active.ariaExpanded === 'true') return

    const visible = getVisibleToolbarButtons(root)
    const currentIndex = visible.indexOf(active)
    const nextIndex = resolveRovingToolbarIndex(currentIndex, event.key, visible.length)
    if (nextIndex === null) return

    event.preventDefault()
    const target = visible[nextIndex]
    applyRovingTabIndex(root, target)
    target.focus()
  }, [])

  return { toolbarRef, onKeyDown, onFocusCapture }
}
