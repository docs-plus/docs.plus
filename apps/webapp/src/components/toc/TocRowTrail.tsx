import { AvatarStack } from '@components/ui/AvatarStack'
import UnreadBadge from '@components/ui/UnreadBadge'
import { getComposerDraftPreview, subscribeComposerDrafts } from '@db/messageComposerDB'
import { usePresentUsers } from '@hooks/usePresentUsers'
import { Icons } from '@icons'
import { selectDocumentId, useChatStore, useStore } from '@stores'
import { formatCappedCount } from '@utils/formatCappedCount'
import { twMerge } from '@utils/twMerge'
import { type MouseEvent, useSyncExternalStore } from 'react'

import { TOC_DOM } from './tocDom'
import { useTocSurface } from './TocSurfaceContext'

type TocRowTrailProps = {
  headingId: string
  /** Section heading or document title so each chat trigger has a distinct accessible name. */
  headingTitle?: string
  unreadCount: number
  isActive: boolean
  /** Full Chat Mode Tier 3: channel has messages, show quiet persistent chat glyph. */
  hasMessages?: boolean
  /** Full Chat Mode folded parent with at least one unread descendant. */
  hasFoldedUnread?: boolean
  triggerClassName?: string
  onChatClick: (e: MouseEvent) => void
  tooltipPlacement?: 'top' | 'left'
  maxAvatars?: number
}

function buildChatAriaLabel(headingTitle: string | undefined, unreadCount: number): string {
  const trimmed = headingTitle?.trim()
  if (trimmed) {
    return unreadCount > 0
      ? `Open chat for ${trimmed}, ${unreadCount} unread`
      : `Open chat for ${trimmed}`
  }
  return unreadCount > 0 ? `${unreadCount} unread — open chat` : 'Open chat'
}

/** Mobile has no hover — keep the 44px touch chat trigger in-flow with zero store/draft subs. */
function MobileTocRowTrail({
  headingId,
  headingTitle,
  unreadCount,
  isActive,
  triggerClassName,
  onChatClick
}: Pick<
  TocRowTrailProps,
  'headingId' | 'headingTitle' | 'unreadCount' | 'isActive' | 'triggerClassName' | 'onChatClick'
>) {
  return (
    <span className="relative flex shrink-0 items-center gap-1.5">
      <button
        type="button"
        className={twMerge(
          TOC_DOM.chatTrigger,
          'flex min-h-11 min-w-11 items-center justify-center',
          triggerClassName
        )}
        data-heading-id={headingId}
        onClick={onChatClick}
        aria-label={buildChatAriaLabel(headingTitle, unreadCount)}>
        {unreadCount > 0 ? (
          <UnreadBadge count={unreadCount} size="sm" variant="error" />
        ) : (
          <Icons.chatroom
            aria-hidden
            className={twMerge('toc__chat-icon', isActive && TOC_DOM.chatIconActive)}
            size={20}
          />
        )}
      </button>
    </span>
  )
}

function renderFullChatSignal({
  unreadCount,
  hasDraft,
  hasFoldedUnread,
  hasMessages,
  isActive,
  tooltipPlacement
}: {
  unreadCount: number
  hasDraft: boolean
  hasFoldedUnread: boolean
  hasMessages: boolean
  isActive: boolean
  tooltipPlacement: 'top' | 'left'
}) {
  if (unreadCount > 0) {
    return (
      <span
        aria-hidden="true"
        className="bg-base-content/[0.11] text-base-content [[data-theme='docsplus-dark-hc']_&]:border-base-content/30 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 text-[11px] leading-none font-semibold tabular-nums [[data-theme='docsplus-dark-hc']_&]:border">
        {formatCappedCount(unreadCount)}
      </span>
    )
  }
  if (hasDraft) {
    return (
      <span
        aria-hidden="true"
        className="bg-primary/10 inline-flex items-center rounded px-1.5 py-0.5 text-[10px] leading-none font-medium text-[var(--primary-ink)]">
        Draft
      </span>
    )
  }
  if (hasFoldedUnread) {
    return (
      <span
        className="inline-flex size-4 items-center justify-center"
        data-toc-tip="Unread messages inside"
        data-toc-tip-placement={tooltipPlacement}
        aria-hidden="true">
        <span className="bg-base-content/45 size-1.5 rounded-full" />
      </span>
    )
  }
  if (hasMessages || isActive) {
    return (
      <Icons.chatroom
        aria-hidden
        size={16}
        className={twMerge('shrink-0', isActive ? 'text-current' : 'text-base-content/50')}
      />
    )
  }
  return null
}

/** Desktop Full Chat Mode trail: mounts presence + resolved-channelId draft preview only here. */
function FullChatTocRowTrail({
  headingId,
  unreadCount,
  isActive,
  hasMessages = false,
  hasFoldedUnread = false,
  tooltipPlacement = 'top'
}: Pick<
  TocRowTrailProps,
  'headingId' | 'unreadCount' | 'isActive' | 'hasMessages' | 'hasFoldedUnread' | 'tooltipPlacement'
>) {
  const workspaceId = useStore(selectDocumentId) ?? ''
  const resolvedChannelId = useChatStore((s) => s.channelIdByHeadingId.get(headingId) ?? headingId)
  const presentUsers = usePresentUsers(headingId)
  const draftPreview = useSyncExternalStore(
    subscribeComposerDrafts,
    () => getComposerDraftPreview(workspaceId, resolvedChannelId),
    () => null
  )

  const persistentSignal = renderFullChatSignal({
    unreadCount,
    hasDraft: Boolean(draftPreview),
    hasFoldedUnread,
    hasMessages,
    isActive,
    tooltipPlacement
  })

  const hasPresence = presentUsers.length > 0
  if (!persistentSignal && !hasPresence) return null

  return (
    <span className="toc__trail-overlay toc__trail-overlay--pinned">
      {persistentSignal}
      {hasPresence &&
        (isActive ? (
          <AvatarStack
            maxDisplay={2}
            size="sm"
            surface="well"
            users={presentUsers}
            showActivity
            anchor="right"
            tooltipPlacement="left"
          />
        ) : (
          <>
            <span
              aria-hidden="true"
              className="toc__presence-dot bg-success size-1.5 shrink-0 rounded-full"
            />
            <span className="toc__presence-avatars">
              <AvatarStack
                maxDisplay={2}
                size="sm"
                surface="well"
                users={presentUsers}
                showActivity
                anchor="right"
                tooltipPlacement="left"
              />
            </span>
          </>
        ))}
    </span>
  )
}

/** Standard desktop TOC trail: mounts presence only (zero draft listeners). */
function StandardDesktopTocRowTrail({
  headingId,
  headingTitle,
  unreadCount,
  isActive,
  triggerClassName,
  onChatClick,
  tooltipPlacement = 'top',
  maxAvatars = 4
}: Pick<
  TocRowTrailProps,
  | 'headingId'
  | 'headingTitle'
  | 'unreadCount'
  | 'isActive'
  | 'triggerClassName'
  | 'onChatClick'
  | 'tooltipPlacement'
  | 'maxAvatars'
>) {
  const presentUsers = usePresentUsers(headingId)
  const hasPresence = presentUsers.length > 0
  const isPinned = unreadCount > 0 || hasPresence
  const isHoverOnlyTrigger = unreadCount === 0 && hasPresence
  const chatTip =
    unreadCount > 0 ? `${formatCappedCount(unreadCount)} unread — open chat` : 'Chat room'

  return (
    <span className={twMerge('toc__trail-overlay', isPinned && 'toc__trail-overlay--pinned')}>
      <button
        type="button"
        className={twMerge(
          TOC_DOM.chatTrigger,
          unreadCount > 0
            ? 'flex cursor-pointer items-center justify-center rounded-full transition-transform hover:scale-105'
            : 'rounded-field flex size-7 items-center justify-center',
          isHoverOnlyTrigger && 'toc__chat-trigger--hover',
          triggerClassName
        )}
        data-heading-id={headingId}
        data-toc-tip={chatTip}
        data-toc-tip-placement={tooltipPlacement}
        onClick={onChatClick}
        aria-label={buildChatAriaLabel(headingTitle, unreadCount)}>
        {unreadCount > 0 ? (
          <UnreadBadge count={unreadCount} size="sm" variant="error" />
        ) : (
          <Icons.chatroom
            aria-hidden
            className={twMerge('toc__chat-icon cursor-pointer', isActive && TOC_DOM.chatIconActive)}
            size={18}
          />
        )}
      </button>
      {hasPresence && (
        <AvatarStack
          maxDisplay={maxAvatars}
          size="sm"
          surface="well"
          users={presentUsers}
          showActivity
          anchor="right"
          tooltipPlacement="left"
        />
      )}
    </span>
  )
}

export function TocRowTrail(props: TocRowTrailProps) {
  const { isDesktop, isFullChat } = useTocSurface()

  if (!isDesktop) return <MobileTocRowTrail {...props} />
  if (isFullChat) return <FullChatTocRowTrail {...props} />
  return <StandardDesktopTocRowTrail {...props} />
}
