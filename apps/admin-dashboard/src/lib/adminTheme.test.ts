import { afterEach, describe, expect, it } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import {
  _resetAdminThemeForTest,
  ADMIN_THEME_STORAGE_KEY,
  ADMIN_THEMES,
  applyAdminTheme,
  getClientSnapshot,
  getServerSnapshot,
  subscribeAdminTheme,
  THEME_BOOT_SCRIPT,
  toggleAdminTheme,
  useAdminTheme,
  writeStoredAdminTheme
} from './adminTheme'

interface MockBrowserOptions {
  initialDomTheme?: string | null
  initialStorage?: Record<string, string>
  prefersDark?: boolean
  blockStorage?: boolean
}

const originalWindow = globalThis.window
const originalDocument = globalThis.document
const originalLocalStorage = globalThis.localStorage

function installMockBrowser(options: MockBrowserOptions = {}) {
  const {
    initialDomTheme = 'docsplus',
    initialStorage = {},
    prefersDark = false,
    blockStorage = false
  } = options

  const store = new Map<string, string>(Object.entries(initialStorage))
  let domTheme: string | null = initialDomTheme
  let storageWrites = 0

  const storageListeners = new Set<(event: StorageEvent) => void>()
  let addEventCalls = 0
  let removeEventCalls = 0

  const mockLocalStorage = {
    getItem(key: string): string | null {
      if (blockStorage) throw new Error('SecurityError: storage blocked')
      return store.has(key) ? (store.get(key) ?? null) : null
    },
    setItem(key: string, value: string): void {
      storageWrites += 1
      if (blockStorage) throw new Error('SecurityError: storage blocked')
      store.set(key, value)
    },
    removeItem(key: string): void {
      if (blockStorage) throw new Error('SecurityError: storage blocked')
      store.delete(key)
    }
  }

  const mockDocument = {
    documentElement: {
      getAttribute(name: string): string | null {
        return name === 'data-theme' ? domTheme : null
      },
      setAttribute(name: string, value: string): void {
        if (name === 'data-theme') domTheme = value
      }
    }
  }

  const mockWindow = {
    localStorage: mockLocalStorage,
    matchMedia(query: string) {
      return {
        matches: prefersDark && query.includes('prefers-color-scheme') && query.includes('dark')
      }
    },
    addEventListener(type: string, listener: (event: StorageEvent) => void): void {
      if (type === 'storage') {
        addEventCalls += 1
        storageListeners.add(listener)
      }
    },
    removeEventListener(type: string, listener: (event: StorageEvent) => void): void {
      if (type === 'storage') {
        removeEventCalls += 1
        storageListeners.delete(listener)
      }
    }
  }

  Object.defineProperty(globalThis, 'window', {
    value: mockWindow,
    configurable: true,
    writable: true
  })
  Object.defineProperty(globalThis, 'document', {
    value: mockDocument,
    configurable: true,
    writable: true
  })
  Object.defineProperty(globalThis, 'localStorage', {
    value: mockLocalStorage,
    configurable: true,
    writable: true
  })

  return {
    store,
    getDomTheme: () => domTheme,
    getStorageWrites: () => storageWrites,
    getStorageListenerCount: () => storageListeners.size,
    getAddEventCalls: () => addEventCalls,
    getRemoveEventCalls: () => removeEventCalls,
    dispatchStorageEvent(key: string | null, newValue: string | null): void {
      const event = { key, newValue } as StorageEvent
      for (const listener of Array.from(storageListeners)) {
        listener(event)
      }
    }
  }
}

function restoreGlobals(): void {
  _resetAdminThemeForTest()
  Object.defineProperty(globalThis, 'window', {
    value: originalWindow,
    configurable: true,
    writable: true
  })
  Object.defineProperty(globalThis, 'document', {
    value: originalDocument,
    configurable: true,
    writable: true
  })
  Object.defineProperty(globalThis, 'localStorage', {
    value: originalLocalStorage,
    configurable: true,
    writable: true
  })
}

afterEach(() => {
  restoreGlobals()
})

describe('THEME_BOOT_SCRIPT', () => {
  it('embeds the shared storage key and theme names', () => {
    expect(THEME_BOOT_SCRIPT).toContain(ADMIN_THEME_STORAGE_KEY)
    for (const theme of ADMIN_THEMES) {
      expect(THEME_BOOT_SCRIPT).toContain(theme)
    }
  })

  it('applies stored dark theme before hydration', () => {
    const env = installMockBrowser({
      initialDomTheme: 'docsplus',
      initialStorage: {
        [ADMIN_THEME_STORAGE_KEY]: JSON.stringify({
          state: { theme: 'docsplus-dark' },
          version: 0
        })
      },
      prefersDark: false
    })

    new Function(THEME_BOOT_SCRIPT)()
    expect(env.getDomTheme()).toBe('docsplus-dark')
  })

  it('prefers explicit stored light theme over prefers-color-scheme: dark', () => {
    const env = installMockBrowser({
      initialDomTheme: 'docsplus-dark',
      initialStorage: {
        [ADMIN_THEME_STORAGE_KEY]: JSON.stringify({
          state: { theme: 'docsplus' },
          version: 0
        })
      },
      prefersDark: true
    })

    new Function(THEME_BOOT_SCRIPT)()
    expect(env.getDomTheme()).toBe('docsplus')
  })

  it('falls back to prefers-color-scheme: dark when storage is empty, invalid, or blocked', () => {
    const cases: MockBrowserOptions[] = [
      { initialStorage: {}, prefersDark: true },
      { initialStorage: { [ADMIN_THEME_STORAGE_KEY]: '{bad-json' }, prefersDark: true },
      { initialStorage: { [ADMIN_THEME_STORAGE_KEY]: 'null' }, prefersDark: true },
      {
        initialStorage: {
          [ADMIN_THEME_STORAGE_KEY]: JSON.stringify({ state: { theme: 'unknown' }, version: 0 })
        },
        prefersDark: true
      },
      { blockStorage: true, prefersDark: true }
    ]

    for (const opts of cases) {
      restoreGlobals()
      const env = installMockBrowser({ initialDomTheme: 'docsplus', ...opts })
      expect(() => new Function(THEME_BOOT_SCRIPT)()).not.toThrow()
      expect(env.getDomTheme()).toBe('docsplus-dark')
    }
  })

  it('leaves light theme untouched when storage is empty and OS is light', () => {
    const env = installMockBrowser({ initialDomTheme: 'docsplus', prefersDark: false })
    new Function(THEME_BOOT_SCRIPT)()
    expect(env.getDomTheme()).toBe('docsplus')
  })
})

describe('storage serialization', () => {
  it('writes the backwards-compatible { state: { theme }, version: 0 } shape', () => {
    installMockBrowser()

    writeStoredAdminTheme('docsplus-dark')
    expect(localStorage.getItem(ADMIN_THEME_STORAGE_KEY)).toBe(
      JSON.stringify({ state: { theme: 'docsplus-dark' }, version: 0 })
    )

    writeStoredAdminTheme('docsplus')
    expect(localStorage.getItem(ADMIN_THEME_STORAGE_KEY)).toBe(
      JSON.stringify({ state: { theme: 'docsplus' }, version: 0 })
    )
  })

  it('swallows blocked storage writes', () => {
    installMockBrowser({ blockStorage: true })
    expect(() => writeStoredAdminTheme('docsplus-dark')).not.toThrow()
  })
})

describe('useSyncExternalStore snapshots and mutations', () => {
  it('returns a constant cached server snapshot', () => {
    const a = getServerSnapshot()
    const b = getServerSnapshot()
    expect(Object.is(a, b)).toBe(true)
    expect(a).toEqual({ theme: 'docsplus', hydrated: false })
  })

  it('lazily initializes client snapshot from DOM data-theme without writing back to storage', () => {
    const env = installMockBrowser({ initialDomTheme: 'docsplus-dark' })

    const first = getClientSnapshot()
    const second = getClientSnapshot()

    expect(Object.is(first, second)).toBe(true)
    expect(first).toEqual({ theme: 'docsplus-dark', hydrated: true })
    expect(env.getStorageWrites()).toBe(0)
  })

  it('renders the unhydrated server snapshot during SSR', () => {
    function Probe() {
      const { theme, hydrated } = useAdminTheme()
      return createElement('span', null, `${theme}:${String(hydrated)}`)
    }

    expect(renderToStaticMarkup(createElement(Probe))).toBe('<span>docsplus:false</span>')
  })

  it('applyAdminTheme and toggleAdminTheme update DOM, storage, snapshot, and listeners', () => {
    const env = installMockBrowser({ initialDomTheme: 'docsplus' })
    let notifications = 0
    const unsub = subscribeAdminTheme(() => {
      notifications += 1
    })

    expect(toggleAdminTheme()).toBe('docsplus-dark')
    expect(env.getDomTheme()).toBe('docsplus-dark')
    expect(getClientSnapshot()).toEqual({ theme: 'docsplus-dark', hydrated: true })
    expect(localStorage.getItem(ADMIN_THEME_STORAGE_KEY)).toBe(
      JSON.stringify({ state: { theme: 'docsplus-dark' }, version: 0 })
    )
    expect(notifications).toBe(1)

    // Re-applying the same theme writes storage/DOM without redundant notifications.
    applyAdminTheme('docsplus-dark')
    expect(notifications).toBe(1)

    expect(toggleAdminTheme()).toBe('docsplus')
    expect(env.getDomTheme()).toBe('docsplus')
    expect(getClientSnapshot()).toEqual({ theme: 'docsplus', hydrated: true })
    expect(notifications).toBe(2)

    unsub()
  })

  it('toggles cleanly even when localStorage is blocked', () => {
    const env = installMockBrowser({ initialDomTheme: 'docsplus-dark', blockStorage: true })
    let notifications = 0
    const unsub = subscribeAdminTheme(() => {
      notifications += 1
    })

    expect(toggleAdminTheme()).toBe('docsplus')
    expect(env.getDomTheme()).toBe('docsplus')
    expect(getClientSnapshot()).toEqual({ theme: 'docsplus', hydrated: true })
    expect(notifications).toBe(1)

    unsub()
  })
})

describe('cross-tab storage synchronization', () => {
  it('attaches window storage listener only while subscriber count > 0', () => {
    const env = installMockBrowser({ initialDomTheme: 'docsplus' })

    expect(env.getStorageListenerCount()).toBe(0)

    const unsub1 = subscribeAdminTheme(() => {})
    expect(env.getStorageListenerCount()).toBe(1)
    expect(env.getAddEventCalls()).toBe(1)

    const unsub2 = subscribeAdminTheme(() => {})
    expect(env.getStorageListenerCount()).toBe(1)
    expect(env.getAddEventCalls()).toBe(1)

    unsub1()
    expect(env.getStorageListenerCount()).toBe(1)
    expect(env.getRemoveEventCalls()).toBe(0)

    unsub2()
    expect(env.getStorageListenerCount()).toBe(0)
    expect(env.getRemoveEventCalls()).toBe(1)

    // Idempotent unsubscribe does not double-remove.
    unsub2()
    expect(env.getRemoveEventCalls()).toBe(1)
  })

  it('syncs DOM and snapshot on matching storage events without writing back to localStorage', () => {
    const env = installMockBrowser({ initialDomTheme: 'docsplus', prefersDark: true })
    let notifications = 0
    const unsub = subscribeAdminTheme(() => {
      notifications += 1
    })

    // Unrelated key is ignored.
    env.dispatchStorageEvent(
      'other-key',
      JSON.stringify({ state: { theme: 'docsplus-dark' }, version: 0 })
    )
    expect(env.getDomTheme()).toBe('docsplus')
    expect(notifications).toBe(0)

    // Corrupt or unknown payloads are ignored without updating DOM or notifying listeners.
    env.dispatchStorageEvent(ADMIN_THEME_STORAGE_KEY, 'not-json')
    env.dispatchStorageEvent(
      ADMIN_THEME_STORAGE_KEY,
      JSON.stringify({ state: { theme: 'other' }, version: 0 })
    )
    expect(env.getDomTheme()).toBe('docsplus')
    expect(notifications).toBe(0)

    // Valid cross-tab theme change updates DOM and notifies without writing back.
    env.dispatchStorageEvent(
      ADMIN_THEME_STORAGE_KEY,
      JSON.stringify({ state: { theme: 'docsplus-dark' }, version: 0 })
    )
    expect(env.getDomTheme()).toBe('docsplus-dark')
    expect(getClientSnapshot()).toEqual({ theme: 'docsplus-dark', hydrated: true })
    expect(notifications).toBe(1)
    expect(env.getStorageWrites()).toBe(0)

    // Explicit light theme from another tab switches back.
    env.dispatchStorageEvent(
      ADMIN_THEME_STORAGE_KEY,
      JSON.stringify({ state: { theme: 'docsplus' }, version: 0 })
    )
    expect(env.getDomTheme()).toBe('docsplus')
    expect(notifications).toBe(2)

    // Cleared storage falls back to OS preference (prefersDark: true).
    env.dispatchStorageEvent(ADMIN_THEME_STORAGE_KEY, null)
    expect(env.getDomTheme()).toBe('docsplus-dark')
    expect(notifications).toBe(3)
    expect(env.getStorageWrites()).toBe(0)

    unsub()
  })
})
