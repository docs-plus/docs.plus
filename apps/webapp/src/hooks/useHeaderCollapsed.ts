import { useSyncExternalStore } from 'react'

// The `md` breakpoint, for the parts of the header fold that CSS cannot do.
const QUERY = '(width < 48rem)'

const subscribe = (onChange: () => void) => {
  const media = window.matchMedia?.(QUERY)
  media?.addEventListener?.('change', onChange)
  return () => media?.removeEventListener?.('change', onChange)
}

const getSnapshot = () => Boolean(window.matchMedia?.(QUERY).matches)

/** True while the desktop pad header is folded. */
export function useHeaderCollapsed(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, () => false)
}
