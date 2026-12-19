import { reenableEmailNotifications, updateNotificationPreferences } from '@api'
import * as toast from '@components/toast'
import {
  notificationPreferencesKey,
  useNotificationPreferences
} from '@hooks/useNotificationPreferences'
import { broadcastProfileSync } from '@hooks/useProfileSync'
import { useAuthStore } from '@stores'
import { type QueryClient, useQueryClient } from '@tanstack/react-query'
import type { NotificationPreferences } from '@types'
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'

import { registerPendingPreferenceFlush } from '../utils/pendingPreferenceWrites'
import { getBrowserTimezone } from '../utils/timezoneOptions'

const DEBOUNCE_MS = 500
const EMPTY_EDITS: Partial<NotificationPreferences> = {}

// Mirrors the SQL fallbacks. `timezone` stays out: a missing one must read as missing.
const DEFAULT_NOTIFICATION_PREFERENCES = {
  push_mentions: true,
  push_replies: true,
  push_reactions: false,
  quiet_hours_enabled: false,
  quiet_hours_start: '22:00',
  quiet_hours_end: '08:00',
  email_enabled: false,
  email_mentions: true,
  email_replies: true,
  email_reactions: false,
  email_content_changes: true,
  email_frequency: 'daily',
  show_ai_labels: true,
  mask_ai_app_name: false
} satisfies NotificationPreferences

type ActiveQueue = {
  userId: string
  pendingPatch: Partial<NotificationPreferences>
  inFlightPatches: Map<symbol, Partial<NotificationPreferences>>
  debounceTimer: ReturnType<typeof setTimeout> | null
  activeWrite: Promise<void> | null
  queryClient: QueryClient
  reenabling: boolean
  localEdits: Partial<NotificationPreferences>
}

let activeQueue: ActiveQueue | null = null
const listeners = new Set<() => void>()

const emitChange = () => {
  for (const listener of Array.from(listeners)) listener()
}

const subscribeQueue = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function publishLocalEdits(entry: ActiveQueue): void {
  const merged: Partial<NotificationPreferences> = {}
  for (const patch of entry.inFlightPatches.values()) Object.assign(merged, patch)
  Object.assign(merged, entry.pendingPatch)
  entry.localEdits = Object.keys(merged).length > 0 ? merged : EMPTY_EDITS
  emitChange()
}

function clearTimer(entry: ActiveQueue): void {
  if (entry.debounceTimer !== null) {
    clearTimeout(entry.debounceTimer)
    entry.debounceTimer = null
  }
}

function getActiveQueue(userId: string, queryClient: QueryClient): ActiveQueue {
  if (activeQueue?.userId === userId) {
    activeQueue.queryClient = queryClient
    return activeQueue
  }
  if (activeQueue) clearTimer(activeQueue)
  activeQueue = {
    userId,
    pendingPatch: {},
    inFlightPatches: new Map(),
    debounceTimer: null,
    activeWrite: null,
    queryClient,
    reenabling: false,
    localEdits: EMPTY_EDITS
  }
  return activeQueue
}

function enqueueWrite(entry: ActiveQueue, task: () => Promise<void>): Promise<void> {
  const next = entry.activeWrite ? entry.activeWrite.then(task, task) : task()
  const tracked = next.finally(() => {
    if (entry.activeWrite !== tracked) return
    entry.activeWrite = null
    if (
      activeQueue === entry &&
      entry.debounceTimer === null &&
      entry.inFlightPatches.size === 0 &&
      Object.keys(entry.pendingPatch).length === 0
    ) {
      activeQueue = null
    }
  })
  entry.activeWrite = tracked
  return tracked
}

async function applyMergedToCache(
  entry: ActiveQueue,
  data: unknown
): Promise<NotificationPreferences> {
  const merged = (data ?? {}) as NotificationPreferences
  if (useAuthStore.getState().profile?.id === entry.userId) {
    const key = notificationPreferencesKey(entry.userId)
    await entry.queryClient.cancelQueries({ queryKey: key })
    entry.queryClient.setQueryData(key, merged)
  }
  broadcastProfileSync(entry.userId)
  return merged
}

function flushActiveQueue(entry: ActiveQueue): Promise<void> {
  clearTimer(entry)
  const patch = entry.pendingPatch
  if (Object.keys(patch).length === 0) return entry.activeWrite ?? Promise.resolve()

  entry.pendingPatch = {}
  const token = Symbol('pref-write')
  entry.inFlightPatches.set(token, patch)

  return enqueueWrite(entry, async () => {
    try {
      const { data, error } = await updateNotificationPreferences(patch)
      if (error) throw error
      await applyMergedToCache(entry, data)
    } catch {
      toast.Error('Couldn’t save your notification settings.')
    } finally {
      entry.inFlightPatches.delete(token)
      publishLocalEdits(entry)
    }
  })
}

function schedulePatch(entry: ActiveQueue, patch: Partial<NotificationPreferences>): void {
  Object.assign(entry.pendingPatch, patch)
  publishLocalEdits(entry)
  clearTimer(entry)
  entry.debounceTimer = setTimeout(() => {
    entry.debounceTimer = null
    void flushActiveQueue(entry)
  }, DEBOUNCE_MS)
}

function enqueueReenableEmail(entry: ActiveQueue, currentTz: string | undefined): Promise<void> {
  if (entry.reenabling) return entry.activeWrite ?? Promise.resolve()
  entry.reenabling = true
  delete entry.pendingPatch.email_enabled

  const token = Symbol('pref-reenable')
  entry.inFlightPatches.set(token, { email_enabled: true, email_bounce_info: null })
  publishLocalEdits(entry)

  return enqueueWrite(entry, async () => {
    try {
      const { data, error } = await reenableEmailNotifications()
      if (error) throw error
      const updated = await applyMergedToCache(entry, data)
      if (data && !updated.timezone && !currentTz) {
        const tzRes = await updateNotificationPreferences({ timezone: getBrowserTimezone() })
        if (!tzRes.error && tzRes.data) await applyMergedToCache(entry, tzRes.data)
      }
    } catch {
      toast.Error('Couldn’t save your notification settings.')
    } finally {
      entry.reenabling = false
      entry.inFlightPatches.delete(token)
      publishLocalEdits(entry)
    }
  })
}

registerPendingPreferenceFlush(() =>
  activeQueue ? flushActiveQueue(activeQueue) : Promise.resolve()
)

export function resetNotificationPreferencesQueue(): void {
  if (activeQueue) clearTimer(activeQueue)
  activeQueue = null
  emitChange()
}

export function useUpdateNotificationPreferences() {
  const userId = useAuthStore((s) => s.profile?.id)
  const queryClient = useQueryClient()
  const { data: saved } = useNotificationPreferences()

  const localEdits = useSyncExternalStore(
    subscribeQueue,
    () => (userId && activeQueue?.userId === userId ? activeQueue.localEdits : EMPTY_EDITS),
    () => EMPTY_EDITS
  )

  const preferences = useMemo<NotificationPreferences>(
    () => ({ ...DEFAULT_NOTIFICATION_PREFERENCES, ...saved, ...localEdits }),
    [saved, localEdits]
  )

  // Flush any debounced patch on unmount; braced body avoids returning a Promise.
  useEffect(() => {
    if (!userId) return
    return () => {
      if (activeQueue?.userId === userId) void flushActiveQueue(activeQueue)
    }
  }, [userId])

  const reenableEmail = useCallback(async () => {
    if (!userId) return
    await enqueueReenableEmail(getActiveQueue(userId, queryClient), preferences.timezone)
  }, [userId, queryClient, preferences.timezone])

  const updatePreference = useCallback(
    <K extends keyof NotificationPreferences>(key: K, value: NotificationPreferences[K]) => {
      if (!userId) return
      if (key === 'email_enabled' && value === true && preferences.email_bounce_info) {
        void reenableEmail()
        return
      }
      const patch: Partial<NotificationPreferences> = { [key]: value }
      const needsTimezone =
        patch.quiet_hours_enabled === true ||
        patch.email_enabled === true ||
        patch.email_frequency === 'daily' ||
        patch.email_frequency === 'weekly'
      if (needsTimezone && !preferences.timezone) patch.timezone = getBrowserTimezone()
      schedulePatch(getActiveQueue(userId, queryClient), patch)
    },
    [userId, queryClient, preferences.email_bounce_info, preferences.timezone, reenableEmail]
  )

  return { preferences, updatePreference, reenableEmail }
}
