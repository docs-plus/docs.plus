import type { VirtuosoMessageListMethods } from '@virtuoso.dev/message-list'

import type { ChannelFeedMode } from '../utils/channelFeedProjection'
import type { ChatItem } from './chat-items'
import type { SendDraft, SendResult } from './send.types'

export interface ChatroomVariant {
  mobile: 'mobile'
  desktop: 'desktop'
}

export interface ChatroomProps {
  variant?: keyof ChatroomVariant
  className?: string
  children: React.ReactNode
  /** Deep-link entry point: scrolls to + flashes target message on mount. */
  deepLinkMessageId?: string | null
}

export type ChatroomSurface = 'docked' | 'floating' | 'mobile'

export interface ChatroomContextValue {
  /** Stable per-window identifier (`'docked'` for Dock/Full/Mobile, `win:<headingId>` for Floating). */
  windowId: string
  /** Heading or workspace ID owned by this chatroom instance. */
  headingId: string
  surface: ChatroomSurface
  /** Per-window hover portal target ref so floating cards never collide on a global DOM ID. */
  hoverPortalRef: React.RefObject<HTMLDivElement | null>
  /** Per-window feed container ref for boundary/scrollParent scoping in MessageHoverMenu. */
  feedRef: React.RefObject<HTMLDivElement | null>
  /** Per-window transition gate (protects floating read cursors during restore/resize). */
  isWindowTransitioning: () => boolean
  channelId: string
  variant: keyof ChatroomVariant
  error: string | null
  isChannelDataLoaded: boolean
  /** Metadata + initial message window settled and no bootstrap error. */
  isFeedReady: boolean
  listRef: React.MutableRefObject<VirtuosoMessageListMethods<ChatItem, unknown> | null>
  send: (draft: SendDraft) => Promise<SendResult>
  retry: (clientId: string) => Promise<void>
  scrollToMessage: (messageId: string) => Promise<void>
  snapToPresent: () => Promise<void>
  atBottom: boolean
  newCount: number
  hasMention: boolean
  /** Persisted unread count (channel_members.unread_message_count). */
  unreadCount: number
  onAtBottomChange: (atBottom: boolean) => void
  /** Fired with the bottom-most fully-visible item index for read-cursor advance. */
  onLastVisibleIndexChange: (index: number) => void
  loadOlder: () => Promise<void> | void
  hasMoreOlder: boolean
  loadingOlder: boolean
  loadNewer: () => Promise<void> | void
  loadingNewer: boolean
  currentUserId: string | null
  /** `'media-only'` lists only messages with attachments. */
  feedMode: ChannelFeedMode
  setFeedMode: (mode: ChannelFeedMode) => void
}
