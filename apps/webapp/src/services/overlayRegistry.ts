import { useEffect, useRef } from 'react'

/**
 * - `modal`: Dialog/Modal, alertdialog, native `<dialog>` (PresentQrCode), ChatMediaGallery.
 * - `menu`: ContextMenu, DropdownMenu, MessageHoverMenu.
 * - `popover`: Popover, EmojiPanel, Mention picker, Hyperlink popovers.
 * - `passive`: Hover previews (`TocSectionPreview`), selection comment dock. Dismisses on Escape/layout switch; never blocks shortcuts.
 */
export type OverlayLayer = 'modal' | 'menu' | 'popover' | 'passive'

export interface OverlayHandle {
  layer: OverlayLayer
  /** True for anchor-positioned surfaces whose rects go stale on Bottom <-> Right <-> Full flips. */
  dismissOnLayoutSwitch?: boolean
  dismiss?: () => void
}

type RegisteredOverlay = {
  layer: OverlayLayer
  dismissOnLayoutSwitch: boolean
  dismiss?: () => void
}

const layers: Record<OverlayLayer, Set<RegisteredOverlay>> = {
  modal: new Set(),
  menu: new Set(),
  popover: new Set(),
  passive: new Set()
}

export function register(handle: OverlayHandle): () => void {
  const entry: RegisteredOverlay = {
    layer: handle.layer,
    dismissOnLayoutSwitch: Boolean(handle.dismissOnLayoutSwitch),
    dismiss: handle.dismiss
  }
  const bucket = layers[handle.layer]
  bucket.add(entry)
  let active = true
  return () => {
    if (!active) return
    active = false
    bucket.delete(entry)
  }
}

export function hasLayer(...targetLayers: OverlayLayer[]): boolean {
  return targetLayers.some((layer) => layers[layer].size > 0)
}

/**
 * True when any registered `'modal'` layer is open, or when an unregistered native
 * `<dialog open>` / third-party `[aria-modal="true"]` is mounted in the DOM.
 * Evaluated lazily after shortcut key match (zero cost on typing).
 */
export function hasActiveModal(
  doc?: { querySelector?: (selector: string) => Element | null } | null
): boolean {
  if (hasLayer('modal')) return true
  const targetDoc = doc !== undefined ? doc : typeof document !== 'undefined' ? document : null
  return Boolean(targetDoc?.querySelector?.('dialog[open], [aria-modal="true"]'))
}

function dismissEntries(layer: OverlayLayer, onlyLayoutSwitch: boolean): void {
  for (const entry of Array.from(layers[layer])) {
    if (!entry.dismiss || (onlyLayoutSwitch && !entry.dismissOnLayoutSwitch)) continue
    try {
      entry.dismiss()
    } catch {
      // Isolate throwing overlay callbacks so sibling dismissals always complete.
    }
  }
}

/** Dismisses all registered overlays in `layer`, isolating throwing callbacks. */
export function dismissLayer(layer: OverlayLayer): void {
  dismissEntries(layer, false)
}

/** Dismisses registered `dismissOnLayoutSwitch` overlays across `menu`, `popover`, and `passive`. */
export function dismissTransient(): void {
  for (const layer of ['menu', 'popover', 'passive'] as const) {
    dismissEntries(layer, true)
  }
}

export const overlayRegistry = {
  register,
  hasLayer,
  hasActiveModal,
  dismissLayer,
  dismissTransient
}

/**
 * Registers a UI primitive with `overlayRegistry` while `open` is true.
 * Keeps `dismiss` in a ref so inline callbacks never churn registry membership on re-renders.
 */
export function usePadOverlay(open: boolean, handle: OverlayHandle): void {
  const dismissRef = useRef(handle.dismiss)
  dismissRef.current = handle.dismiss

  const { layer, dismissOnLayoutSwitch } = handle

  useEffect(() => {
    if (!open) return
    return register({
      layer,
      dismissOnLayoutSwitch,
      dismiss: () => dismissRef.current?.()
    })
  }, [open, layer, dismissOnLayoutSwitch])
}
