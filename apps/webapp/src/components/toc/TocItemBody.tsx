import { headingLabel } from '@components/TipTap/placeholders'
import { useModal } from '@components/ui/ModalDrawer'
import type { useDraggable } from '@dnd-kit/core'
import { Icons } from '@icons'
import { useChannelUnread } from '@services/channelUnread'
import { headingChat } from '@services/headingChat'
import { padUrl } from '@services/padUrl'
import { useSectionChanges } from '@services/sectionChanges'
import { useChatStore, useFocusedHeadingStore } from '@stores'
import type { TocItem as TocItemType } from '@types'
import { twMerge } from '@utils/twMerge'
import { memo, type MouseEvent, type ReactNode, useCallback, useMemo } from 'react'

import { tocActions } from './hooks'
import { TOC_CLASSES } from './tocClasses'
import { TocRow } from './TocRow'
import { TocRowTrail } from './TocRowTrail'
import { useTocSurface } from './TocSurfaceContext'
import type { NestedTocNode } from './utils/buildNestedToc'
import { collectDescendantHeadingIds } from './utils/channelNavigation'

// No `attributes`: they announce a keyboard pickup, and the TOC has no keyboard drag.
type TocItemBodyDraggable = Pick<
  ReturnType<typeof useDraggable>,
  'setNodeRef' | 'listeners' | 'isDragging'
>

type TocItemBodyProps = {
  item: TocItemType
  nestedNodes: NestedTocNode<TocItemType>[]
  /** Desktop drag adapter — omitted on mobile. */
  draggable?: TocItemBodyDraggable
  /** False for the Title, locked pad, and Full Chat Mode: the row renders no grip. */
  canDrag?: boolean
  /** Desktop only — recurse through the drag shell. Mobile recurses here. */
  renderChild?: (node: NestedTocNode<TocItemType>) => ReactNode
}

function TocItemBodyComponent({
  item,
  nestedNodes,
  draggable,
  canDrag = false,
  renderChild
}: TocItemBodyProps) {
  const { isDesktop, isFullChat, activeDragId, collapsedDragIds, onToggle } = useTocSurface()
  const isFocused = useFocusedHeadingStore((s) => s.focusedHeadingId === item.id)
  const isActive = useChatStore((state) => state.chatRoom.headingId === item.id)
  const hasSectionChange = useSectionChanges((s) => s.changedTocIds.has(item.id))
  const modal = useModal()

  const hasChildren = nestedNodes.length > 0
  const descendantIds = useMemo(() => collectDescendantHeadingIds(nestedNodes), [nestedNodes])
  const { unreadCount, hasMessages, hasFoldedUnread } = useChannelUnread({
    headingId: item.id,
    descendantIds: isFullChat && hasChildren && !item.open ? descendantIds : undefined,
    includeActivity: isFullChat
  })

  const isDragging = Boolean(draggable?.isDragging)
  const isGhosted =
    isDesktop && (isDragging || (activeDragId !== null && collapsedDragIds.has(item.id)))

  const handleClick = useCallback(
    (e: MouseEvent) => {
      e.preventDefault()
      if (isDesktop && e.shiftKey) {
        headingChat.popOutToFloating(item.id)
        return
      }
      if (isFullChat) {
        const isKeyboard = e.detail === 0
        headingChat.open({
          kind: 'heading',
          headingId: item.id,
          focusComposer: !isKeyboard,
          unfoldAncestors: false,
          syncUrl: 'replace'
        })
        return
      }
      tocActions.navigateToHeading(item.id, { openChat: isDesktop })
      if (!isDesktop) modal?.close?.()
    },
    [item.id, isDesktop, isFullChat, modal]
  )

  const handleToggle = useCallback(
    (e: MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()
      onToggle(item.id)
    },
    [item.id, onToggle]
  )

  const handleChatClick = useCallback(
    (e: MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (isDesktop && e.shiftKey) {
        headingChat.openFloating(item.id)
        return
      }
      headingChat.open({
        kind: 'heading',
        headingId: item.id,
        toggle: true,
        focusComposer: isDesktop
      })
      if (!isDesktop) modal?.close?.()
    },
    [item.id, isDesktop, modal]
  )

  const liClassName = twMerge(
    'toc__item relative w-full',
    !item.open && 'closed',
    isGhosted && 'is-ghosted',
    isDragging && 'is-dragging'
  )

  // WCAG 2.2 SC 2.5.8: desktop fold button is 24x24px (`size-6`) beside whole-row channel clicks.
  const foldSize = isDesktop ? 'size-6' : 'size-11 min-h-11 min-w-11'
  // A desktop leaf has no fold slot, so its title takes the space (ruling update
  // 2026-11-04, #373). A phone leaf keeps its blank 44px slot.
  const fold = hasChildren ? (
    <button
      type="button"
      className={twMerge(
        TOC_CLASSES.foldBtn,
        'inline-flex shrink-0 items-center justify-center',
        foldSize,
        item.open ? 'opened' : 'closed'
      )}
      data-toc-tip={isDesktop ? 'Toggle' : undefined}
      data-toc-tip-placement={isDesktop ? 'top' : undefined}
      onClick={handleToggle}
      aria-expanded={item.open}
      aria-label={item.open ? 'Collapse section' : 'Expand section'}>
      <Icons.chevronRight size={18} className="fill-none stroke-current" aria-hidden />
    </button>
  ) : isDesktop ? null : (
    <span aria-hidden="true" className={twMerge('shrink-0', foldSize)} />
  )

  const leading =
    isDesktop && draggable ? (
      <>
        <span className={TOC_CLASSES.levelBadge}>H{item.level}</span>
        {canDrag && (
          <span className="relative flex shrink-0 items-center self-stretch">
            <button
              type="button"
              className={TOC_CLASSES.dragHandle}
              aria-label="Drag to reorder"
              data-toc-tip="Drag to reorder"
              data-toc-tip-placement="bottom"
              {...draggable.listeners}
              onClick={(e) => e.preventDefault()}>
              <Icons.gripVertical size={16} aria-hidden className="stroke-[1.75]" />
            </button>
          </span>
        )}
        {fold}
      </>
    ) : (
      fold
    )

  const rowTitle = headingLabel({ text: item.textContent, level: item.level })

  // Full Chat 4-tier AA salience ladder (verified >= 4.5:1 across all 7 themes).
  const channelTitleClassName = isFullChat
    ? isActive
      ? 'font-medium'
      : unreadCount > 0 || hasFoldedUnread
        ? 'font-semibold text-base-content'
        : hasMessages
          ? 'font-normal text-base-content'
          : 'font-normal text-base-content/70 group-hover:text-base-content group-focus-within:text-base-content'
    : undefined

  const srSuffix = isFullChat
    ? [
        unreadCount > 0 ? `, ${unreadCount} unread` : '',
        unreadCount === 0 && hasFoldedUnread ? ', unread inside' : '',
        hasSectionChange ? ', changed since you left' : ''
      ].join('') || undefined
    : undefined

  return (
    <li ref={draggable?.setNodeRef} className={liClassName} data-id={item.id}>
      <TocRow
        headingId={item.id}
        title={rowTitle}
        titleClassName={channelTitleClassName}
        titleIsPlaceholder={!item.textContent.trim()}
        isActive={isActive}
        isFocused={isFocused}
        hasSectionChange={hasSectionChange}
        srSuffix={srSuffix}
        onTitleClick={handleClick}
        onRowClick={isFullChat ? handleClick : undefined}
        titleHref={
          isFullChat
            ? padUrl.link({ kind: 'chat', linkId: item.id })
            : padUrl.link({ kind: 'heading', headingId: item.id })
        }
        leading={leading}
        trail={
          <TocRowTrail
            headingId={item.id}
            headingTitle={rowTitle}
            unreadCount={unreadCount}
            isActive={isActive}
            hasMessages={hasMessages}
            hasFoldedUnread={hasFoldedUnread}
            tooltipPlacement="left"
            onChatClick={handleChatClick}
          />
        }
      />

      {hasChildren && (
        <ul className={TOC_CLASSES.children}>
          {nestedNodes.map((node) =>
            isDesktop && renderChild ? (
              renderChild(node)
            ) : (
              <TocItemBody key={node.item.id} item={node.item} nestedNodes={node.nodes} />
            )
          )}
        </ul>
      )}
    </li>
  )
}

export const TocItemBody = memo(TocItemBodyComponent)
