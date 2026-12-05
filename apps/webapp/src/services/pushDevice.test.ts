jest.mock('@utils/push-notifications', () => {
  class MockPushError extends Error {
    code: string
    recoverable: boolean
    constructor(code: string, message: string, recoverable = false) {
      super(message)
      this.name = 'PushError'
      this.code = code
      this.recoverable = recoverable
    }
  }
  return {
    PUSH_INIT_TIMEOUT_MS: 3_000,
    PushError: MockPushError,
    isPushSupported: jest.fn(() => true),
    getPermissionStatus: jest.fn((): NotificationPermission => 'default'),
    onPermissionChange: jest.fn(),
    readSubscriptionTimestamp: jest.fn(() => null),
    clearSubscriptionTimestamp: jest.fn(),
    clearPushRefreshInFlight: jest.fn(),
    refreshSubscriptionIfNeeded: jest.fn(async () => false),
    registerPushSubscription: jest.fn(),
    unregisterPushSubscription: jest.fn(async () => true)
  }
})

jest.mock('@components/toast', () => ({
  Error: jest.fn(),
  Success: jest.fn()
}))

import { useAuthStore } from '@stores'
import { act, renderHook } from '@testing-library/react'
import {
  getPermissionStatus,
  onPermissionChange,
  PushError,
  refreshSubscriptionIfNeeded,
  registerPushSubscription
} from '@utils/push-notifications'

import { pushDevice, usePushDevice } from './pushDevice'

const mockGetPermissionStatus = jest.mocked(getPermissionStatus)
const mockOnPermissionChange = jest.mocked(onPermissionChange)
const mockRefreshSubscription = jest.mocked(refreshSubscriptionIfNeeded)
const mockRegisterPush = jest.mocked(registerPushSubscription)

describe('pushDevice', () => {
  let permissionChangeCb: ((permission: NotificationPermission) => void) | null = null

  beforeEach(async () => {
    permissionChangeCb = null
    mockRegisterPush.mockReset()
    mockRefreshSubscription.mockReset().mockResolvedValue(false)
    mockGetPermissionStatus.mockReturnValue('default')
    mockOnPermissionChange.mockImplementation((cb) => {
      permissionChangeCb = cb
      return () => {
        if (permissionChangeCb === cb) permissionChangeCb = null
      }
    })
    useAuthStore.setState({ profile: { id: 'u-1' } as never })
    await pushDevice.onSignOut()
  })

  it('does not race a mid-flight subscribe() when Permissions change fires granted', async () => {
    let resolveRegister!: (deviceId: string) => void
    mockRegisterPush.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveRegister = resolve
        })
    )

    const { result, unmount } = renderHook(() => usePushDevice())
    await act(async () => {
      await Promise.resolve()
    })

    mockRefreshSubscription.mockClear()
    expect(permissionChangeCb).not.toBeNull()

    let subscribePromise!: ReturnType<typeof pushDevice.subscribe>
    act(() => {
      subscribePromise = result.current.subscribe()
    })
    expect(result.current.isLoading).toBe(true)

    // Browser fires Permissions 'change' -> 'granted' while registerPushSubscription is in flight.
    mockGetPermissionStatus.mockReturnValue('granted')
    act(() => {
      permissionChangeCb?.('granted')
    })

    expect(mockRefreshSubscription).not.toHaveBeenCalled()
    expect(result.current.isLoading).toBe(true)

    resolveRegister('dev-1')
    const outcome = await act(async () => subscribePromise)
    expect(outcome).toEqual({ status: 'success' })
    expect(result.current.isSubscribed).toBe(true)
    expect(result.current.isLoading).toBe(false)

    // Outside subscribe(), an external permission grant still refreshes state.
    act(() => {
      permissionChangeCb?.('granted')
    })
    expect(mockRefreshSubscription).toHaveBeenCalledTimes(1)
    unmount()
  })

  it('returns discriminated error message directly from subscribe()', async () => {
    mockRegisterPush.mockRejectedValueOnce(
      new PushError('SUBSCRIPTION_FAILED', 'Push service unreachable', true)
    )

    const result = await pushDevice.subscribe()
    expect(result).toEqual({ status: 'error', error: 'Push service unreachable' })
  })
})
