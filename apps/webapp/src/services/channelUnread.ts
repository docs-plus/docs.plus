import { type ChatItem, isMessage } from '@components/chatroom/types/chat-items'
import * as toast from '@components/toast'
import { useAuthStore, useChatStore } from '@stores'
import type { Channel } from '@types'
import {
  resolveHasFoldedUnread,
  resolveHeadingChannelId,
  resolveHeadingHasMessages,
  resolveHeadingUnreadCount,
  resolveUnreadCount
} from '@utils/unreadDisplay'
import { useEffect, useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'

export interface ReadCursorTransportPort {
  advanceCursor(channelId: string, upToSeq: number): Promise<{ error: unknown | null }>
  fetchLatestSeq(channelId: string): Promise<number | null>
}

export type ChannelServerSync =
  | { kind: 'hydrate'; channels: readonly Channel[]; replace?: boolean }
  | { kind: 'upsert-channel'; channel: Channel }
  | { kind: 'message-count'; channelId: string; messageCount: number; isAuthed: boolean }
  | {
      kind: 'member-unread'
      channelId: string
      memberId: string
      unreadCount?: number
      memberRow?: Record<string, unknown>
    }
  | { kind: 'remove'; channelId: string }

export interface ReadCursorController {
  seedPersistedSeq(lastReadSeq: number): void
  observeVisible(items: readonly ChatItem[], lastVisibleIndex: number): void
  setAtTail(atTail: boolean, tailSeq?: number): void
  onTailAppend(maxSeq: number): void
}

export interface HeadingUnreadView {
  readonly unreadCount: number
  readonly hasMessages: boolean
  readonly hasFoldedUnread: boolean
}

export interface ChannelUnreadController {
  /** Atomic 1-`set()` server sync (updates `channels` + `channelIdByHeadingId`, reconciles existing `optimisticUnread` without closed-channel leaks, clamps under tail suppression, marks `dirtyHeadingIds`). */
  syncServer(event: ChannelServerSync): void
  /** Resolves `#402` heading->channel, cancels pending 1s debounce timer, skips `fetchLatestSeq` when active live tail `newestSeq` is known, advances shared cursor + `advance_read_cursor`, guards error rollback by `mutationEpoch` + `!isSuppressed`, bumps `markReadNonce`. */
  markAsRead(channelOrHeadingId: string): Promise<boolean>
  /** Clears all pending cursor timers, cursor entries, and pad chat store maps (`usePadSession` pad switch & `SIGNED_OUT`). */
  resetPad(): void
}

const READ_CURSOR_DEBOUNCE_MS = 1000

type ChannelCursorEntry = {
  lastRequestedSeq: number
  confirmedSeq: number
  lastOptimisticSeq: number
  pendingSeq: number | null
  debounceTimer: ReturnType<typeof setTimeout> | null
  inFlightMarkRead: Promise<boolean> | null
  liveTailSeq: number | null
  atTail: boolean
  attached: boolean
  mutationEpoch: number
}

const NOOP_READ_CURSOR: ReadCursorController & {
  activate(): void
  flush(): void
  detach(): void
} = {
  seedPersistedSeq: () => {},
  observeVisible: () => {},
  setAtTail: () => {},
  onTailAppend: () => {},
  activate: () => {},
  flush: () => {},
  detach: () => {}
}

function getCurrentUserId(): string | null {
  return useAuthStore.getState().profile?.id ?? null
}

function createProdTransport(): ReadCursorTransportPort {
  return {
    async advanceCursor(channelId: string, upToSeq: number): Promise<{ error: unknown | null }> {
      const { supabaseClient } = await import('@utils/supabase')
      const res = await supabaseClient.rpc('advance_read_cursor', {
        p_channel_id: channelId,
        p_up_to_seq: upToSeq
      })
      return { error: res.error ?? null }
    },

    async fetchLatestSeq(channelId: string): Promise<number | null> {
      const { supabaseClient } = await import('@utils/supabase')
      // Uses idx_messages_channel_id_seq_desc (channel_id, seq desc) where deleted_at is null.
      const active = await supabaseClient
        .from('messages')
        .select('seq')
        .eq('channel_id', channelId)
        .is('deleted_at', null)
        .order('seq', { ascending: false })
        .limit(1)
        .maybeSingle()

      if (active.error) throw active.error
      if (typeof active.data?.seq === 'number') return active.data.seq

      // Fallback when the newest message was soft-deleted while an unread counter remained stale.
      const anyRow = await supabaseClient
        .from('messages')
        .select('seq')
        .eq('channel_id', channelId)
        .order('seq', { ascending: false })
        .limit(1)
        .maybeSingle()

      if (anyRow.error) throw anyRow.error
      return typeof anyRow.data?.seq === 'number' ? anyRow.data.seq : null
    }
  }
}

export function createChannelUnreadController(deps: {
  transport: ReadCursorTransportPort
  onReadConfirmed?: (channelId: string) => void
  onMarkReadError?: (message: string) => void
}): ChannelUnreadController & {
  attachSession(
    channelId: string
  ): ReadCursorController & { activate(): void; flush(): void; detach(): void }
} {
  const {
    transport,
    onReadConfirmed = (channelId: string) => {
      void import('@utils/push-notifications').then((m) => m.closeChannelOSNotifications(channelId))
    },
    onMarkReadError = (msg: string) => toast.Error(msg)
  } = deps

  const cursors = new Map<string, ChannelCursorEntry>()

  const getOrCreateCursor = (channelId: string): ChannelCursorEntry => {
    let entry = cursors.get(channelId)
    if (!entry) {
      entry = {
        lastRequestedSeq: 0,
        confirmedSeq: 0,
        lastOptimisticSeq: 0,
        pendingSeq: null,
        debounceTimer: null,
        inFlightMarkRead: null,
        liveTailSeq: null,
        atTail: false,
        attached: false,
        mutationEpoch: 0
      }
      cursors.set(channelId, entry)
    }
    return entry
  }

  const cancelDebounce = (entry: ChannelCursorEntry): void => {
    if (entry.debounceTimer != null) {
      clearTimeout(entry.debounceTimer)
      entry.debounceTimer = null
    }
    entry.pendingSeq = null
  }

  const bumpMutationEpoch = (channelId: string): void => {
    const entry = cursors.get(channelId)
    if (entry) entry.mutationEpoch += 1
  }

  const dispatchAdvance = (channelId: string, entry: ChannelCursorEntry, upToSeq: number): void => {
    if (!channelId || upToSeq <= 0) return
    if (!getCurrentUserId()) return

    void transport.advanceCursor(channelId, upToSeq).then(
      (res) => {
        if (cursors.get(channelId) !== entry) return
        if (res.error) {
          console.warn('[chatroom] advance_read_cursor error:', res.error)
          if (entry.lastRequestedSeq === upToSeq) {
            entry.lastRequestedSeq = entry.confirmedSeq
          }
          return
        }
        entry.confirmedSeq = Math.max(entry.confirmedSeq, upToSeq)
        onReadConfirmed(channelId)
      },
      (err) => {
        if (cursors.get(channelId) !== entry) return
        console.warn('[chatroom] advance_read_cursor failed:', err)
        if (entry.lastRequestedSeq === upToSeq) {
          entry.lastRequestedSeq = entry.confirmedSeq
        }
      }
    )
  }

  const scheduleDebouncedAdvance = (
    channelId: string,
    entry: ChannelCursorEntry,
    upToSeq: number
  ): void => {
    if (!channelId || upToSeq <= 0) return
    if (!getCurrentUserId()) return
    if (upToSeq <= entry.lastRequestedSeq) return

    entry.lastRequestedSeq = upToSeq
    entry.pendingSeq = upToSeq
    if (entry.debounceTimer != null) {
      clearTimeout(entry.debounceTimer)
    }
    entry.debounceTimer = setTimeout(() => {
      entry.debounceTimer = null
      const seq = entry.pendingSeq
      if (seq == null) return
      entry.pendingSeq = null
      dispatchAdvance(channelId, entry, seq)
    }, READ_CURSOR_DEBOUNCE_MS)
  }

  const flushEntry = (channelId: string, entry: ChannelCursorEntry): void => {
    if (entry.debounceTimer != null) {
      clearTimeout(entry.debounceTimer)
      entry.debounceTimer = null
    }
    const pending = entry.pendingSeq
    if (pending == null) return
    entry.pendingSeq = null
    dispatchAdvance(channelId, entry, pending)
  }

  const syncServer = (event: ChannelServerSync): void => {
    const store = useChatStore.getState()
    switch (event.kind) {
      case 'hydrate':
        for (const ch of event.channels) {
          if (ch?.id) bumpMutationEpoch(ch.id)
        }
        store.hydrateChannels(event.channels, event.replace)
        return
      case 'upsert-channel':
        if (!event.channel?.id) return
        bumpMutationEpoch(event.channel.id)
        store.upsertChannelRow(event.channel.id, event.channel)
        return
      case 'message-count':
        bumpMutationEpoch(event.channelId)
        store.syncChannelMessageCount(event.channelId, event.messageCount, event.isAuthed)
        return
      case 'member-unread':
        if (typeof event.unreadCount === 'number') {
          bumpMutationEpoch(event.channelId)
        }
        store.syncChannelMemberState(event)
        return
      case 'remove': {
        const existing = cursors.get(event.channelId)
        if (existing) {
          cancelDebounce(existing)
          cursors.delete(event.channelId)
        }
        store.removeChannelRow(event.channelId)
        return
      }
      default: {
        const _exhaustive: never = event
        return _exhaustive
      }
    }
  }

  const markAsRead = async (channelOrHeadingId: string): Promise<boolean> => {
    if (!getCurrentUserId() || !channelOrHeadingId) return false

    const store = useChatStore.getState()
    // #402: TOC rows pass a heading toc-id whose live channel row carries a UUID channel.id.
    const channelId =
      resolveHeadingChannelId(channelOrHeadingId, store.channels, store.channelIdByHeadingId) ||
      channelOrHeadingId
    const existingChannel = store.channels.get(channelId)
    if (!existingChannel) return false

    const entry = getOrCreateCursor(channelId)
    if (entry.inFlightMarkRead) return entry.inFlightMarkRead

    // Cancel any queued 1s debounce timer so a stale scroll advance cannot overwrite markAsRead.
    cancelDebounce(entry)

    const previousUnread = existingChannel.unread_message_count ?? 0
    const hadOptimistic = store.optimisticUnread.has(channelId)
    const previousOptimistic = store.optimisticUnread.get(channelId)
    const myEpoch = ++entry.mutationEpoch

    store.applyOptimisticMarkRead(channelId, entry.attached || hadOptimistic)

    const rollback = () => {
      if (cursors.get(channelId) !== entry) return
      if (entry.mutationEpoch !== myEpoch) return
      const current = useChatStore.getState()
      if (current.unreadSuppressedChannelId === channelId) return
      current.restoreChannelUnread(channelId, {
        unreadCount: previousUnread,
        optimisticUnread: hadOptimistic ? previousOptimistic : undefined
      })
    }

    let run!: Promise<boolean>
    run = (async (): Promise<boolean> => {
      try {
        const latestSeq =
          entry.attached && entry.atTail && entry.liveTailSeq != null && entry.liveTailSeq > 0
            ? entry.liveTailSeq
            : await transport.fetchLatestSeq(channelId)

        if (latestSeq == null) {
          onReadConfirmed(channelId)
          return true
        }

        const { error } = await transport.advanceCursor(channelId, latestSeq)
        if (error) {
          rollback()
          onMarkReadError('Could not mark channel as read')
          return false
        }

        if (cursors.get(channelId) === entry) {
          if (entry.pendingSeq != null && entry.pendingSeq <= latestSeq) {
            cancelDebounce(entry)
          }
          entry.confirmedSeq = Math.max(entry.confirmedSeq, latestSeq)
          entry.lastRequestedSeq = Math.max(entry.lastRequestedSeq, latestSeq)
          entry.lastOptimisticSeq = Math.max(entry.lastOptimisticSeq, latestSeq)
        }
        onReadConfirmed(channelId)
        return true
      } catch {
        rollback()
        onMarkReadError('Could not mark channel as read')
        return false
      } finally {
        if (entry.inFlightMarkRead === run) {
          entry.inFlightMarkRead = null
        }
      }
    })()

    entry.inFlightMarkRead = run
    return run
  }

  const resetPad = (): void => {
    for (const entry of cursors.values()) {
      cancelDebounce(entry)
    }
    cursors.clear()
    useChatStore.getState().resetPadChatState()
  }

  const attachSession = (
    channelId: string
  ): ReadCursorController & { activate(): void; flush(): void; detach(): void } => {
    if (!channelId) return NOOP_READ_CURSOR

    const activeEntry = () => {
      const e = getOrCreateCursor(channelId)
      if (!e.attached) e.attached = true
      return e
    }

    return {
      activate() {
        const e = getOrCreateCursor(channelId)
        e.attached = true
      },

      seedPersistedSeq(lastReadSeq: number) {
        const entry = activeEntry()
        if (lastReadSeq <= 0 || entry.lastOptimisticSeq > 0) return
        entry.lastOptimisticSeq = lastReadSeq
      },

      observeVisible(items: readonly ChatItem[], lastVisibleIndex: number) {
        const entry = activeEntry()
        if (!items || lastVisibleIndex < 0 || lastVisibleIndex >= items.length) return
        let newestVisibleSeq: number | null = null
        let crossed = 0
        for (let i = lastVisibleIndex; i >= 0; i--) {
          const item = items[i]
          if (!isMessage(item)) continue
          if ((item.status && item.status !== 'sent') || typeof item.seq !== 'number') continue
          if (newestVisibleSeq === null) {
            newestVisibleSeq = item.seq
            if (newestVisibleSeq <= entry.lastOptimisticSeq) break
          }
          if (item.seq <= entry.lastOptimisticSeq) break
          crossed++
        }
        if (newestVisibleSeq === null) return
        if (crossed > 0) {
          entry.mutationEpoch += 1
          useChatStore.getState().decrementOptimisticUnread(channelId, crossed)
          entry.lastOptimisticSeq = newestVisibleSeq
        }
        scheduleDebouncedAdvance(channelId, entry, newestVisibleSeq)
      },

      setAtTail(atTail: boolean, tailSeq?: number) {
        const entry = activeEntry()
        entry.atTail = atTail
        if (!atTail) {
          entry.liveTailSeq = null
          entry.mutationEpoch += 1
          const current = useChatStore.getState()
          if (current.unreadSuppressedChannelId === channelId) {
            current.setUnreadSuppressedChannel(null)
          }
          return
        }

        const validSeq = typeof tailSeq === 'number' && tailSeq > 0 ? tailSeq : null
        if (validSeq != null) {
          entry.liveTailSeq = Math.max(entry.liveTailSeq ?? 0, validSeq)
        }
        entry.mutationEpoch += 1
        useChatStore.getState().setUnreadSuppressedChannel(channelId, validSeq != null)

        if (validSeq != null) {
          entry.lastOptimisticSeq = Math.max(entry.lastOptimisticSeq, validSeq)
          scheduleDebouncedAdvance(channelId, entry, validSeq)
        }
      },

      onTailAppend(maxSeq: number) {
        const entry = activeEntry()
        if (maxSeq <= 0) return
        entry.liveTailSeq = Math.max(entry.liveTailSeq ?? 0, maxSeq)
        if (!entry.atTail) return
        entry.mutationEpoch += 1
        useChatStore.getState().setChannelOptimisticUnread(channelId, 0)
        if (maxSeq > entry.lastOptimisticSeq) {
          entry.lastOptimisticSeq = maxSeq
        }
        scheduleDebouncedAdvance(channelId, entry, maxSeq)
      },

      flush() {
        const entry = cursors.get(channelId)
        if (entry) flushEntry(channelId, entry)
      },

      detach() {
        const entry = cursors.get(channelId)
        if (entry) {
          flushEntry(channelId, entry)
          entry.attached = false
          entry.atTail = false
          entry.liveTailSeq = null
          entry.lastRequestedSeq = 0
          entry.confirmedSeq = 0
          entry.lastOptimisticSeq = 0
          entry.mutationEpoch += 1
        }
        useChatStore.getState().detachChannelUnreadSession(channelId)
      }
    }
  }

  return {
    syncServer,
    markAsRead,
    resetPad,
    attachSession
  }
}

const defaultController = createChannelUnreadController({
  transport: createProdTransport()
})

export const channelUnread: ChannelUnreadController = {
  syncServer: defaultController.syncServer,
  markAsRead: defaultController.markAsRead,
  resetPad: defaultController.resetPad
}

export function useReadCursor(channelId: string): ReadCursorController {
  // Pure handle creation during render: never mutates `cursors` or wipes a prior mount's
  // pending debounce before its cleanup flushes.
  const session = useMemo(() => defaultController.attachSession(channelId), [channelId])

  useEffect(() => {
    if (!channelId) return
    session.activate()
    const onPageHide = () => session.flush()
    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      session.detach()
    }
  }, [channelId, session])

  return session
}

type HeadingUnreadTarget = {
  headingId: string
  descendantIds?: readonly string[]
  includeActivity?: boolean
}

/* eslint-disable no-redeclare -- TypeScript function overloads */
export function useChannelUnread(target: { channelId: string }): number
export function useChannelUnread(target: HeadingUnreadTarget): HeadingUnreadView
export function useChannelUnread(
  target: { channelId: string } | HeadingUnreadTarget
): number | HeadingUnreadView {
  /* eslint-enable no-redeclare */
  const isChannelTarget = 'channelId' in target
  const channelId = isChannelTarget ? target.channelId : ''
  const headingId = isChannelTarget ? '' : target.headingId
  const descendantIds = isChannelTarget ? undefined : target.descendantIds
  const includeActivity = isChannelTarget ? false : Boolean(target.includeActivity)

  return useChatStore(
    useShallow((state): number | HeadingUnreadView => {
      if (isChannelTarget) {
        return resolveUnreadCount(channelId, state)
      }
      const unreadCount = headingId ? resolveHeadingUnreadCount(headingId, state) : 0
      if (!includeActivity) {
        return { unreadCount, hasMessages: false, hasFoldedUnread: false }
      }
      const hasMessages = headingId ? resolveHeadingHasMessages(headingId, state) : false
      const hasFoldedUnread =
        descendantIds && descendantIds.length > 0
          ? resolveHasFoldedUnread(descendantIds, true, state)
          : false
      return { unreadCount, hasMessages, hasFoldedUnread }
    })
  )
}
