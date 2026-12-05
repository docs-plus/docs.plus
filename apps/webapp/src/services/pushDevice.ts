import * as toast from '@components/toast'
import { useAuthStore } from '@stores'
import { getDevicePlatform } from '@utils/platform'
import {
  clearPushRefreshInFlight,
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
import { useCallback, useEffect, useSyncExternalStore } from 'react'

export type { PushErrorCode }
export type SubscribeResult =
  | { status: 'success' }
  | { status: 'denied' }
  | { status: 'dismissed' }
  | { status: 'error'; error: string }

export interface PushDeviceSnapshot {
  isSupported: boolean
  permission: NotificationPermission | 'unsupported'
  isSubscribed: boolean
  isLoading: boolean
  /** True until the first subscription check ends; a later subscribe does not set it again. */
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
    const { supabaseClient } = await import('@utils/supabase')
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
  private promptListeners = new Set<() => void>()
  private backgroundRefs = 0
  private currentUserId: string | null = null
  private hasProbedUser: string | null = null
  private syncSeq = 0
  private subscribing = false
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
    if (!this.currentUserId || !this.state.isSupported || typeof window === 'undefined') return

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
          if (this.currentUserId && !this.subscribing) {
            void this.refreshStateForUser(this.currentUserId, true)
          }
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

  private async refreshStateForUser(userId: string, probeSubscription: boolean): Promise<void> {
    const seq = ++this.syncSeq
    this.clearInitTimer()
    this.initTimerId = setTimeout(() => {
      this.initTimerId = null
      if (seq === this.syncSeq) this.setState({ isLoading: false, isChecking: false })
    }, PUSH_INIT_TIMEOUT_MS)

    try {
      const subscribed = await refreshSubscriptionIfNeeded(userId, { probeSubscription })
      if (seq !== this.syncSeq) return
      if (probeSubscription) this.hasProbedUser = userId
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

  private hasActiveConsumers(): boolean {
    return this.listeners.size > 0 || this.backgroundRefs > 0
  }

  private maybeTeardownWhenIdle(): void {
    if (!this.hasActiveConsumers()) {
      this.clearInitTimer()
      this.teardownListeners()
    }
  }

  subscribeStore = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    // Never attach Permissions/SW listeners for signed-out sessions.
    if (this.currentUserId) this.attachListeners()
    return () => {
      this.listeners.delete(listener)
      this.maybeTeardownWhenIdle()
    }
  }

  attachBackground(userId: string): () => void {
    this.backgroundRefs++
    this.syncForUser(userId, { probeSubscription: false })
    let active = true
    return () => {
      if (!active) return
      active = false
      this.backgroundRefs = Math.max(0, this.backgroundRefs - 1)
      this.maybeTeardownWhenIdle()
    }
  }

  getSnapshot = (): PushDeviceSnapshot => this.state
  getServerSnapshot = (): PushDeviceSnapshot => SERVER_SNAPSHOT

  syncForUser(userId: string | undefined, options?: { probeSubscription?: boolean }): void {
    const normalized = userId || null
    const probeSubscription = options?.probeSubscription ?? false

    if (!normalized) {
      this.currentUserId = null
      this.hasProbedUser = null
      this.syncSeq++
      this.clearInitTimer()
      this.teardownListeners()
      this.setState({ permission: getPermissionStatus(), ...IDLE_SIGNED_OUT })
      return
    }

    if (!this.state.isSupported) {
      this.currentUserId = normalized
      this.setState({ isLoading: false, isChecking: false, isSubscribed: false })
      return
    }

    const alreadyChecked =
      this.currentUserId === normalized &&
      !this.state.isChecking &&
      (!probeSubscription || this.hasProbedUser === normalized)
    this.currentUserId = normalized
    if (this.hasActiveConsumers()) this.attachListeners()
    if (alreadyChecked) return

    this.setState({ permission: getPermissionStatus(), isLoading: true, isChecking: true })
    void this.refreshStateForUser(normalized, probeSubscription)
  }

  prompt(): void {
    for (const listener of Array.from(this.promptListeners)) listener()
  }

  onPrompt(listener: () => void): () => void {
    this.promptListeners.add(listener)
    return () => {
      this.promptListeners.delete(listener)
    }
  }

  async probeSubscribed(userId?: string | null): Promise<boolean> {
    const targetUserId = userId ?? this.currentUserId ?? useAuthStore.getState().profile?.id ?? null
    if (!targetUserId || !this.state.isSupported) return false
    const subscribed = await refreshSubscriptionIfNeeded(targetUserId, { probeSubscription: true })
    if (this.currentUserId === targetUserId) {
      this.hasProbedUser = targetUserId
      const permission = getPermissionStatus()
      this.setState({
        permission,
        isSubscribed: subscribed && permission === 'granted',
        isLoading: false,
        isChecking: false
      })
    }
    return subscribed
  }

  async subscribe(): Promise<SubscribeResult> {
    if (!this.state.isSupported) {
      const error = 'Push notifications not supported'
      this.setError(error, 'NOT_SUPPORTED', false)
      return { status: 'error', error }
    }
    const userId = this.currentUserId ?? useAuthStore.getState().profile?.id ?? null
    if (userId) this.currentUserId = userId
    this.subscribing = true
    this.setState({ isLoading: true, ...NO_ERROR })
    try {
      await registerPushSubscription(userId)
      if (userId) this.hasProbedUser = userId
      this.setState({ isSubscribed: true, permission: 'granted', ...NO_ERROR })
      void reportPushOutcome('enabled')
      return { status: 'success' }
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
          return { status: 'denied' }
        }
        if (err.code === 'PERMISSION_DISMISSED') {
          void reportPushOutcome('dismissed')
          return { status: 'dismissed' }
        }
        return { status: 'error', error: err.message }
      }
      const error = err instanceof Error ? err.message : 'Unknown error'
      this.setError(error, 'UNKNOWN', true)
      return { status: 'error', error }
    } finally {
      this.subscribing = false
      this.setState({ isLoading: false, isChecking: false })
    }
  }

  async unsubscribe(): Promise<boolean> {
    if (!this.state.isSupported) return false
    const userId = this.currentUserId ?? useAuthStore.getState().profile?.id ?? null
    this.setState({ isLoading: true, ...NO_ERROR })
    try {
      if (await unregisterPushSubscription(userId)) {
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
    this.hasProbedUser = null
    this.syncSeq++
    this.clearInitTimer()
    this.teardownListeners()
    clearPushRefreshInFlight()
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

const pushDeviceStore = new PushDeviceStore()

export interface UsePushDeviceOptions {
  enabled?: boolean
  /** Always verify the live browser `PushSubscription` (used by `Settings → Notifications`). */
  probeSubscription?: boolean
}

export function usePushDevice(options?: UsePushDeviceOptions): PushDeviceSnapshot & {
  subscribe: () => Promise<SubscribeResult>
  unsubscribe: () => Promise<boolean>
} {
  const enabled = options?.enabled ?? true
  const probeSubscription = options?.probeSubscription ?? false
  const userId = useAuthStore((s) => s.profile?.id)
  const snapshot = useSyncExternalStore(
    pushDeviceStore.subscribeStore,
    pushDeviceStore.getSnapshot,
    pushDeviceStore.getServerSnapshot
  )

  useEffect(() => {
    if (!enabled) return
    pushDeviceStore.syncForUser(userId, { probeSubscription })
  }, [enabled, userId, probeSubscription])

  const subscribe = useCallback(() => pushDeviceStore.subscribe(), [])

  const unsubscribe = useCallback(async () => {
    const ok = await pushDeviceStore.unsubscribe()
    if (!ok) {
      toast.Error(
        pushDeviceStore.getSnapshot().error ||
          'Couldn’t turn off push notifications. Please try again.'
      )
    }
    return ok
  }, [])

  return {
    ...snapshot,
    subscribe,
    unsubscribe
  }
}

export const pushDevice = {
  /** Attaches signed-in background push refresh (sync-gated) + SW subscription-change listener without React re-renders. */
  attachBackground(userId: string): () => void {
    return pushDeviceStore.attachBackground(userId)
  },
  /** Direct pub/sub trigger replacing the legacy `SHOW_PROMPT_EVENT` CustomEvent. */
  prompt(): void {
    pushDeviceStore.prompt()
  },
  onPrompt(listener: () => void): () => void {
    return pushDeviceStore.onPrompt(listener)
  },
  probeSubscribed(userId?: string | null): Promise<boolean> {
    return pushDeviceStore.probeSubscribed(userId)
  },
  subscribe(): Promise<SubscribeResult> {
    return pushDeviceStore.subscribe()
  },
  /** Clears keyed `refreshInFlight`, tears down listeners, clears timestamp, unsubscribes browser push. */
  onSignOut(previousUserId?: string | null): Promise<void> {
    return pushDeviceStore.onSignOut(previousUserId)
  }
}
