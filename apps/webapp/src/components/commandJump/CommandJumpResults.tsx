import { DocumentRowAccessIcon } from '@components/settings/components/DocumentRowLabel'
import { ContextMenuRow } from '@components/ui/ContextMenu'
import { HighlightedText } from '@components/ui/HighlightedText'
import { ListGroupLabel } from '@components/ui/ListGroupLabel'
import UnreadBadge from '@components/ui/UnreadBadge'
import { Icons } from '@icons'
import { sheetSafeAreaPadClassName } from '@utils/sheetBodyPadding'
import { formatShortcut } from '@utils/shortcuts'
import { twMerge } from '@utils/twMerge'
import React, { Fragment, useRef } from 'react'

import type { CommandJumpResultsProps, JumpItem, JumpSection } from './types'

const preventInputBlur = (event: React.MouseEvent) => event.preventDefault()

function DocumentRowsSkeleton({ rowClassName }: { rowClassName?: string }) {
  return (
    <div aria-hidden className="py-1">
      <ListGroupLabel as="div" className="px-3 pt-1 pb-1">
        Documents
      </ListGroupLabel>
      {['w-2/3', 'w-1/2'].map((width) => (
        <div key={width} className="mx-1.5">
          <ContextMenuRow
            className={twMerge('cursor-default', rowClassName)}
            icon={<Icons.fileText size={16} />}>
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
  variant,
  sections,
  resultCount,
  activeIndex,
  message,
  emptyStatus,
  loadErrorMessage,
  hasText,
  hasScope,
  platform,
  optionId,
  onHoverIndex,
  onPickItem
}: CommandJumpResultsProps) {
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null)
  const isSheet = variant === 'sheet'
  const rowClassName = isSheet ? 'min-h-12' : undefined
  const messageLine = message && (
    <p aria-hidden className="text-base-content/60 px-3 py-3 text-sm [overflow-wrap:anywhere]">
      {message}
    </p>
  )
  const hasActions = sections.some((section) => section.id === 'actions')
  let runningOffset = 0

  const renderRow = (section: JumpSection, item: JumpItem, index: number) => {
    const Icon = item.icon
    const isActive = index === activeIndex
    const hasUnread = item.unreadCount != null && item.unreadCount > 0
    const context =
      section.id === 'recent' || section.id === 'top' ? (item.subtitle ?? item.kind) : item.subtitle
    const shortcut = isSheet ? undefined : item.shortcut
    const trailing = item.expands ? (
      <Icons.chevronRight size={14} className="text-base-content/60" aria-hidden />
    ) : hasUnread || shortcut ? (
      <span className="flex items-center gap-1.5">
        {hasUnread && <UnreadBadge count={item.unreadCount!} size="sm" variant="error" />}
        {shortcut && (
          <kbd
            aria-hidden="true"
            className="text-base-content/60 bg-base-200 border-base-300 rounded-field border px-1.5 py-0.5 font-mono text-[11px] leading-none">
            {formatShortcut(shortcut, platform)}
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
          className={rowClassName}
          // A row with no glyph keeps the icon column, so labels stay in line.
          icon={Icon ? <Icon size={16} aria-hidden /> : <span className="block size-4" />}
          trailing={trailing}>
          <span className="flex min-w-0 items-center gap-3">
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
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
            {context && (
              <span className="text-base-content/60 max-w-[45%] shrink-0 truncate text-xs font-normal">
                {context}
              </span>
            )}
          </span>
        </ContextMenuRow>
      </div>
    )
  }

  return (
    <>
      {/* One scroll box for the rows and the bones, so loaded Documents land where the bones sat. */}
      <div
        className={twMerge(
          'min-h-0 flex-1 overflow-y-auto overscroll-contain',
          isSheet && sheetSafeAreaPadClassName
        )}>
        <div id={listId} role="listbox" aria-label="Results">
          {sections.map((section) => {
            const offset = runningOffset
            runningOffset += section.items.length
            if (section.pending) {
              return <DocumentRowsSkeleton key={section.id} rowClassName={rowClassName} />
            }
            const headingId = `${baseId}-${section.id}`
            // Exit rows lead the list on their own, so their group has a name but no title.
            const isExit = section.id === 'exit'

            return (
              <Fragment key={section.id}>
                {section.id === 'actions' && messageLine}
                <div
                  role="group"
                  aria-label={isExit ? section.label : undefined}
                  aria-labelledby={isExit ? undefined : headingId}
                  className="py-1">
                  {!isExit && (
                    <div className="flex items-baseline justify-between gap-2 px-3 pt-1 pb-1">
                      <ListGroupLabel as="div" id={headingId}>
                        {section.label}
                      </ListGroupLabel>
                      {section.hint && (
                        <span aria-hidden className="text-base-content/60 text-xs">
                          {section.hint}
                        </span>
                      )}
                    </div>
                  )}
                  {section.note && (
                    <div
                      role="option"
                      aria-disabled="true"
                      aria-selected={false}
                      className="mx-1.5">
                      <ContextMenuRow
                        disabled
                        className={rowClassName}
                        icon={<Icons.fileText size={16} aria-hidden />}>
                        {section.note}
                      </ContextMenuRow>
                    </div>
                  )}
                  {section.items.map((item, i) => renderRow(section, item, offset + i))}
                </div>
              </Fragment>
            )
          })}
        </div>
        {!hasActions && messageLine}
      </div>
      {!isSheet && (
        <div
          aria-hidden="true"
          className="border-base-300 text-base-content/60 flex shrink-0 items-center justify-between gap-2 border-t px-3 py-1.5 text-[11px]">
          <span>↑↓ Move · ↵ Select · Esc {hasText || hasScope ? 'Clear' : 'Close'}</span>
          {hasScope
            ? !hasText && <span>⌫ Remove the chip</span>
            : !hasText && (
                <span className="flex gap-2">
                  <span># Headings</span>
                  <span>@ Channels</span>
                  <span>&gt; Commands</span>
                  <span>? Filter</span>
                </span>
              )}
        </div>
      )}
      <p className="sr-only" aria-live="polite">
        {resultCount === 0
          ? emptyStatus
          : [message, resultCount === 1 ? '1 result.' : `${resultCount} results.`, loadErrorMessage]
              .filter(Boolean)
              .join(' ')}
      </p>
    </>
  )
}
