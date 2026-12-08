import { formatCappedCount } from '@utils/formatCappedCount'

type ChannelUnreadRow = {
  id?: string | null
  heading_id?: string | null
  unread_message_count?: number | null
  count?: {
    message_count?: number | null
  } | null
}

/** Inputs shared by React unread hooks and the ProseMirror heading-widget plugin. */
export type UnreadCountSource = {
  channels: Map<string, ChannelUnreadRow | null | undefined>
  channelIdByHeadingId?: Map<string, string>
  optimisticUnread: Map<string, number>
  unreadSuppressedChannelId?: string | null | undefined
  unreadSuppressedChannelIds?: ReadonlySet<string>
}

export const formatHeadingChatAriaLabel = (count: number): string =>
  count > 0 ? `${formatCappedCount(count)} unread — open chat` : 'Open chat'

/** Channel unread after suppress + optimistic overlay (Heading Chat Surface). */
export function resolveUnreadCount(channelId: string, source: UnreadCountSource): number {
  if (!channelId) return 0
  if (
    source.unreadSuppressedChannelIds?.has(channelId) ||
    source.unreadSuppressedChannelId === channelId
  ) {
    return 0
  }
  const optimistic = source.optimisticUnread.get(channelId)
  if (typeof optimistic === 'number') return optimistic
  return source.channels.get(channelId)?.unread_message_count ?? 0
}

/**
 * The store keys rows by channel id, and a heading-side reader has a toc-id (#402).
 * An old row keeps id = heading_id, so the direct hit is the common case.
 * The document-root workspace channel has `id = workspaceId` and `heading_id = null`.
 * Uses the store's incrementally maintained `channelIdByHeadingId` for O(1) lookup.
 */
export function resolveHeadingChannelId(
  headingId: string,
  channels: UnreadCountSource['channels'],
  channelIdByHeadingId?: Map<string, string>
): string {
  if (!headingId) return ''
  const direct = channels.get(headingId)
  if (direct && (direct.heading_id === headingId || direct.heading_id == null)) return headingId
  if (channelIdByHeadingId) {
    return channelIdByHeadingId.get(headingId) ?? ''
  }
  for (const [channelId, row] of channels) {
    if (row?.heading_id === headingId) return channelId
  }
  return ''
}

/** Unread for a heading's chat, through its channel row in this document. */
export function resolveHeadingUnreadCount(headingId: string, source: UnreadCountSource): number {
  return resolveUnreadCount(
    resolveHeadingChannelId(headingId, source.channels, source.channelIdByHeadingId),
    source
  )
}

/** True when a heading's channel has any messages or unread activity (O(1)). */
export function resolveHeadingHasMessages(headingId: string, source: UnreadCountSource): boolean {
  const channelId = resolveHeadingChannelId(headingId, source.channels, source.channelIdByHeadingId)
  if (!channelId) return false
  if (resolveUnreadCount(channelId, source) > 0) return true
  return (source.channels.get(channelId)?.count?.message_count ?? 0) > 0
}

/** True when a folded TOC row hides at least one descendant channel with unread messages. */
export function resolveHasFoldedUnread(
  descendantIds: readonly string[],
  isFolded: boolean,
  source: UnreadCountSource
): boolean {
  if (!isFolded || descendantIds.length === 0) return false
  for (const id of descendantIds) {
    if (resolveHeadingUnreadCount(id, source) > 0) return true
  }
  return false
}
