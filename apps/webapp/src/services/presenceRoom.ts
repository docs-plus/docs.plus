import { useChatStore, useFloatingWindowsStore, useStore } from '@stores'
import type { RealtimeChannel } from '@supabase/supabase-js'

import {
  createPresenceRoom,
  type RealtimeRoomPort,
  type RoomBroadcast
} from './workspacePresenceSync'

const ROOM_BROADCASTS: RoomBroadcast[] = [
  'presence',
  'presenceSync',
  'requestPresenceSync',
  'typingIndicator'
]

const logSendError = (error: unknown) => console.error('Failed to broadcast presence:', error)

/** Supabase adapter. The caller still owns the channel config, subscribe and unsubscribe. */
export const supabaseRoom = (channel: RealtimeChannel): RealtimeRoomPort => ({
  listen(onEvent) {
    channel
      .on('presence', { event: 'sync' }, () => {
        onEvent({ kind: 'sync', faces: Object.values(channel.presenceState()).flat() })
      })
      .on('presence', { event: 'join' }, ({ newPresences }) => {
        onEvent({ kind: 'join', faces: newPresences })
      })
      .on('presence', { event: 'leave' }, ({ leftPresences }) => {
        onEvent({ kind: 'leave', faces: leftPresences })
      })
    for (const event of ROOM_BROADCASTS) {
      channel.on('broadcast', { event }, ({ payload }) => {
        onEvent({ kind: 'broadcast', event, payload })
      })
    }
  },
  send(event, payload) {
    try {
      channel.send({ type: 'broadcast', event, payload }).catch(logSendError)
    } catch (error) {
      logSendError(error)
    }
  },
  async track(profile) {
    await channel.track(profile)
  }
})

/** The only writer of `usersPresence`. */
export const presenceRoom = createPresenceRoom((faces) =>
  useStore.setState({ usersPresence: faces })
)

function resolveActivePresenceHeadingId(): string | null {
  const floatState = useFloatingWindowsStore.getState()
  if (floatState.floating.length > 0 && floatState.activeWindowId) {
    const active = floatState.floating.find((w) => w.id === floatState.activeWindowId && !w.shaded)
    if (active) return active.headingId
  }
  return useChatStore.getState().chatRoom.headingId ?? null
}

// The open heading is watched across docked and focused floating windows, so chat store
// setters send nothing themselves.
let lastPresenceHeadingId: string | null = resolveActivePresenceHeadingId()
presenceRoom.enter(lastPresenceHeadingId)

const syncPresenceHeading = () => {
  const next = resolveActivePresenceHeadingId()
  if (next === lastPresenceHeadingId) return
  lastPresenceHeadingId = next
  presenceRoom.enter(next)
}

useChatStore.subscribe(syncPresenceHeading)
useFloatingWindowsStore.subscribe(syncPresenceHeading)
