import type { Channel as TChannel } from '@types'
import { immer } from 'zustand/middleware/immer'

type NonNullChannel = NonNullable<TChannel>

export type DirtyHeadingIds = readonly string[] | 'all'

export type ChannelUnreadRollback = {
  unreadCount: number
  optimisticUnread?: number
}

export interface ChannelUnreadSliceState {
  channels: Map<string, TChannel>
  /** Incremental heading_id -> channel.id index (first-inserted channel wins). */
  channelIdByHeadingId: Map<string, string>
  /** Client-predicted unread count per channel; reconciled by channel_members realtime. */
  optimisticUnread: Map<string, number>
  /**
   * Tail-suppression markers: while a channel is in this set, unread is clamped to 0 at
   * the write boundary and read site so multiple simultaneously open desktop windows
   * never clobber each other's tail suppression.
   */
  unreadSuppressedChannelIds: ReadonlySet<string>
  /** Last suppressed channel id (backward-compatible mirror of `unreadSuppressedChannelIds`). */
  unreadSuppressedChannelId: string | null
  /** Heading IDs whose effective unread may have changed on the last revision, or `'all'`. */
  dirtyHeadingIds: DirtyHeadingIds
  /** Monotonic revision counter watched by O(1) ProseMirror heading widgets. */
  unreadRevision: number
  /** Monotonic nonce bumped on `markAsRead` so ChatroomContext clears buffered arrival banners. */
  markReadNonce: number
  /** Channel ID cleared on the most recent `markAsRead`. */
  lastMarkedReadChannelId: string | null
}

export interface ChannelUnreadSliceActions {
  hydrateChannels: (channels: readonly TChannel[], replace?: boolean) => void
  upsertChannelRow: (channelId: string, channelData: NonNullChannel) => void
  syncChannelMessageCount: (channelId: string, messageCount: number, isAuthed: boolean) => void
  removeChannelRow: (channelId: string) => void
  setChannelOptimisticUnread: (channelId: string, value: number) => void
  decrementOptimisticUnread: (channelId: string, by: number) => void
  addUnreadSuppression: (channelId: string, zeroOptimistic?: boolean) => void
  removeUnreadSuppression: (channelId: string) => void
  setUnreadSuppressedChannel: (channelId: string | null, zeroOptimistic?: boolean) => void
  applyOptimisticMarkRead: (channelId: string, keepOptimisticEntry: boolean) => void
  restoreChannelUnread: (channelId: string, snapshot: ChannelUnreadRollback) => void
}

export type ChannelUnreadSlice = ChannelUnreadSliceState & ChannelUnreadSliceActions

export function syncHeadingIndexForUpsert(
  channels: Map<string, TChannel>,
  index: Map<string, string>,
  channelId: string,
  prevRow: TChannel | undefined,
  nextRow: TChannel
): void {
  const prevHeadingId = prevRow?.heading_id ?? null
  const nextHeadingId = nextRow?.heading_id ?? null

  if (prevHeadingId && prevHeadingId !== nextHeadingId && index.get(prevHeadingId) === channelId) {
    index.delete(prevHeadingId)
    for (const [otherId, otherRow] of channels) {
      if (otherId !== channelId && otherRow?.heading_id === prevHeadingId) {
        index.set(prevHeadingId, otherId)
        break
      }
    }
  }

  if (nextHeadingId && !index.has(nextHeadingId)) {
    index.set(nextHeadingId, channelId)
  }
}

export function syncHeadingIndexForDelete(
  channels: Map<string, TChannel>,
  index: Map<string, string>,
  channelId: string,
  prevRow: TChannel | undefined
): void {
  const prevHeadingId = prevRow?.heading_id ?? null
  if (!prevHeadingId || index.get(prevHeadingId) !== channelId) return
  index.delete(prevHeadingId)
  for (const [otherId, otherRow] of channels) {
    if (otherRow?.heading_id === prevHeadingId) {
      index.set(prevHeadingId, otherId)
      break
    }
  }
}

export function collectDirtyHeadingsForChannel(
  channelId: string,
  prevRow?: TChannel | null,
  nextRow?: TChannel | null
): string[] {
  const dirty = new Set<string>()
  if (nextRow?.heading_id) dirty.add(nextRow.heading_id)
  if (prevRow?.heading_id) dirty.add(prevRow.heading_id)
  // Legacy rows (id === heading_id, heading_id null) and document root channel (id === workspaceId)
  if ((!nextRow?.heading_id && nextRow) || (!prevRow?.heading_id && prevRow) || dirty.size === 0) {
    dirty.add(channelId)
  }
  return Array.from(dirty)
}

function markDirty(state: ChannelUnreadSliceState, dirty: DirtyHeadingIds): void {
  state.dirtyHeadingIds = dirty
  state.unreadRevision += 1
}

function isChannelSuppressed(
  state: Pick<ChannelUnreadSliceState, 'unreadSuppressedChannelId' | 'unreadSuppressedChannelIds'>,
  channelId: string
): boolean {
  return (
    state.unreadSuppressedChannelIds.has(channelId) || state.unreadSuppressedChannelId === channelId
  )
}

function firstOrNull(set: ReadonlySet<string>): string | null {
  for (const id of set) return id
  return null
}

const channelUnreadSlice = immer<ChannelUnreadSlice>((set) => ({
  channels: new Map(),
  channelIdByHeadingId: new Map(),
  optimisticUnread: new Map(),
  unreadSuppressedChannelIds: new Set<string>(),
  unreadSuppressedChannelId: null,
  dirtyHeadingIds: [],
  unreadRevision: 0,
  markReadNonce: 0,
  lastMarkedReadChannelId: null,

  hydrateChannels: (channels, replace = false) => {
    set((state) => {
      if (replace) {
        state.channels = new Map()
        state.channelIdByHeadingId = new Map()
      }
      for (const channel of channels) {
        if (!channel?.id) continue
        const prev = state.channels.get(channel.id)
        const next: TChannel = {
          ...prev,
          ...channel
        }
        if (isChannelSuppressed(state, channel.id) && 'unread_message_count' in channel) {
          next.unread_message_count = 0
        }
        state.channels.set(channel.id, next)
        syncHeadingIndexForUpsert(
          state.channels,
          state.channelIdByHeadingId,
          channel.id,
          prev,
          next
        )
      }
      markDirty(state, 'all')
    })
  },

  upsertChannelRow: (channelId, channelData) => {
    set((state) => {
      if (!channelId || !channelData) return
      const prev = state.channels.get(channelId)
      const merged: NonNullChannel = {
        ...prev,
        ...channelData,
        id: prev?.id ?? channelData.id ?? channelId
      }

      if (isChannelSuppressed(state, channelId) && 'unread_message_count' in channelData) {
        merged.unread_message_count = 0
      }

      state.channels.set(channelId, merged)
      syncHeadingIndexForUpsert(state.channels, state.channelIdByHeadingId, channelId, prev, merged)
      markDirty(state, collectDirtyHeadingsForChannel(channelId, prev, merged))
    })
  },

  syncChannelMessageCount: (channelId, messageCount, isAuthed) => {
    set((state) => {
      if (!channelId) return
      const prev = state.channels.get(channelId)
      if (isAuthed) {
        // Signed-in users get per-user unreads via `channel_members`; never insert headingless stubs (#402).
        if (!prev) return
        const next: TChannel = {
          ...prev,
          count: { message_count: messageCount }
        }
        state.channels.set(channelId, next)
        return
      }

      // Anonymous readers have no read cursor; message_count doubles as the activity hint.
      const effectiveUnread = isChannelSuppressed(state, channelId) ? 0 : messageCount
      const next = {
        ...(prev ?? { id: channelId }),
        unread_message_count: effectiveUnread,
        count: { message_count: messageCount }
      } as TChannel
      state.channels.set(channelId, next)
      syncHeadingIndexForUpsert(state.channels, state.channelIdByHeadingId, channelId, prev, next)
      markDirty(state, collectDirtyHeadingsForChannel(channelId, prev, next))
    })
  },

  removeChannelRow: (channelId) => {
    set((state) => {
      const prev = state.channels.get(channelId)
      if (!prev) return
      state.channels.delete(channelId)
      state.optimisticUnread.delete(channelId)
      syncHeadingIndexForDelete(state.channels, state.channelIdByHeadingId, channelId, prev)
      if (state.unreadSuppressedChannelIds.has(channelId)) {
        const nextSet = new Set(state.unreadSuppressedChannelIds)
        nextSet.delete(channelId)
        state.unreadSuppressedChannelIds = nextSet
        state.unreadSuppressedChannelId = firstOrNull(nextSet)
      } else if (state.unreadSuppressedChannelId === channelId) {
        state.unreadSuppressedChannelId = null
      }
      markDirty(state, collectDirtyHeadingsForChannel(channelId, prev, null))
    })
  },

  setChannelOptimisticUnread: (channelId, value) => {
    set((state) => {
      if (!channelId) return
      const suppressed = isChannelSuppressed(state, channelId)
      const nextValue = suppressed ? 0 : Math.max(0, value)
      if (state.optimisticUnread.get(channelId) === nextValue) return
      state.optimisticUnread.set(channelId, nextValue)
      const row = state.channels.get(channelId)
      markDirty(state, collectDirtyHeadingsForChannel(channelId, row, row))
    })
  },

  decrementOptimisticUnread: (channelId, by) => {
    set((state) => {
      if (!channelId || by <= 0) return
      const row = state.channels.get(channelId)
      if (isChannelSuppressed(state, channelId)) {
        if (state.optimisticUnread.get(channelId) === 0) return
        state.optimisticUnread.set(channelId, 0)
        markDirty(state, collectDirtyHeadingsForChannel(channelId, row, row))
        return
      }
      const seed = row?.unread_message_count ?? 0
      const current = state.optimisticUnread.get(channelId) ?? seed
      const nextValue = Math.max(0, current - by)
      if (state.optimisticUnread.get(channelId) === nextValue) return
      state.optimisticUnread.set(channelId, nextValue)
      markDirty(state, collectDirtyHeadingsForChannel(channelId, row, row))
    })
  },

  addUnreadSuppression: (channelId, zeroOptimistic = false) => {
    set((state) => {
      if (!channelId) return
      const alreadySuppressed = state.unreadSuppressedChannelIds.has(channelId)
      const shouldZero = Boolean(zeroOptimistic)
      const optimisticChanged = shouldZero && state.optimisticUnread.get(channelId) !== 0
      if (alreadySuppressed && !optimisticChanged) return

      if (!alreadySuppressed) {
        const nextSet = new Set(state.unreadSuppressedChannelIds)
        nextSet.add(channelId)
        state.unreadSuppressedChannelIds = nextSet
      }
      state.unreadSuppressedChannelId = channelId
      if (shouldZero) state.optimisticUnread.set(channelId, 0)

      const row = state.channels.get(channelId)
      markDirty(state, collectDirtyHeadingsForChannel(channelId, row, row))
    })
  },

  removeUnreadSuppression: (channelId) => {
    set((state) => {
      if (!channelId) return
      if (
        !state.unreadSuppressedChannelIds.has(channelId) &&
        state.unreadSuppressedChannelId !== channelId
      ) {
        return
      }
      const nextSet = new Set(state.unreadSuppressedChannelIds)
      nextSet.delete(channelId)
      state.unreadSuppressedChannelIds = nextSet
      state.unreadSuppressedChannelId = firstOrNull(nextSet)

      const row = state.channels.get(channelId)
      markDirty(state, collectDirtyHeadingsForChannel(channelId, row, row))
    })
  },

  setUnreadSuppressedChannel: (channelId, zeroOptimistic = false) => {
    set((state) => {
      const prevSet = state.unreadSuppressedChannelIds
      const nextSet = channelId ? new Set<string>([channelId]) : new Set<string>()
      const sameSet = prevSet.size === nextSet.size && (channelId ? prevSet.has(channelId) : true)
      const shouldZero = Boolean(channelId && zeroOptimistic)
      const optimisticChanged = shouldZero && state.optimisticUnread.get(channelId!) !== 0

      if (sameSet && state.unreadSuppressedChannelId === channelId && !optimisticChanged) return

      state.unreadSuppressedChannelIds = nextSet
      state.unreadSuppressedChannelId = channelId
      if (shouldZero && channelId) {
        state.optimisticUnread.set(channelId, 0)
      }

      const dirty = new Set<string>()
      for (const prevId of prevSet) {
        const prevRow = state.channels.get(prevId)
        for (const h of collectDirtyHeadingsForChannel(prevId, prevRow, prevRow)) dirty.add(h)
      }
      if (channelId) {
        const nextRow = state.channels.get(channelId)
        for (const h of collectDirtyHeadingsForChannel(channelId, nextRow, nextRow)) dirty.add(h)
      }
      markDirty(state, Array.from(dirty))
    })
  },

  applyOptimisticMarkRead: (channelId, keepOptimisticEntry) => {
    set((state) => {
      const prev = state.channels.get(channelId)
      if (!prev) return
      const next: TChannel = {
        ...prev,
        unread_message_count: 0
      }
      state.channels.set(channelId, next)
      if (keepOptimisticEntry || state.optimisticUnread.has(channelId)) {
        state.optimisticUnread.set(channelId, 0)
      }
      state.markReadNonce += 1
      state.lastMarkedReadChannelId = channelId
      markDirty(state, collectDirtyHeadingsForChannel(channelId, prev, next))
    })
  },

  restoreChannelUnread: (channelId, snapshot) => {
    set((state) => {
      const prev = state.channels.get(channelId)
      if (!prev) return
      const next: TChannel = {
        ...prev,
        unread_message_count: snapshot.unreadCount
      }
      state.channels.set(channelId, next)
      if (typeof snapshot.optimisticUnread === 'number') {
        state.optimisticUnread.set(channelId, snapshot.optimisticUnread)
      } else {
        state.optimisticUnread.delete(channelId)
      }
      markDirty(state, collectDirtyHeadingsForChannel(channelId, prev, next))
    })
  }
}))

export default channelUnreadSlice
