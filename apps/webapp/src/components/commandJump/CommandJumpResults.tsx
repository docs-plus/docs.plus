import { DocumentRowAccessIcon } from '@components/settings/components/DocumentRowLabel'
import { ContextMenuRow } from '@components/ui/ContextMenu'
import { HighlightedText } from '@components/ui/HighlightedText'
import { ListGroupLabel } from '@components/ui/ListGroupLabel'
import UnreadBadge from '@components/ui/UnreadBadge'
import { Icons } from '@icons'
import { formatShortcut } from '@utils/shortcuts'
import React, { useRef } from 'react'

import type { CommandJumpResultsProps } from './types'

const preventInputBlur = (event: React.MouseEvent) => event.preventDefault()

function DocumentRowsSkeleton() {
  return (
    <div aria-hidden className="py-1">
      <ListGroupLabel as="div" className="px-3 pt-1 pb-1">
        Documents
      </ListGroupLabel>
      {['w-2/3', 'w-1/2'].map((width) => (
        <div key={width} className="mx-1.5">
          <ContextMenuRow className="cursor-default" icon={<Icons.fileText size={16} />}>
            <span className="flex h-5 items-center">
              <span className={`skeleton h-3.5 ${width}`} />
            </span>
          </ContextMenuRow>
        </div>
      ))}
    </div>
  )
}

export function CommandJumpResults({
  baseId,
  listId,
  sections,
  totalItems,
  docItemCount,
  activeIndex,
  isSearchingDocs,
  emptyStatus,
  loadErrorMessage,
  platform,
  optionId,
  onHoverIndex,
  onPickItem
}: CommandJumpResultsProps) {
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null)
  let runningOffset = 0

  return (
    <>
      {/* One scroll box for the rows and the bones, so loaded Documents land where the bones sat. */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div id={listId} role="listbox" aria-label="Results">
          {sections.map((section) => {
            const offset = runningOffset
            runningOffset += section.items.length
            const headingId = `${baseId}-${section.label.toLowerCase().replace(/\s+/g, '-')}`

            return (
              <div key={section.label} role="group" aria-labelledby={headingId} className="py-1">
                <ListGroupLabel as="div" id={headingId} className="px-3 pt-1 pb-1">
                  {section.label}
                </ListGroupLabel>
                {section.items.map((item, i) => {
                  const index = offset + i
                  const Icon = item.icon
                  const isActive = index === activeIndex
                  const hasUnread = item.unreadCount != null && item.unreadCount > 0
                  const trailing =
                    hasUnread || item.shortcut ? (
                      <span className="flex items-center gap-1.5">
                        {hasUnread && (
                          <UnreadBadge count={item.unreadCount!} size="sm" variant="error" />
                        )}
                        {item.shortcut && (
                          <kbd
                            aria-hidden="true"
                            className="text-base-content/60 bg-base-200 border-base-300 rounded-field border px-1.5 py-0.5 font-mono text-[11px] leading-none">
                            {formatShortcut(item.shortcut, platform)}
                          </kbd>
                        )}
                      </span>
                    ) : undefined

                  return (
                    // A div, not a button: the combobox keeps focus in the input and adds no tab stops.
                    <div
                      key={item.key}
                      id={optionId(index)}
                      role="option"
                      aria-selected={isActive}
                      // Keep focus in the input, so the phone keyboard and the combobox stay put.
                      onMouseDown={preventInputBlur}
                      onMouseMove={(event) => {
                        const prev = lastPointerRef.current
                        if (prev && prev.x === event.clientX && prev.y === event.clientY) return
                        lastPointerRef.current = { x: event.clientX, y: event.clientY }
                        if (!isActive) onHoverIndex(index)
                      }}
                      onClick={() => onPickItem(item)}
                      className="mx-1.5">
                      <ContextMenuRow
                        active={isActive}
                        variant={item.variant}
                        icon={<Icon size={16} aria-hidden />}
                        trailing={trailing}>
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate">
                            <HighlightedText text={item.label} ranges={item.ranges} />
                          </span>
                          {item.favorite && (
                            <Icons.star
                              size={13}
                              className="text-accent fill-accent shrink-0"
                              aria-label="Favorite"
                            />
                          )}
                          <DocumentRowAccessIcon badge={item.accessBadge ?? null} size={13} />
                        </span>
                        {item.subtitle && (
                          <span className="text-base-content/55 block truncate text-xs leading-tight">
                            {item.subtitle}
                          </span>
                        )}
                      </ContextMenuRow>
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>
        {isSearchingDocs && docItemCount === 0 ? (
          <DocumentRowsSkeleton />
        ) : totalItems === 0 ? (
          <p aria-hidden className="text-base-content/60 px-3 py-6 text-center text-sm">
            {emptyStatus}
          </p>
        ) : (
          !isSearchingDocs &&
          loadErrorMessage && (
            <p
              aria-hidden
              className="text-meta text-base-content/60 border-base-300 border-t px-3 py-2 text-center">
              {loadErrorMessage}
            </p>
          )
        )}
      </div>
      <div
        aria-hidden="true"
        className="border-base-300 text-base-content/50 flex shrink-0 items-center justify-between gap-2 border-t px-3 py-1.5 text-[11px]">
        <span>↑↓ Navigate · ↵ Open</span>
        <span className="font-mono"># @ &gt; ? · Esc</span>
      </div>
      <p className="sr-only" aria-live="polite">
        {totalItems === 0
          ? emptyStatus
          : `${totalItems === 1 ? '1 result' : `${totalItems} results`}${!isSearchingDocs && loadErrorMessage ? `. ${loadErrorMessage}` : ''}`}
      </p>
    </>
  )
}
