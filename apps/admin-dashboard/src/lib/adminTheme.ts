import { useSyncExternalStore } from 'react'

export const ADMIN_THEME_STORAGE_KEY = 'admin-ui-storage'
export const ADMIN_THEMES = ['docsplus', 'docsplus-dark'] as const
export type AdminTheme = (typeof ADMIN_THEMES)[number]

export interface AdminThemeSnapshot {
  readonly theme: AdminTheme
  readonly hydrated: boolean
}

const [LIGHT_THEME, DARK_THEME] = ADMIN_THEMES

const SERVER_SNAPSHOT: AdminThemeSnapshot = Object.freeze({
  theme: LIGHT_THEME,
  hydrated: false
})

const CLIENT_SNAPSHOTS: Readonly<Record<AdminTheme, AdminThemeSnapshot>> = Object.freeze({
  [LIGHT_THEME]: Object.freeze({ theme: LIGHT_THEME, hydrated: true }),
  [DARK_THEME]: Object.freeze({ theme: DARK_THEME, hydrated: true })
})

// Runs before hydration to prevent light-mode flash when the admin uses dark theme.
export const THEME_BOOT_SCRIPT =
  `(function(){try{var t;try{` +
  `var s=JSON.parse(localStorage.getItem(${JSON.stringify(ADMIN_THEME_STORAGE_KEY)})||'{}');` +
  `t=s&&s.state&&s.state.theme` +
  `}catch(e){}` +
  `if(t===${JSON.stringify(LIGHT_THEME)}||t===${JSON.stringify(DARK_THEME)}){` +
  `document.documentElement.setAttribute('data-theme',t)` +
  `}else if(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches){` +
  `document.documentElement.setAttribute('data-theme',${JSON.stringify(DARK_THEME)})` +
  `}}catch(e){}})()`

const listeners = new Set<() => void>()
let clientSnapshot: AdminThemeSnapshot | null = null

export function isAdminTheme(value: unknown): value is AdminTheme {
  return value === LIGHT_THEME || value === DARK_THEME
}

function parseStoredAdminTheme(raw: string | null): AdminTheme | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return null
    const state = (parsed as { state?: unknown }).state
    if (typeof state !== 'object' || state === null) return null
    const theme = (state as { theme?: unknown }).theme
    return isAdminTheme(theme) ? theme : null
  } catch {
    return null
  }
}

function readDomTheme(): AdminTheme {
  if (typeof document === 'undefined') return LIGHT_THEME
  const attr = document.documentElement.getAttribute('data-theme')
  return isAdminTheme(attr) ? attr : LIGHT_THEME
}

function readSystemTheme(): AdminTheme {
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  ) {
    return DARK_THEME
  }
  return LIGHT_THEME
}

export function writeStoredAdminTheme(theme: AdminTheme): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(
      ADMIN_THEME_STORAGE_KEY,
      JSON.stringify({ state: { theme }, version: 0 })
    )
  } catch {
    // Ignore storage failures (private browsing / blocked localStorage).
  }
}

function syncDomAndNotify(theme: AdminTheme): void {
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', theme)
  }
  const nextSnapshot = CLIENT_SNAPSHOTS[theme]
  if (clientSnapshot === nextSnapshot) return
  clientSnapshot = nextSnapshot
  for (const listener of Array.from(listeners)) {
    listener()
  }
}

function handleStorageEvent(event: StorageEvent): void {
  if (event.key !== null && event.key !== ADMIN_THEME_STORAGE_KEY) return
  const nextTheme =
    event.key === null || event.newValue === null
      ? readSystemTheme()
      : parseStoredAdminTheme(event.newValue)
  if (!nextTheme) return
  syncDomAndNotify(nextTheme)
}

export function applyAdminTheme(theme: AdminTheme): void {
  writeStoredAdminTheme(theme)
  syncDomAndNotify(theme)
}

export function toggleAdminTheme(): AdminTheme {
  const next: AdminTheme = getClientSnapshot().theme === DARK_THEME ? LIGHT_THEME : DARK_THEME
  applyAdminTheme(next)
  return next
}

export function getServerSnapshot(): AdminThemeSnapshot {
  return SERVER_SNAPSHOT
}

export function getClientSnapshot(): AdminThemeSnapshot {
  if (clientSnapshot === null) {
    clientSnapshot = CLIENT_SNAPSHOTS[readDomTheme()]
  }
  return clientSnapshot
}

export function subscribeAdminTheme(listener: () => void): () => void {
  const wasEmpty = listeners.size === 0
  listeners.add(listener)
  if (wasEmpty && typeof window !== 'undefined') {
    window.addEventListener('storage', handleStorageEvent)
  }

  return () => {
    const removed = listeners.delete(listener)
    if (removed && listeners.size === 0 && typeof window !== 'undefined') {
      window.removeEventListener('storage', handleStorageEvent)
    }
  }
}

export function _resetAdminThemeForTest(): void {
  if (listeners.size > 0 && typeof window !== 'undefined') {
    window.removeEventListener('storage', handleStorageEvent)
  }
  listeners.clear()
  clientSnapshot = null
}

export function useAdminTheme() {
  const { theme, hydrated } = useSyncExternalStore(
    subscribeAdminTheme,
    getClientSnapshot,
    getServerSnapshot
  )

  return {
    theme,
    hydrated,
    setTheme: applyAdminTheme,
    toggleTheme: toggleAdminTheme
  }
}
