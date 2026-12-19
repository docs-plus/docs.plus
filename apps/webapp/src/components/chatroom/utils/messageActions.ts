import { isViaAgent } from '@components/chatroom/components/ChatList/ViaAiBadge'
import type { MessageActionMenuItemId } from '@components/chatroom/components/MessageCard/hooks/messageActionMenu'
import type { ChatroomSurface } from '@components/chatroom/types/chatroom.types'
import { parseCommentAnchor } from '@services/commentAnchor'
import type { MessageStatus, TMsgRow } from '@types'
import type { DocumentGeneralAccess } from '@utils/documentAccessPolicy'
import { isOnlyEmoji } from '@utils/emojis'
import { getMetadataProperty } from '@utils/metadata'

import { parseMessageMedias } from './messageMediaPaths'
import { isMessageBookmarked } from './messagePresentation'

export type HoverBarDensityTier = 'compact' | 'standard' | 'wide'

export type HoverPrimaryActionId = 'add-reaction' | 'reply'

export type HoverContextualActionId =
  'edit' | 'download' | 'view-in-doc' | 'bookmark' | 'copy-to-doc' | 'copy-link'

export type MessageActionViewer = {
  userId: string | null | undefined
  isChannelMember: boolean
  canComment: boolean
  editingLocked: boolean
  /** True for Owner or Full access managers on an owned document. */
  canModerate?: boolean
  /** Document owner user id — moderation actions never target the owner. */
  documentOwnerId?: string | null
  /** Document generalAccess — chat bans apply to public documents (`Invite only` removes grants). */
  generalAccess?: DocumentGeneralAccess
}

export type MessageActionSurfaceEnv = {
  surface: ChatroomSurface
  feedWidthPx: number | null
  isFullChat: boolean
  canCopyToDoc: boolean
  peerReadSeq: number
  nowMs: number
}

export type MessageCapabilities = {
  actionable: boolean
  isSignedIn: boolean
  isOwner: boolean
  isChannelMember: boolean
  canEngage: boolean
  canEdit: boolean
  canDelete: boolean
  canModerateDelete: boolean
  canBanFromChat: boolean
  canBookmark: boolean
  canDownload: boolean
  canCopyToDoc: boolean
  canReplyInThread: boolean
  canViewInDoc: boolean
  attachmentCount: number
  isBookmarked: boolean
  commentAnchor: ReturnType<typeof parseCommentAnchor>
  showReadReceipts: boolean
}

export type MessageHoverPlan = {
  enabled: boolean
  tier: HoverBarDensityTier
  primaryActions: HoverPrimaryActionId[]
  contextualActions: HoverContextualActionId[]
  overflowIds: MessageActionMenuItemId[]
  showOverflowMenu: boolean
}

export type ResolvedMessageActions = {
  capabilities: MessageCapabilities
  menuIds: MessageActionMenuItemId[]
  hoverPlan: MessageHoverPlan
}

export const RECENT_EDIT_WINDOW_MS = 15 * 60 * 1000
export const MAX_CLOCK_SKEW_MS = 60 * 1000
export const ARCHIVE_LINK_AGE_MS = 24 * 60 * 60 * 1000
export const SUBSTANTIVE_TEXT_MIN_LENGTH = 24

const COMPACT_MAX_WIDTH_PX = 380
const WIDE_MIN_WIDTH_PX = 520

const RICH_HTML_PATTERN = /<(a|code|pre|ul|ol)\b/i
const URL_TEXT_PATTERN = /https?:\/\/\S+/i

export function isMessageActionable(
  message: Pick<TMsgRow, 'status' | 'deleted_at'> | null | undefined
): boolean {
  if (!message) return false
  const status: MessageStatus = message.status ?? 'sent'
  return status !== 'pending' && status !== 'failed' && !message.deleted_at
}

export function isMessageSeenByPeer(seq: number | null | undefined, peerReadSeq: number): boolean {
  return typeof seq === 'number' && seq <= peerReadSeq
}

export function getMessageCommentAnchor(
  message: Pick<TMsgRow, 'type' | 'metadata'> | null | undefined
): ReturnType<typeof parseCommentAnchor> {
  if (!message) return null
  const rawComment = getMetadataProperty(message.metadata, 'comment')
  if (message.type !== 'comment' && !rawComment) return null
  return parseCommentAnchor(rawComment)
}

export function hasSubstantiveMessageText(
  content: string | null | undefined,
  html?: string | null
): boolean {
  const trimmed = content?.trim() ?? ''
  if (trimmed.length >= SUBSTANTIVE_TEXT_MIN_LENGTH) return true
  if (trimmed && URL_TEXT_PATTERN.test(trimmed)) return true
  if (html && RICH_HTML_PATTERN.test(html)) return true
  return false
}

export function resolveHoverDensityTier(
  surface: ChatroomSurface,
  feedWidthPx: number | null
): HoverBarDensityTier {
  if (surface === 'floating') return 'compact'
  if (feedWidthPx != null && feedWidthPx > 0) {
    if (feedWidthPx < COMPACT_MAX_WIDTH_PX) return 'compact'
    if (feedWidthPx >= WIDE_MIN_WIDTH_PX) return 'wide'
    return 'standard'
  }
  return 'standard'
}

export function resolveMessageCapabilities(
  message: TMsgRow,
  viewer: MessageActionViewer,
  env: Pick<MessageActionSurfaceEnv, 'isFullChat' | 'canCopyToDoc' | 'peerReadSeq'>
): MessageCapabilities {
  const actionable = isMessageActionable(message)
  const isSignedIn = Boolean(viewer.userId)
  const isOwner = Boolean(viewer.userId && message.user_id === viewer.userId)
  const canEngage = actionable && isSignedIn && viewer.isChannelMember && viewer.canComment
  const canEdit = canEngage && isOwner
  const isTargetOwner = Boolean(
    viewer.documentOwnerId && message.user_id === viewer.documentOwnerId
  )
  const canModerateOther = Boolean(
    canEngage &&
    !isOwner &&
    viewer.canModerate &&
    viewer.documentOwnerId &&
    !isTargetOwner &&
    message.type !== 'notification' &&
    message.user_id
  )
  const canDelete = canEdit || canModerateOther
  const canBanFromChat = canModerateOther && viewer.generalAccess !== 'invite'
  const attachmentCount = parseMessageMedias(message.medias).length
  const commentAnchor = getMessageCommentAnchor(message)
  const hasTextContent = Boolean(message.content?.trim())
  const isSeen = isMessageSeenByPeer(message.seq, env.peerReadSeq)

  return {
    actionable,
    isSignedIn,
    isOwner,
    isChannelMember: viewer.isChannelMember,
    canEngage,
    canEdit,
    canDelete,
    canModerateDelete: canModerateOther,
    canBanFromChat,
    canBookmark: actionable && isSignedIn,
    canDownload: actionable && attachmentCount > 0,
    canCopyToDoc: actionable && env.canCopyToDoc,
    canReplyInThread: actionable && !viewer.editingLocked && hasTextContent,
    canViewInDoc: actionable && Boolean(commentAnchor) && env.isFullChat,
    attachmentCount,
    isBookmarked: isMessageBookmarked(message),
    commentAnchor,
    showReadReceipts: actionable && isSignedIn && viewer.isChannelMember && isSeen
  }
}

/** Canonical ordered action IDs shared by right-click, touch `⋯`, long press, and hover overflow. */
export function resolveMessageMenuIds(
  caps: MessageCapabilities,
  { includeReaction = true }: { includeReaction?: boolean } = {}
): MessageActionMenuItemId[] {
  if (!caps.actionable) return []
  const ids: MessageActionMenuItemId[] = []
  if (caps.canEngage) ids.push('reply')
  if (includeReaction && caps.canEngage) ids.push('add-reaction')
  ids.push('copy-link')
  if (caps.canDownload) ids.push('download')
  if (caps.canBookmark) ids.push('bookmark')
  if (caps.canCopyToDoc) ids.push('copy-to-doc')
  if (caps.canReplyInThread) ids.push('reply-in-thread')
  if (caps.canEdit) ids.push('edit')
  if (caps.canDelete) ids.push('delete')
  if (caps.canBanFromChat) ids.push('remove-from-chat')
  return ids
}

export function resolveMessageActions(
  message: TMsgRow,
  viewer: MessageActionViewer,
  env: MessageActionSurfaceEnv,
  { includeReaction = true }: { includeReaction?: boolean } = {}
): ResolvedMessageActions {
  const capabilities = resolveMessageCapabilities(message, viewer, env)
  const menuIds = resolveMessageMenuIds(capabilities, { includeReaction })
  const tier = resolveHoverDensityTier(env.surface, env.feedWidthPx)

  if (!capabilities.actionable) {
    return {
      capabilities,
      menuIds,
      hoverPlan: {
        enabled: false,
        tier,
        primaryActions: [],
        contextualActions: [],
        overflowIds: [],
        showOverflowMenu: false
      }
    }
  }

  const createdMs = message.created_at ? Date.parse(message.created_at) : Number.NaN
  const ageMs = Number.isFinite(createdMs) ? env.nowMs - createdMs : Number.POSITIVE_INFINITY
  const isRecentForEdit = ageMs >= -MAX_CLOCK_SKEW_MS && ageMs <= RECENT_EDIT_WINDOW_MS
  const isArchiveAge = Number.isFinite(ageMs) && ageMs >= ARCHIVE_LINK_AGE_MS
  const isEmojiOnly = isOnlyEmoji(message.content?.trim() || '')
  const hasSubstantiveText = hasSubstantiveMessageText(message.content, message.html)
  const viaAgent = isViaAgent(message.metadata)

  const maxContextual = capabilities.canEngage
    ? tier === 'wide'
      ? 2
      : 1
    : tier === 'compact'
      ? 2
      : 3

  const primaryActions: HoverPrimaryActionId[] = capabilities.canEngage
    ? ['add-reaction', 'reply']
    : []

  const contextualActions: HoverContextualActionId[] = []
  const pushContextual = (id: HoverContextualActionId) => {
    if (contextualActions.length >= maxContextual) return
    if (contextualActions.includes(id)) return
    contextualActions.push(id)
  }

  if (capabilities.canEngage) {
    if (capabilities.canEdit && isRecentForEdit) {
      pushContextual('edit')
    }
    if (capabilities.canDownload) {
      pushContextual('download')
    }
    if (capabilities.canViewInDoc) {
      pushContextual('view-in-doc')
    }
    if (capabilities.canBookmark && capabilities.isBookmarked) {
      pushContextual('bookmark')
    }
    if (
      capabilities.canCopyToDoc &&
      !capabilities.commentAnchor &&
      !isEmojiOnly &&
      (hasSubstantiveText || capabilities.attachmentCount > 0 || viaAgent)
    ) {
      pushContextual('copy-to-doc')
    }
    if (capabilities.canBookmark && !capabilities.isBookmarked) {
      pushContextual('bookmark')
    }
    if (tier === 'wide' && isArchiveAge) {
      pushContextual('copy-link')
    }
  } else {
    if (capabilities.canDownload) {
      pushContextual('download')
    }
    if (capabilities.canViewInDoc) {
      pushContextual('view-in-doc')
    }
    if (capabilities.canBookmark) {
      pushContextual('bookmark')
    }
    pushContextual('copy-link')
  }

  // Overflow is the exact complement of primary + promoted contextual actions from `menuIds`.
  const promotedSet = new Set<string>([...primaryActions, ...contextualActions])
  const overflowIds = menuIds.filter((id) => !promotedSet.has(id))
  const showOverflowMenu = overflowIds.length > 0 || capabilities.showReadReceipts

  return {
    capabilities,
    menuIds,
    hoverPlan: {
      enabled: true,
      tier,
      primaryActions,
      contextualActions,
      overflowIds,
      showOverflowMenu
    }
  }
}
