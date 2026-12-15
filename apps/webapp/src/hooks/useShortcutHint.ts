import { getShortcutPlatform, type ShortcutPlatform } from '@utils/platform'
import { ariaKeyShortcuts, formatShortcutHint, type ShortcutBinding } from '@utils/shortcuts'
import { useSyncExternalStore } from 'react'

const noopSubscribe = () => () => {}
const getServerPlatform = (): ShortcutPlatform => 'other'

/**
 * SSR-safe shortcut platform detector. Returns `'other'` during SSR and initial hydration,
 * then reconciles to `'apple' | 'windows' | 'other'` on the client with zero hydration mismatch.
 */
export function useShortcutPlatform(): ShortcutPlatform {
  return useSyncExternalStore(noopSubscribe, getShortcutPlatform, getServerPlatform)
}

/** SSR-safe Apple platform check (`false` during SSR/hydration, live client value after). */
export function useIsApplePlatform(): boolean {
  return useShortcutPlatform() === 'apple'
}

/** SSR-safe formatted shortcut hint for the active platform (e.g. `⇧⌘K` or `Ctrl+Shift+K`). */
export function useShortcutHint(shortcut: ShortcutBinding): string {
  return formatShortcutHint(shortcut, useShortcutPlatform())
}

/** SSR-safe WAI-ARIA `aria-keyshortcuts` string for the active platform (never Mac glyphs). */
export function useAriaKeyShortcuts(shortcut: ShortcutBinding): string {
  return ariaKeyShortcuts(shortcut, useShortcutPlatform())
}
