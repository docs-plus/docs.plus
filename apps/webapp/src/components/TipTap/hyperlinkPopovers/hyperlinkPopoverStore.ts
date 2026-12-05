import { getDefaultController } from '@docs.plus/extension-hyperlink'
import { overlayRegistry } from '@services/overlayRegistry'
import { useSyncExternalStore } from 'react'

import type { ActivePopover } from './types'

/**
 * Bus from desktop popover entries (called outside React) to
 * `HyperlinkPopoverPortal`. Module value + `useSyncExternalStore`; no
 * zustand or Context.
 */

let active: ActivePopover | null = null
const listeners = new Set<() => void>()

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const setActivePopover = (next: ActivePopover | null): void => {
  active = next
  listeners.forEach((l) => l())
}

export const useActivePopover = (): ActivePopover | null =>
  useSyncExternalStore(
    subscribe,
    () => active,
    () => null
  )

// One-time subscription at module load. Idle = Apply / click-outside / Esc / scroll-stickiness
// loss / route change. A popover that does not hold our host (the preview after Back, another
// link's click) also clears it, so no stale form waits. Flag on `globalThis` prevents duplicate
// listeners under HMR / Jest module-cache replays.
const SUBSCRIPTION_FLAG = '__hyperlinkControllerSubscribed'
const g = globalThis as Record<string, unknown>
if (!g[SUBSCRIPTION_FLAG]) {
  g[SUBSCRIPTION_FLAG] = true
  let unregisterOverlay: (() => void) | null = null
  const syncOverlay = (mounted: boolean) => {
    if (mounted) {
      if (!unregisterOverlay) {
        unregisterOverlay = overlayRegistry.register({
          layer: 'popover',
          dismissOnLayoutSwitch: true,
          dismiss: () => getDefaultController().close()
        })
      }
    } else {
      unregisterOverlay?.()
      unregisterOverlay = null
    }
  }
  const controller = getDefaultController()
  syncOverlay(controller.getState().kind === 'mounted')
  controller.subscribe((state) => {
    syncOverlay(state.kind === 'mounted')
    if (!active) return
    if (state.kind === 'idle' || !state.element.contains(active.host)) setActivePopover(null)
  })
}
