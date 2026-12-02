import AppendHeadingButton from '@components/pages/document/components/AppendHeadingButton'
import { headingLabel } from '@components/TipTap/placeholders'
import { ContextMenu } from '@components/ui/ContextMenu'
import { DndContext, DragOverlay } from '@dnd-kit/core'
import { selectDocumentEditingLocked } from '@hooks/isDocumentEditingLocked'
import { Icons } from '@icons'
import { useAuthStore, useStore } from '@stores'
import { twMerge } from '@utils/twMerge'
import React, { useCallback, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { DropIndicatorPortal } from './dnd/DropIndicatorPortal'
import { noCollisions, restrictToVerticalAxis } from './dnd/utils'
import { useSectionChangesSync, useToc, useTocAutoScroll, useTocDrag } from './hooks'
import { TOC_CLASSES } from './tocClasses'
import { TocContextMenu } from './TocContextMenu'
import { TocDelegatedTooltip } from './TocDelegatedTooltip'
import { TocEmptyState } from './TocEmptyState'
import { TocHeader } from './TocHeader'
import { TocItemDesktop } from './TocItemDesktop'

interface TocDesktopProps {
  className?: string
}

function removeContextMenuActiveClass() {
  document
    .querySelectorAll(`.${TOC_CLASSES.item} > .${TOC_CLASSES.row}.${TOC_CLASSES.contextMenuActive}`)
    .forEach((row) => row.classList.remove(TOC_CLASSES.contextMenuActive))
}

function TocDesktopComponent({ className = '' }: TocDesktopProps) {
  const { items, nested: nestedItems, toggleSection } = useToc()
  const contextMenuRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLUListElement>(null)

  useTocAutoScroll()
  useSectionChangesSync()

  const profileId = useAuthStore((s) => s.profile?.id)
  const locked = useStore((s) => selectDocumentEditingLocked(s.settings, profileId))
  const { state, activeItem, sensors, handlers } = useTocDrag(items, listRef)
  const { activeId, collapsedIds, line, sourceRect } = state
  const descendantCount = collapsedIds.size

  const [contextMenuState, setContextMenuState] = useState<{
    headingId: string | null
    isOpen: boolean
  }>({ headingId: null, isOpen: false })

  const handleBeforeShow = useCallback((target: Element) => {
    const tocItem = target.closest(`.${TOC_CLASSES.item}`)
    if (!tocItem) return null

    removeContextMenuActiveClass()

    const tocId = tocItem.getAttribute('data-id')
    const isOpen = !tocItem.classList.contains('closed')

    setContextMenuState({ headingId: tocId, isOpen })
    tocItem
      .querySelector(`:scope > .${TOC_CLASSES.row}`)
      ?.classList.add(TOC_CLASSES.contextMenuActive)

    return tocItem
  }, [])

  const handleContextMenuClose = useCallback(() => {
    setContextMenuState({ headingId: null, isOpen: false })
    removeContextMenuActiveClass()
  }, [])

  const hasItems = items.length > 0
  const tooltipDisabled = Boolean(activeId) || contextMenuState.isOpen

  const headerItem = (
    <li className={TOC_CLASSES.header}>
      <TocHeader variant="desktop" />
    </li>
  )

  if (!hasItems) {
    return (
      <div className={className} ref={contextMenuRef}>
        <ul className={`${TOC_CLASSES.list} menu w-full p-0`}>{headerItem}</ul>
        <TocEmptyState />
        <TocDelegatedTooltip containerRef={contextMenuRef} disabled={tooltipDisabled} />
      </div>
    )
  }

  return (
    <div className={className} ref={contextMenuRef}>
      <DndContext
        sensors={sensors}
        collisionDetection={noCollisions}
        modifiers={[restrictToVerticalAxis]}
        {...handlers}>
        <ul
          ref={listRef}
          className={twMerge(TOC_CLASSES.list, 'menu w-full p-0', activeId && 'is-dragging')}>
          {headerItem}
          <ContextMenu
            aria-label="Section options"
            parentRef={contextMenuRef}
            onBeforeShow={handleBeforeShow}
            onClose={handleContextMenuClose}>
            <TocContextMenu
              headingId={contextMenuState.headingId}
              isOpen={contextMenuState.isOpen}
              onToggle={toggleSection}
            />
          </ContextMenu>
          {nestedItems.map(({ item, nodes }) => (
            <TocItemDesktop
              key={item.id}
              item={item}
              nestedNodes={nodes}
              onToggle={toggleSection}
              activeId={activeId}
              collapsedIds={collapsedIds}
              locked={locked}
            />
          ))}
        </ul>

        {/* The scroller's fade mask would clip and fade the fixed drag card. */}
        {typeof document !== 'undefined' &&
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
                      className={TOC_CLASSES.dragHandle}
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
                        TOC_CLASSES.link,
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
      {!locked && <AppendHeadingButton className="mt-4" />}
      <TocDelegatedTooltip containerRef={contextMenuRef} disabled={tooltipDisabled} />
    </div>
  )
}

export const TocDesktop = React.memo(TocDesktopComponent)
