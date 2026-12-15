import AppendHeadingButton from '@components/pages/document/components/AppendHeadingButton'
import { headingLabel } from '@components/TipTap/placeholders'
import { ContextMenu } from '@components/ui/ContextMenu'
import { DndContext, DragOverlay } from '@dnd-kit/core'
import { Icons } from '@icons'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { selectDesktopEditorEditable } from '@services/desktopReadingMode'
import { headingChat } from '@services/headingChat'
import {
  selectDockedHeadingId,
  selectDocumentId,
  useAuthStore,
  useChatStore,
  useChatWindowsStore,
  useStore
} from '@stores'
import type { TocItem as TocItemType } from '@types'
import { selectCallerUserId } from '@utils/documentAccessPolicy'
import { twMerge } from '@utils/twMerge'
import { resolveHeadingUnreadCount } from '@utils/unreadDisplay'
import React, { useCallback, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { DropIndicatorPortal } from './dnd/DropIndicatorPortal'
import { noCollisions, restrictToVerticalAxis } from './dnd/utils'
import { useToc, useTocAutoScroll, useTocDrag } from './hooks'
import { TocContextMenu } from './TocContextMenu'
import { TocDelegatedTooltip } from './TocDelegatedTooltip'
import { TOC_DOM } from './tocDom'
import { TocEmptyState } from './TocEmptyState'
import { TocHeader } from './TocHeader'
import { TocItemDesktop } from './TocItemDesktop'
import { TocSurfaceProvider } from './TocSurfaceContext'
import { findNextUnreadChannelId } from './utils/channelNavigation'
import { isTocMoveOffline } from './utils/tocMove'

interface TocDesktopProps {
  className?: string
}

/**
 * Full Chat Mode `"Channels"` section header with right-aligned `Next unread (N)` triage action.
 * Isolated leaf subscribing only to `unreadRevision` + active heading id.
 */
const FullChannelsTitleRow = React.memo(function FullChannelsTitleRow({
  items
}: {
  items: readonly TocItemType[]
}) {
  const workspaceId = useStore(selectDocumentId)
  const unreadRevision = useChatStore((state) => state.unreadRevision)
  const activeHeadingId = useChatWindowsStore(selectDockedHeadingId)

  const otherUnreadCount = useMemo(() => {
    void unreadRevision
    const state = useChatStore.getState()
    let count = 0
    if (
      workspaceId &&
      workspaceId !== activeHeadingId &&
      resolveHeadingUnreadCount(workspaceId, state) > 0
    ) {
      count++
    }
    for (const item of items) {
      if (item.id === activeHeadingId || item.id === workspaceId) continue
      if (resolveHeadingUnreadCount(item.id, state) > 0) count++
    }
    return count
  }, [activeHeadingId, items, unreadRevision, workspaceId])

  const handleNextUnread = useCallback(() => {
    const editor = useStore.getState().settings.editor.instance
    if (!editor || editor.isDestroyed) return
    const chat = useChatStore.getState()
    const nextId = findNextUnreadChannelId(
      editor.state.doc,
      workspaceId,
      selectDockedHeadingId(useChatWindowsStore.getState()),
      1,
      chat
    )
    if (nextId) {
      headingChat.open({
        kind: 'heading',
        headingId: nextId,
        focusComposer: false,
        unfoldAncestors: true,
        syncUrl: 'replace'
      })
    }
  }, [workspaceId])

  return (
    <li
      role="presentation"
      className="menu-title text-base-content/60 flex flex-row items-center justify-between gap-2 px-3 pt-2.5 pb-1 text-xs font-medium normal-case">
      <span>Sections</span>
      {otherUnreadCount > 0 && (
        <button
          type="button"
          data-full-chat-only="true"
          onClick={handleNextUnread}
          className="text-meta rounded-field focus-visible:ring-primary cursor-pointer border-0 bg-transparent p-0 font-medium tracking-normal text-[var(--primary-ink)] normal-case hover:underline focus-visible:ring-2 focus-visible:outline-none">
          Next unread ({otherUnreadCount})
        </button>
      )}
    </li>
  )
})

function TocDesktopComponent({ className = '' }: TocDesktopProps) {
  const { items, nested: nestedItems, toggleSection } = useToc()
  const contextMenuRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLUListElement>(null)

  useTocAutoScroll()

  const profileId = useAuthStore(selectCallerUserId)
  const workspaceId = useStore(selectDocumentId)
  const canEdit = useStore((s) => selectDesktopEditorEditable(s.settings, profileId))
  const isOffline = useStore((s) => isTocMoveOffline(s.settings.providerStatus))
  const dragLocked = !canEdit || isOffline
  const isFullChat = useDesktopPadGeometry((g) => g.effectiveLayout === 'full')
  const { state, activeItem, sensors, handlers } = useTocDrag(items, listRef)
  const { activeId, collapsedIds, line, sourceRect } = state
  const descendantCount = collapsedIds.size

  const [contextMenuTarget, setContextMenuTarget] = useState<{
    headingId: string
    isWorkspaceRoot: boolean
  } | null>(null)

  const handleBeforeShow = useCallback(
    (target: Element) => {
      const tocItem = target.closest(`.${TOC_DOM.item}`)
      if (tocItem) {
        const tocId = tocItem.getAttribute('data-id')
        if (!tocId) return null
        setContextMenuTarget({ headingId: tocId, isWorkspaceRoot: false })
        return tocItem
      }

      if (isFullChat && workspaceId) {
        const headerEl = target.closest(`.${TOC_DOM.header}`)
        if (headerEl) {
          setContextMenuTarget({ headingId: workspaceId, isWorkspaceRoot: true })
          return headerEl
        }
      }

      return null
    },
    [isFullChat, workspaceId]
  )

  const handleContextMenuClose = useCallback(() => {
    setContextMenuTarget(null)
  }, [])

  const contextMenuIndex =
    contextMenuTarget && !contextMenuTarget.isWorkspaceRoot
      ? items.findIndex((item) => item.id === contextMenuTarget.headingId)
      : -1
  const contextMenuItem = contextMenuIndex >= 0 ? items[contextMenuIndex] : null
  const contextMenuIsOpen = contextMenuItem ? contextMenuItem.open : true
  const contextMenuHasChildren =
    contextMenuIndex >= 0 &&
    contextMenuIndex + 1 < items.length &&
    items[contextMenuIndex + 1].level > items[contextMenuIndex].level

  const hasItems = items.length > 0
  const activeContextMenuId = contextMenuTarget?.headingId ?? null
  const tooltipDisabled = Boolean(activeId) || Boolean(activeContextMenuId)

  return (
    <div className={className} ref={contextMenuRef}>
      <DndContext
        sensors={sensors}
        collisionDetection={noCollisions}
        modifiers={[restrictToVerticalAxis]}
        {...handlers}>
        <TocSurfaceProvider
          density="desktop"
          isFullChat={isFullChat}
          dragLocked={dragLocked}
          activeDragId={activeId}
          collapsedDragIds={collapsedIds}
          activeContextMenuId={activeContextMenuId}
          onToggle={toggleSection}>
          <ul
            ref={listRef}
            data-toc-mode={isFullChat ? 'channels' : 'toc'}
            className={twMerge(TOC_DOM.list, 'menu w-full p-0', activeId && 'is-dragging')}>
            <li className={TOC_DOM.header}>
              <TocHeader />
            </li>
            {hasItems && isFullChat && <FullChannelsTitleRow items={items} />}
            {nestedItems.map(({ item, nodes }) => (
              <TocItemDesktop key={item.id} item={item} nestedNodes={nodes} />
            ))}
          </ul>
          <ContextMenu
            aria-label={isFullChat ? 'Channel options' : 'Section options'}
            parentRef={contextMenuRef}
            onBeforeShow={handleBeforeShow}
            onClose={handleContextMenuClose}>
            <TocContextMenu
              headingId={activeContextMenuId}
              isOpen={contextMenuIsOpen}
              isWorkspaceRoot={contextMenuTarget?.isWorkspaceRoot ?? false}
              hasChildren={contextMenuHasChildren}
            />
          </ContextMenu>
        </TocSurfaceProvider>

        {/* The scroller's fade mask would clip and fade the fixed drag card. */}
        {hasItems &&
          typeof document !== 'undefined' &&
          createPortal(
            <DragOverlay dropAnimation={null} zIndex={60}>
              {activeItem && (
                <div className="toc-drag-wrapper">
                  <div
                    className="toc-drag-card"
                    style={
                      sourceRect
                        ? { width: sourceRect.width, minHeight: sourceRect.height, height: 'auto' }
                        : undefined
                    }>
                    <span
                      className={TOC_DOM.dragHandle}
                      aria-hidden="true"
                      style={
                        sourceRect
                          ? {
                              // Offsets are from the card's padding box, inside its 1px border.
                              left: sourceRect.gripX - 1,
                              top: sourceRect.gripY - 1,
                              width: sourceRect.gripW,
                              minWidth: sourceRect.gripW,
                              height: sourceRect.gripH,
                              transform: 'none'
                            }
                          : undefined
                      }>
                      <Icons.gripVertical size={16} className="stroke-[1.75]" />
                    </span>
                    {descendantCount > 0 && <Icons.listTree className="toc-tree-icon" size={14} />}
                    <span
                      className={twMerge(
                        TOC_DOM.link,
                        'wrap-anywhere',
                        // `!`: `.toc-drag-card .toc__link` sets its own colour, unlayered.
                        !activeItem.textContent.trim() && 'text-[var(--pad-placeholder-ink)]!'
                      )}>
                      {headingLabel({ text: activeItem.textContent, level: activeItem.level })}
                    </span>
                    {descendantCount > 0 && (
                      <span className="toc-descendant-badge">+{descendantCount}</span>
                    )}
                    {descendantCount > 0 && (
                      <div
                        className="toc-stack-indicator"
                        data-count={Math.min(descendantCount, 3)}
                      />
                    )}
                  </div>
                </div>
              )}
            </DragOverlay>,
            document.body
          )}

        {activeId && line && (
          <DropIndicatorPortal indicatorY={line.y} left={line.left} width={line.width} />
        )}
      </DndContext>
      {!hasItems && !isFullChat && <TocEmptyState />}
      {hasItems && canEdit && !isFullChat && <AppendHeadingButton className="mt-4" />}
      <TocDelegatedTooltip containerRef={contextMenuRef} disabled={tooltipDisabled} />
    </div>
  )
}

export const TocDesktop = React.memo(TocDesktopComponent)
