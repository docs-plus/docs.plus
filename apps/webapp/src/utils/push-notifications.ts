import { supabaseClient } from '@utils/supabase'

import { getDevicePlatform } from './platform'

const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
const SUBSCRIPTION_TIMESTAMP_KEY = 'docsplus_push_subscription_timestamp'
const DEVICE_ID_STORAGE_KEY = 'docsplus_device_id'
// The server may have switched this device off.
const RESAVE_INTERVAL_MS = 24 * 60 * 60 * 1000
export const PUSH_INIT_TIMEOUT_MS = 3_000

let memoryDeviceId: string | null = null

export type PushErrorCode =
  | 'NOT_SUPPORTED'
  | 'NOT_CONFIGURED'
  | 'PERMISSION_DENIED'
  | 'PERMISSION_DISMISSED'
  | 'SERVICE_WORKER_FAILED'
  | 'SUBSCRIPTION_FAILED'
  | 'REGISTRATION_FAILED'
  | 'IOS_SIMULATOR'
  | 'BRAVE_PUSH_DISABLED'
  | 'FIREFOX_PRIVATE_MODE'
  | 'UNKNOWN'

export class PushError extends Error {
  code: PushErrorCode
  recoverable: boolean

  constructor(code: PushErrorCode, message: string, recoverable = false) {
    super(message)
    this.name = 'PushError'
    this.code = code
    this.recoverable = recoverable
  }
}

export function isPushSupported(): boolean {
  if (typeof window === 'undefined') return false
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

export function getPermissionStatus(): NotificationPermission | 'unsupported' {
  return isPushSupported() ? Notification.permission : 'unsupported'
}

function getDeviceId(): string {
  try {
    let deviceId = localStorage.getItem(DEVICE_ID_STORAGE_KEY)
    if (!deviceId) {
      deviceId = crypto.randomUUID()
      localStorage.setItem(DEVICE_ID_STORAGE_KEY, deviceId)
    }
    return deviceId
  } catch {
    memoryDeviceId ??=
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `device-${Date.now()}`
    return memoryDeviceId
  }
}

function getDeviceName(): string {
  const ua = navigator.userAgent
  const browser =
    ua.includes('Chrome') && !ua.includes('Edg')
      ? 'Chrome'
      : ua.includes('Firefox')
        ? 'Firefox'
        : ua.includes('Safari') && !ua.includes('Chrome')
          ? 'Safari'
          : ua.includes('Edg')
            ? 'Edge'
            : 'Browser'
  const platform = ua.includes('Mac')
    ? 'Mac'
    : ua.includes('Windows')
      ? 'Windows'
      : ua.includes('Linux')
        ? 'Linux'
        : ua.includes('iPhone')
          ? 'iPhone'
          : ua.includes('iPad')
            ? 'iPad'
            : ua.includes('Android')
              ? 'Android'
              : 'Unknown'
  return `${browser} on ${platform}`
}

/** `applicationServerKey` requires raw bytes rather than base64url text. */
function urlBase64ToUint8Array(base64String: string): ArrayBuffer {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = window.atob(base64)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out.buffer
}

// A null key means the browser omitted it; treat as current to avoid churn.
function hasCurrentKey(subscription: PushSubscription, key: string): boolean {
  const current = subscription.options.applicationServerKey
  if (!current) return true
  const a = new Uint8Array(current)
  const b = new Uint8Array(urlBase64ToUint8Array(key))
  return a.length === b.length && a.every((byte, i) => byte === b[i])
}

function arrayBufferToBase64(buffer: ArrayBuffer | null): string {
  if (!buffer) return ''
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i])
  return window.btoa(binary)
}

/** iOS Simulator has no APNs; heuristic: iPhone/iPad UA reporting zero touch points. */
function isIOSSimulator(): boolean {
  if (typeof navigator === 'undefined') return false
  return (
    /iPhone|iPad/.test(navigator.userAgent) &&
    typeof navigator.maxTouchPoints !== 'undefined' &&
    navigator.maxTouchPoints === 0
  )
}

function isBraveBrowser(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean((navigator as Navigator & { brave?: unknown }).brave)
  )
}

function isFirefoxBrowser(): boolean {
  return typeof navigator !== 'undefined' && /Firefox/i.test(navigator.userAgent)
}

/** Classifies known browser-specific push subscription failures without wasted retries. */
function classifySubscribeError(err: unknown): PushError | null {
  const error = err instanceof Error ? err : null
  const name = error?.name ?? ''
  const msg = error?.message ?? String(err ?? '')

  if (isFirefoxBrowser() && (name === 'SecurityError' || /insecure|private/i.test(msg))) {
    return new PushError(
      'FIREFOX_PRIVATE_MODE',
      'Push notifications are unavailable in Firefox Private Browsing.',
      false
    )
  }

  if (name === 'AbortError' && isBraveBrowser()) {
    return new PushError(
      'BRAVE_PUSH_DISABLED',
      'Push messaging is disabled in Brave. Enable "Use Google services for push messaging" in brave://settings/privacy.',
      false
    )
  }

  if (name === 'NotAllowedError' || getPermissionStatus() === 'denied') {
    return new PushError('PERMISSION_DENIED', 'Notification permission denied by user', false)
  }

  return null
}

function waitForServiceWorkerActive(
  reg: ServiceWorkerRegistration,
  timeoutMs = 5_000
): Promise<ServiceWorker | null> {
  if (reg.active) return Promise.resolve(reg.active)
  const worker = reg.installing ?? reg.waiting
  if (!worker) return Promise.resolve(null)

  return new Promise((resolve) => {
    let settled = false
    let timerId: ReturnType<typeof setTimeout> | null = null

    const finish = (active: ServiceWorker | null) => {
      if (settled) return
      settled = true
      if (timerId !== null) {
        clearTimeout(timerId)
        timerId = null
      }
      worker.removeEventListener('statechange', onStateChange)
      resolve(active)
    }

    const onStateChange = () => {
      if (reg.active) finish(reg.active)
      else if (worker.state === 'redundant') finish(null)
    }

    worker.addEventListener('statechange', onStateChange)
    timerId = setTimeout(() => finish(reg.active ?? null), timeoutMs)
    onStateChange()
  })
}

async function awaitServiceWorkerReady(
  timeoutMs = PUSH_INIT_TIMEOUT_MS
): Promise<ServiceWorkerRegistration> {
  let timerId: ReturnType<typeof setTimeout> | null = null
  const timeoutPromise = new Promise<never>((_, reject) => {
    timerId = setTimeout(() => reject(new Error('Service worker ready timeout')), timeoutMs)
  })
  try {
    return await Promise.race([navigator.serviceWorker.ready, timeoutPromise])
  } finally {
    if (timerId !== null) clearTimeout(timerId)
  }
}

function timestampStorageKey(userId?: string | null): string {
  return userId ? `${SUBSCRIPTION_TIMESTAMP_KEY}:${userId}` : SUBSCRIPTION_TIMESTAMP_KEY
}

/** The stamp doubles as the opt-in record per user: present means this user opted in here. */
export function readSubscriptionTimestamp(userId?: string | null): number | null {
  try {
    const key = timestampStorageKey(userId)
    const raw = localStorage.getItem(key)
    if (raw) {
      const parsed = parseInt(raw, 10)
      return Number.isFinite(parsed) ? parsed : null
    }
    if (userId) {
      const legacy = localStorage.getItem(SUBSCRIPTION_TIMESTAMP_KEY)
      if (legacy) {
        const parsed = parseInt(legacy, 10)
        if (Number.isFinite(parsed)) {
          localStorage.setItem(key, legacy)
          localStorage.removeItem(SUBSCRIPTION_TIMESTAMP_KEY)
          return parsed
        }
      }
    }
    return null
  } catch {
    return null
  }
}

function markSubscriptionFresh(userId?: string | null): void {
  try {
    localStorage.setItem(timestampStorageKey(userId), String(Date.now()))
  } catch {
    // Storage blocked: the next load saves again, which is harmless.
  }
}

export function clearSubscriptionTimestamp(userId?: string | null): void {
  try {
    if (userId) localStorage.removeItem(timestampStorageKey(userId))
    localStorage.removeItem(SUBSCRIPTION_TIMESTAMP_KEY)
  } catch {
    // Storage blocked: nothing was stored to clear.
  }
}

async function saveSubscriptionToDatabase(
  subscription: PushSubscription,
  userId?: string | null
): Promise<void> {
  const { error } = await supabaseClient.rpc('register_push_subscription', {
    p_device_id: getDeviceId(),
    p_device_name: getDeviceName(),
    p_platform: getDevicePlatform(),
    p_push_credentials: {
      endpoint: subscription.endpoint,
      keys: {
        p256dh: arrayBufferToBase64(subscription.getKey('p256dh')),
        auth: arrayBufferToBase64(subscription.getKey('auth'))
      }
    }
  })
  if (error) throw new Error(`Database error: ${error.message}`)
  markSubscriptionFresh(userId)
}

async function resolveActiveRegistration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration()
  if (existing) {
    if (existing.active || (await waitForServiceWorkerActive(existing, 2_000))) return existing
  }
  try {
    const newReg = await navigator.serviceWorker.register('/sw.js', { scope: '/' })
    if (newReg.active || (await waitForServiceWorkerActive(newReg, 5_000))) return newReg
  } catch (err) {
    const classified = classifySubscribeError(err)
    if (classified) throw classified
  }
  return awaitServiceWorkerReady(PUSH_INIT_TIMEOUT_MS)
}

export async function registerPushSubscription(userId?: string | null): Promise<string> {
  if (!isPushSupported()) {
    throw new PushError('NOT_SUPPORTED', 'Push notifications not supported in this browser', false)
  }
  if (isIOSSimulator()) {
    throw new PushError(
      'IOS_SIMULATOR',
      'Push notifications require a real iOS device, not simulator',
      false
    )
  }
  if (!VAPID_PUBLIC_KEY) {
    throw new PushError('NOT_CONFIGURED', 'Push notifications not configured on server', false)
  }
  if (Notification.permission === 'denied') {
    throw new PushError('PERMISSION_DENIED', 'Notification permission denied by user', false)
  }

  if (Notification.permission === 'default') {
    const result = await Notification.requestPermission()
    if (result === 'denied') {
      throw new PushError('PERMISSION_DENIED', 'Notification permission denied by user', false)
    }
    if (result !== 'granted') {
      throw new PushError('PERMISSION_DISMISSED', 'User dismissed permission prompt', true)
    }
    // iOS Safari updates Notification.permission asynchronously after prompt resolution.
    await new Promise((r) => setTimeout(r, 500))
    if (getPermissionStatus() !== 'granted') {
      await new Promise((r) => setTimeout(r, 1000))
      if (getPermissionStatus() !== 'granted') {
        throw new PushError('PERMISSION_DISMISSED', 'Permission not granted after prompt', true)
      }
    }
  }

  let registration: ServiceWorkerRegistration
  try {
    registration = await resolveActiveRegistration()
  } catch (err) {
    if (err instanceof PushError) throw err
    const classified = classifySubscribeError(err)
    if (classified) throw classified
    throw new PushError('SERVICE_WORKER_FAILED', 'Failed to get service worker registration', true)
  }
  if (!registration.active) {
    throw new PushError('SERVICE_WORKER_FAILED', 'Service worker not active', true)
  }

  let subscription: PushSubscription | null = null
  let lastError: unknown = null
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const existing = await registration.pushManager.getSubscription()
      if (existing && hasCurrentKey(existing, VAPID_PUBLIC_KEY)) {
        subscription = existing
        break
      }
      // A subscription made with another VAPID key gets 403 on every send.
      await existing?.unsubscribe()
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
      })
      break
    } catch (err) {
      const classified = classifySubscribeError(err)
      if (classified) throw classified
      lastError = err
      if (attempt < 3) await new Promise((r) => setTimeout(r, 1000))
    }
  }

  if (!subscription) {
    const errorMsg = lastError instanceof Error ? lastError.message : 'Unknown error'
    throw new PushError('SUBSCRIPTION_FAILED', errorMsg, true)
  }

  try {
    await saveSubscriptionToDatabase(subscription, userId)
  } catch (err) {
    throw new PushError(
      'REGISTRATION_FAILED',
      err instanceof Error ? err.message : 'Failed to save subscription',
      true
    )
  }

  return getDeviceId()
}

let refreshInFlight: Promise<boolean> | null = null

/**
 * Unregisters push in DB first (while the session is still valid on sign-out),
 * then unsubscribes locally and clears the per-user opt-in timestamp.
 */
export async function unregisterPushSubscription(userId?: string | null): Promise<boolean> {
  await refreshInFlight
  try {
    const { data, error } = await supabaseClient.rpc('unregister_push_subscription', {
      p_device_id: getDeviceId()
    })

    const registration = await navigator.serviceWorker.getRegistration()
    const subscription = await registration?.pushManager.getSubscription()
    await subscription?.unsubscribe()

    if (error) {
      console.error('Failed to unregister push subscription:', error)
      return false
    }
    return Boolean(data)
  } catch (err) {
    console.error('Failed to unsubscribe from push:', err)
    return false
  } finally {
    clearSubscriptionTimestamp(userId)
  }
}

/** Closes any open OS notifications belonging to `channelId` when the reader opens or reads it. */
export async function closeChannelOSNotifications(channelId: string): Promise<void> {
  if (!channelId || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  try {
    const registration = await navigator.serviceWorker.getRegistration()
    if (!registration || typeof registration.getNotifications !== 'function') return
    const notifications = await registration.getNotifications()
    for (const notification of notifications) {
      const data = notification.data as { channel_id?: string; url?: string } | undefined
      if (
        data?.channel_id === channelId ||
        (typeof data?.url === 'string' && data.url.includes(`chatroom=${channelId}`))
      ) {
        notification.close()
      }
    }
  } catch {
    // Best effort; never break chat navigation or read cursor.
  }
}

/**
 * Load-path refresh: re-saves a live subscription daily, restores a lost one, and replaces
 * an outdated VAPID key. Returns whether an active browser subscription exists afterwards.
 */
export function refreshSubscriptionIfNeeded(userId?: string | null): Promise<boolean> {
  refreshInFlight ??= runRefresh(userId).finally(() => {
    refreshInFlight = null
  })
  return refreshInFlight
}

async function runRefresh(userId?: string | null): Promise<boolean> {
  if (!userId || !isPushSupported() || Notification.permission !== 'granted') return false

  let existing: PushSubscription | null = null
  try {
    const registration = await awaitServiceWorkerReady(PUSH_INIT_TIMEOUT_MS)
    existing = await registration.pushManager.getSubscription()
    const savedAt = readSubscriptionTimestamp(userId)

    // No stamp for this user: never opted in here, or turned push off.
    if (savedAt === null || !VAPID_PUBLIC_KEY) return existing !== null
    if (
      existing &&
      hasCurrentKey(existing, VAPID_PUBLIC_KEY) &&
      Date.now() - savedAt < RESAVE_INTERVAL_MS
    ) {
      return true
    }

    await registerPushSubscription(userId)
    return true
  } catch {
    return existing !== null
  }
}

/**
 * Subscribes to Permissions API notification changes (Chrome/Firefox).
 * Disposed guard prevents leaks if unmounted before `permissions.query` settles.
 */
export function onPermissionChange(
  callback: (permission: NotificationPermission) => void
): () => void {
  if (typeof navigator === 'undefined' || !navigator.permissions) return () => {}

  let disposed = false
  let status: PermissionStatus | null = null
  const handleChange = () => {
    if (!disposed) callback(Notification.permission)
  }

  navigator.permissions
    .query({ name: 'notifications' as PermissionName })
    .then((permStatus) => {
      if (disposed) return
      status = permStatus
      status.addEventListener('change', handleChange)
    })
    .catch(() => {})

  return () => {
    disposed = true
    status?.removeEventListener('change', handleChange)
    status = null
  }
}
