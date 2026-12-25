import { useStore } from '@stores'

export const VIRTUAL_KEYBOARD_HEIGHT_THRESHOLD_PX = 72

/**
 * Max visual viewport height seen with the keyboard **closed**. iOS can shrink `innerHeight` with
 * it, so `innerHeight - vv.height` stays 0 and only this peak detects the keyboard. Keyed by
 * layout width, or the portrait peak reads landscape as "keyboard up" after a rotation.
 */
const peakByWidth = new Map<number, number>()

let lastKeyboardOpen: boolean | null = null

export function resetVirtualKeyboardSessionBaseline(): void {
  peakByWidth.clear()
  lastKeyboardOpen = null
}

export function applyVirtualKeyboardToStore(): void {
  const vv = window.visualViewport
  if (!vv) return

  const vvh = vv.height
  const winH = window.innerHeight
  const layoutH = document.documentElement?.clientHeight ?? winH

  const deltaWin = Math.max(0, winH - vvh)
  const deltaLayout = Math.max(0, layoutH - vvh)

  let peak = peakByWidth.get(window.innerWidth) ?? Math.max(vvh, winH, layoutH)

  // iOS: layout viewport can sit at scrollY > 0 while vv.height is already shrunk. Infer a
  // taller “full” band so peak − vvh still detects the keyboard (matches double-tap → FAB races).
  const scrollY = window.scrollY
  if (scrollY > 8) {
    peak = Math.max(peak, vvh + scrollY)
  }

  const th = VIRTUAL_KEYBOARD_HEIGHT_THRESHOLD_PX
  const openByShrink = deltaWin > th || deltaLayout > th
  const openByPeak = peak - vvh > th
  const isKeyboardOpen = openByShrink || openByPeak

  if (!isKeyboardOpen) peak = Math.max(peak, vvh, winH, layoutH)
  peakByWidth.set(window.innerWidth, peak)

  const keyboardHeight = isKeyboardOpen ? Math.max(deltaWin, deltaLayout, peak - vvh) : 0

  const { setKeyboardOpen, setKeyboardHeight, keyboardHeight: prevHeight } = useStore.getState()

  if (lastKeyboardOpen !== isKeyboardOpen) {
    setKeyboardHeight(keyboardHeight)
    setKeyboardOpen(isKeyboardOpen)
    lastKeyboardOpen = isKeyboardOpen
  } else if (isKeyboardOpen && Math.abs(prevHeight - keyboardHeight) > 8) {
    setKeyboardHeight(keyboardHeight)
  }
}

/** After `editor.focus()` — same as listener path (no separate delta-only heuristic). */
export function nudgeVirtualKeyboardOpenFromVisualViewport(): void {
  applyVirtualKeyboardToStore()
}
