import { getDevicePlatform } from '@utils/platform'
import {
  clearSubscriptionTimestamp,
  getPermissionStatus,
  isPushSupported,
  onPermissionChange,
  PUSH_INIT_TIMEOUT_MS,
  PushError,
  type PushErrorCode,
  readSubscriptionTimestamp,
  refreshSubscriptionIfNeeded,
  registerPushSubscription,
  unregisterPushSubscription
} from '@utils/push-notifications'
import { supabaseClient } from '@utils/supabase'

export type { PushErrorCode }
export type SubscribeResult = 'success' | 'denied' | 'dismissed' | 'error'

export interface PushDeviceSnapshot {
  isSupported: boolean
  permission: NotificationPermission | 'unsupported'
  isSubscribed: boolean
  isLoading: boolean
  isChecking: boolean
  error: string | null
  errorCode: PushErrorCode | null
  isRecoverable: boolean
}

const NO_ERROR = { error: null, errorCode: null, isRecoverable: false } as const
const IDLE_SIGNED_OUT = {
  isSubscribed: false,
  isLoading: false,
  isChecking: false,
  ...NO_ERROR
} as const

const SERVER_SNAPSHOT: PushDeviceSnapshot = {
  isSupported: false,
  permission: 'unsupported',
  ...IDLE_SIGNED_OUT
}

function createInitialClientSnapshot(): PushDeviceSnapshot {
  const supported = isPushSupported()
  return {
    isSupported: supported,
    permission: getPermissionStatus(),
    isSubscribed: false,
    isLoading: supported,
    isChecking: supported,
    ...NO_ERROR
  }
}

async function reportPushOutcome(outcome: 'enabled' | 'denied' | 'dismissed'): Promise<void> {
  const apiBase = process.env.NEXT_PUBLIC_RESTAPI_URL?.replace(/\/+$/, '')
  if (!apiBase) return
  try {
    const { data } = await supabaseClient.auth.getSession()
    if (!data.session?.access_token) return
    const p = getDevicePlatform()
    const platform = p === 'ios' ? 'ios-pwa' : p === 'android' ? 'android' : 'desktop'
    await fetch(`${apiBase}/metrics/push-outcome`, {
      method: 'POST',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${data.session.access_token}`
      },
      body: JSON.stringify({ outcome, platform })
    })
  } catch {
    // Best-effort aggregate counter; never interfere with push UX.
  }
}

class PushDeviceStore {
  private state: PushDeviceSnapshot =
    typeof window === 'undefined' ? SERVER_SNAPSHOT : createInitialClientSnapshot()
  private listeners = new Set<() => void>()
  private currentUserId: string | null = null
  private syncSeq = 0
  private initTimerId: ReturnType<typeof setTimeout> | null = null
  private stopPermissionListener: (() => void) | null = null
  private swMessageListener: ((event: MessageEvent) => void) | null = null

  private setState(patch: Partial<PushDeviceSnapshot>): void {
    const next: PushDeviceSnapshot = { ...this.state, ...patch }
    const keys = Object.keys(patch) as (keyof PushDeviceSnapshot)[]
    if (!keys.some((k) => next[k] !== this.state[k])) return
    this.state = next
    for (const listener of Array.from(this.listeners)) listener()
  }

  private setError(error: string, errorCode: PushErrorCode, isRecoverable: boolean): void {
    this.setState({ error, errorCode, isRecoverable })
  }

  private attachListeners(): void {
    if (!this.state.isSupported || typeof window === 'undefined') return

    if (!this.stopPermissionListener) {
      this.stopPermissionListener = onPermissionChange((permission) => {
        if (permission === 'denied') {
          this.setState({
            permission,
            isSubscribed: false,
            error: 'Notifications permission was revoked',
            errorCode: 'PERMISSION_DENIED',
            isRecoverable: false
          })
          return
        }
        if (permission === 'granted') {
          this.setState({ permission, ...NO_ERROR })
          if (this.currentUserId) void this.refreshStateForUser(this.currentUserId)
          return
        }
        this.setState({ permission, isSubscribed: false, ...NO_ERROR })
      })
    }

    if (!this.swMessageListener && 'serviceWorker' in navigator) {
      this.swMessageListener = (event: MessageEvent) => {
        if (event.data?.type !== 'PUSH_SUBSCRIPTION_CHANGED') return
        const userId = this.currentUserId
        // Never resurrect push for a user who never opted in or explicitly opted out.
        if (!userId || readSubscriptionTimestamp(userId) === null) return
        void registerPushSubscription(userId)
          .then(() => {
            if (this.currentUserId === userId) {
              this.setState({ isSubscribed: true, permission: getPermissionStatus() })
            }
          })
          .catch(() => {})
      }
      navigator.serviceWorker.addEventListener('message', this.swMessageListener)
    }
  }

  private teardownListeners(): void {
    this.stopPermissionListener?.()
    this.stopPermissionListener = null
    if (
      this.swMessageListener &&
      typeof navigator !== 'undefined' &&
      'serviceWorker' in navigator
    ) {
      navigator.serviceWorker.removeEventListener('message', this.swMessageListener)
    }
    this.swMessageListener = null
  }

  private clearInitTimer(): void {
    if (this.initTimerId !== null) {
      clearTimeout(this.initTimerId)
      this.initTimerId = null
    }
  }

  private async refreshStateForUser(userId: string): Promise<void> {
    const seq = ++this.syncSeq
    this.clearInitTimer()
    this.initTimerId = setTimeout(() => {
      this.initTimerId = null
      if (seq === this.syncSeq) this.setState({ isLoading: false, isChecking: false })
    }, PUSH_INIT_TIMEOUT_MS)

    try {
      const subscribed = await refreshSubscriptionIfNeeded(userId)
      if (seq !== this.syncSeq) return
      const permission = getPermissionStatus()
      this.setState({ permission, isSubscribed: subscribed && permission === 'granted' })
    } catch {
      // Ignore transient errors during background init.
    } finally {
      if (seq === this.syncSeq) {
        this.clearInitTimer()
        this.setState({ isLoading: false, isChecking: false })
      }
    }
  }

  subscribeStore = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    this.attachListeners()
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) {
        this.clearInitTimer()
        this.teardownListeners()
      }
    }
  }

  getSnapshot = (): PushDeviceSnapshot => this.state
  getServerSnapshot = (): PushDeviceSnapshot => SERVER_SNAPSHOT

  syncForUser(userId: string | undefined): void {
    const normalized = userId || null
    if (!this.state.isSupported) {
      this.currentUserId = normalized
      this.setState({ isLoading: false, isChecking: false, isSubscribed: false })
      return
    }
    if (this.listeners.size > 0) this.attachListeners()
    if (!normalized) {
      this.currentUserId = null
      this.syncSeq++
      this.clearInitTimer()
      this.setState({ permission: getPermissionStatus(), ...IDLE_SIGNED_OUT })
      return
    }
    if (this.currentUserId === normalized && !this.state.isChecking) return
    this.currentUserId = normalized
    this.setState({ permission: getPermissionStatus(), isLoading: true, isChecking: true })
    void this.refreshStateForUser(normalized)
  }

  async subscribe(): Promise<SubscribeResult> {
    if (!this.state.isSupported) {
      this.setError('Push notifications not supported', 'NOT_SUPPORTED', false)
      return 'error'
    }
    this.setState({ isLoading: true, ...NO_ERROR })
    try {
      await registerPushSubscription(this.currentUserId)
      this.setState({ isSubscribed: true, permission: 'granted', ...NO_ERROR })
      void reportPushOutcome('enabled')
      return 'success'
    } catch (err) {
      if (err instanceof PushError) {
        this.setState({
          error: err.message,
          errorCode: err.code,
          isRecoverable: err.recoverable,
          permission: getPermissionStatus()
        })
        if (err.code === 'PERMISSION_DENIED') {
          void reportPushOutcome('denied')
          return 'denied'
        }
        if (err.code === 'PERMISSION_DISMISSED') {
          void reportPushOutcome('dismissed')
          return 'dismissed'
        }
        return 'error'
      }
      this.setError(err instanceof Error ? err.message : 'Unknown error', 'UNKNOWN', true)
      return 'error'
    } finally {
      this.setState({ isLoading: false, isChecking: false })
    }
  }

  async unsubscribe(): Promise<boolean> {
    if (!this.state.isSupported) return false
    this.setState({ isLoading: true, ...NO_ERROR })
    try {
      if (await unregisterPushSubscription(this.currentUserId)) {
        this.setState({ isSubscribed: false })
        return true
      }
      this.setError('Couldn’t turn off push notifications. Please try again.', 'UNKNOWN', true)
      return false
    } catch (err) {
      this.setError(
        err instanceof Error ? err.message : 'Couldn’t turn off push notifications.',
        'UNKNOWN',
        true
      )
      return false
    } finally {
      this.setState({ isLoading: false })
    }
  }

  async onSignOut(previousUserId?: string | null): Promise<void> {
    const targetUserId = previousUserId ?? this.currentUserId
    this.currentUserId = null
    this.syncSeq++
    this.clearInitTimer()
    this.teardownListeners()
    clearSubscriptionTimestamp(targetUserId)

    if (
      this.state.isSupported &&
      typeof navigator !== 'undefined' &&
      'serviceWorker' in navigator
    ) {
      try {
        const reg = await navigator.serviceWorker.getRegistration()
        await (await reg?.pushManager.getSubscription())?.unsubscribe()
      } catch {
        // Best effort — session may already be invalidated.
      }
    }

    this.setState({ permission: getPermissionStatus(), ...IDLE_SIGNED_OUT })
  }
}

export const pushDevice = new PushDeviceStore()
