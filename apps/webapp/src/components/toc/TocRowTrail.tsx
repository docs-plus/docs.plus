import { AvatarStack } from '@components/ui/AvatarStack'
import UnreadBadge from '@components/ui/UnreadBadge'
import { getComposerDraftPreview, subscribeComposerDrafts } from '@db/messageComposerDB'
import { usePresentUsers } from '@hooks/usePresentUsers'
import { Icons } from '@icons'
import { selectDocumentId, useStore } from '@stores'
import { formatCappedCount } from '@utils/formatCappedCount'
import { twMerge } from '@utils/twMerge'
import { type MouseEvent, useSyncExternalStore } from 'react'

import { TOC_CLASSES } from './tocClasses'
import { useTocSurface } from './TocSurfaceContext'

type TocRowTrailProps = {
  headingId: string
  /** Section heading or document title so each chat trigger has a distinct accessible name. */
  headingTitle?: string
  unreadCount: number
  /** True when the unread channel contains a direct `@mention` (reserves solid error badge). */
  hasMention?: boolean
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

export function TocRowTrail({
  headingId,
  headingTitle,
  unreadCount,
  hasMention = false,
  isActive,
  hasMessages = false,
  hasFoldedUnread = false,
  triggerClassName,
  onChatClick,
  tooltipPlacement = 'top',
  maxAvatars = 4
}: TocRowTrailProps) {
  const { isDesktop, isFullChat } = useTocSurface()
  const workspaceId = useStore(selectDocumentId) ?? ''
  const presentUsers = usePresentUsers(isDesktop ? headingId : '')
  const draftPreview = useSyncExternalStore(
    subscribeComposerDrafts,
    () => (isFullChat ? getComposerDraftPreview(workspaceId, headingId) : null),
    () => null
  )
  const hasDraft = Boolean(draftPreview)
  const trimmedTitle = headingTitle?.trim()
  const chatAriaLabel = trimmedTitle
    ? unreadCount > 0
      ? `Open chat for ${trimmedTitle}, ${unreadCount} unread`
      : `Open chat for ${trimmedTitle}`
    : unreadCount > 0
      ? `${unreadCount} unread — open chat`
      : 'Open chat'

  return (
    <span className="relative flex shrink-0 items-center gap-1.5">
      {isFullChat ? (
        unreadCount > 0 ? (
          hasMention ? (
            <UnreadBadge count={unreadCount} size="sm" variant="error" aria-hidden="true" />
          ) : (
            <span
              aria-hidden="true"
              className="bg-base-content/[0.11] text-base-content [[data-theme='docsplus-dark-hc']_&]:border-base-content/30 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 text-[11px] leading-none font-semibold tabular-nums [[data-theme='docsplus-dark-hc']_&]:border">
              {formatCappedCount(unreadCount)}
            </span>
          )
        ) : hasDraft ? (
          <span
            aria-hidden="true"
            className="bg-primary/10 inline-flex items-center rounded px-1.5 py-0.5 text-[10px] leading-none font-medium text-[var(--primary-ink)]">
            Draft
          </span>
        ) : hasFoldedUnread ? (
          <span
            className="inline-flex size-4 items-center justify-center"
            data-toc-tip="Unread messages inside"
            data-toc-tip-placement={tooltipPlacement}
            aria-hidden="true">
            <span className="bg-base-content/45 size-1.5 rounded-full" />
          </span>
        ) : hasMessages || isActive ? (
          <Icons.chatroom
            aria-hidden
            size={16}
            className={twMerge('shrink-0', isActive ? 'text-current' : 'text-base-content/50')}
          />
        ) : null
      ) : (
        <button
          type="button"
          className={twMerge(
            TOC_CLASSES.chatTrigger,
            'flex items-center justify-center',
            isDesktop ? unreadCount <= 0 && 'size-6' : 'min-h-11 min-w-11',
            triggerClassName
          )}
          data-heading-id={headingId}
          data-toc-tip={isDesktop ? 'Chat room' : undefined}
          data-toc-tip-placement={isDesktop ? tooltipPlacement : undefined}
          onClick={onChatClick}
          aria-label={chatAriaLabel}>
          {unreadCount > 0 ? (
            <UnreadBadge count={unreadCount} size="sm" variant="error" />
          ) : (
            <Icons.chatroom
              aria-hidden
              className={twMerge(
                TOC_CLASSES.chatIcon,
                isDesktop && 'cursor-pointer',
                isActive && TOC_CLASSES.chatIconActive
              )}
              size={20}
            />
          )}
        </button>
      )}
      {/* In Full Chat Mode: quiet 6px emerald presence dot at rest, revealing up to 2 (+N)
          avatars on hover/focus/active so rows obey max-1-signal-at-rest. */}
      {isDesktop &&
        presentUsers.length > 0 &&
        (isFullChat ? (
          <>
            {!isActive && (
              <span
                aria-hidden="true"
                className="bg-success size-1.5 shrink-0 rounded-full group-focus-within:hidden group-hover:hidden"
              />
            )}
            <span
              className={twMerge(
                isActive
                  ? 'inline-flex'
                  : 'hidden group-focus-within:inline-flex group-hover:inline-flex'
              )}>
              <AvatarStack
                className="translate-x-2"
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
        ) : (
          <AvatarStack
            className="translate-x-3"
            maxDisplay={maxAvatars}
            size="sm"
            surface="well"
            users={presentUsers}
            showActivity
            anchor="right"
            tooltipPlacement="left"
          />
        ))}
    </span>
  )
}
