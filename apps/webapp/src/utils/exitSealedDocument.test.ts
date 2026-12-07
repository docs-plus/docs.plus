import { useStore } from '@stores'

import { exitSealedDocument, SEALED_IDB_WIPE_TIMEOUT_MS } from './exitSealedDocument'

jest.mock('@stores', () => {
  const { create: createStore } = jest.requireActual<typeof import('zustand')>('zustand')
  const useStore = createStore((set: any) => ({
    settings: { hocuspocusProvider: { id: 'live-provider' } },
    setWorkspaceSetting: (key: string, value: unknown) =>
      set((s: any) => ({ settings: { ...s.settings, [key]: value } }))
  }))
  return { useStore }
})

const originalIndexedDb = Object.getOwnPropertyDescriptor(window, 'indexedDB')

afterEach(() => {
  jest.useRealTimers()
  if (originalIndexedDb) {
    Object.defineProperty(window, 'indexedDB', originalIndexedDb)
  } else {
    Reflect.deleteProperty(window, 'indexedDB')
  }
})

describe('exitSealedDocument', () => {
  it('awaits persistence.clearData before navigating and clears the timeout timer', async () => {
    jest.useFakeTimers()
    const order: string[] = []
    let resolveClear!: () => void
    const clearData = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveClear = () => {
            order.push('clearData:done')
            resolve()
          }
        })
    )
    const stopReconnect = jest.fn(() => order.push('stopReconnect'))
    const destroyProvider = jest.fn(() => order.push('destroyProvider'))
    const navigate = jest.fn((to: string) => order.push(`navigate:${to}`))

    const exitPromise = exitSealedDocument({
      to: '/sealed-doc',
      documentId: 'doc-1',
      persistence: { clearData },
      stopReconnect,
      destroyProvider,
      navigate
    })

    expect(order).toEqual(['stopReconnect', 'destroyProvider'])
    expect(useStore.getState().settings.hocuspocusProvider).toBeNull()
    expect(clearData).toHaveBeenCalledTimes(1)
    expect(navigate).not.toHaveBeenCalled()

    resolveClear()
    await exitPromise

    expect(order).toEqual([
      'stopReconnect',
      'destroyProvider',
      'clearData:done',
      'navigate:/sealed-doc'
    ])
    expect(jest.getTimerCount()).toBe(0)
  })

  it('falls back to indexedDB.deleteDatabase when persistence is absent or clearData rejects', async () => {
    const order: string[] = []
    const deleteDatabase = jest.fn((name: string) => {
      order.push(`deleteDatabase:${name}`)
      const req: { onsuccess?: () => void; onerror?: () => void; onblocked?: () => void } = {}
      queueMicrotask(() => {
        order.push('deleteDatabase:onsuccess')
        req.onsuccess?.()
      })
      return req
    })
    Object.defineProperty(window, 'indexedDB', {
      configurable: true,
      value: { deleteDatabase }
    })

    const navigate = jest.fn((to: string) => order.push(`navigate:${to}`))
    await exitSealedDocument({
      to: '/',
      documentId: 'doc-fallback',
      persistence: { clearData: () => Promise.reject(new Error('idb locked')) },
      stopReconnect: jest.fn(),
      destroyProvider: jest.fn(),
      navigate
    })

    expect(order).toEqual(['deleteDatabase:doc-fallback', 'deleteDatabase:onsuccess', 'navigate:/'])
  })

  it('navigates once the wipe timeout expires when IndexedDB stalls', async () => {
    jest.useFakeTimers()
    const navigate = jest.fn()
    const hangingClear = jest.fn(() => new Promise<void>(() => {}))

    const exitPromise = exitSealedDocument({
      to: '/stalled-doc',
      documentId: 'doc-stalled',
      persistence: { clearData: hangingClear },
      stopReconnect: jest.fn(),
      destroyProvider: jest.fn(),
      navigate
    })

    jest.advanceTimersByTime(SEALED_IDB_WIPE_TIMEOUT_MS - 1)
    await Promise.resolve()
    expect(navigate).not.toHaveBeenCalled()

    jest.advanceTimersByTime(1)
    await exitPromise
    expect(navigate).toHaveBeenCalledWith('/stalled-doc')
  })
})
