import { Icons } from '@components/icons/registry'
import { HighlightedText } from '@components/ui/HighlightedText'
import { twMerge } from '@utils/twMerge'
import { memo, type MouseEvent, type ReactNode } from 'react'

import type { LinkRow, SuggestionRowProps } from '../types'

const ICON_SIZE = 16

const ROW_ICON = {
  heading: Icons.heading,
  document: Icons.fileText,
  bookmark: Icons.bookmark,
  address: Icons.link
}

// Prevent the URL input from losing focus on row click: mousedown blur would
// tear down the desktop popover before onClick fires.
const preventInputBlur = (e: MouseEvent) => e.preventDefault()

/** What tells two rows with one name apart. */
const rowContext = (row: LinkRow): string | undefined => {
  if (row.kind === 'heading') return row.parentTitle && `in ${row.parentTitle}`
  if (row.kind === 'document') return row.badge
  return row.kind === 'bookmark' && row.archived ? 'Archived' : undefined
}

/** `role="option"` (not `<button>`) — listbox children are excluded from Tab; focus stays in the combobox via `aria-activedescendant`. Memoized so URL keystrokes don't re-render every row. */
export const SuggestionRow = memo(function SuggestionRow({
  id,
  index,
  row,
  selected,
  onPick,
  onPointerMove,
  variant
}: SuggestionRowProps): ReactNode {
  const Icon = row.kind === 'more' ? null : ROW_ICON[row.kind]
  const context = rowContext(row)

  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      tabIndex={-1}
      data-testid="hyperlink-suggestion-row"
      data-suggestion-kind={row.kind}
      onMouseMove={onPointerMove ? (event) => onPointerMove(index, event) : undefined}
      onMouseDown={preventInputBlur}
      onClick={() => onPick(row)}
      className={twMerge(
        'hover:bg-base-200 rounded-field flex w-full cursor-pointer items-center gap-2 px-2 text-left text-sm',
        variant === 'mobile' ? 'min-h-12' : 'min-h-9',
        selected && 'bg-base-200'
      )}>
      {Icon && (
        <span className="text-base-content/70 shrink-0" aria-hidden>
          <Icon size={ICON_SIZE} />
        </span>
      )}
      <span className="min-w-0 flex-1 truncate" data-testid="hyperlink-suggestion-title">
        <HighlightedText text={row.title} ranges={row.matchedRanges} />
      </span>
      {context && (
        <span className="text-base-content/70 max-w-2/5 shrink-0 truncate text-xs">{context}</span>
      )}
      {row.kind === 'address' && selected && variant === 'desktop' && (
        <kbd
          className="border-base-300 rounded-field text-base-content/70 shrink-0 border px-1.5 text-xs"
          aria-hidden>
          ↵
        </kbd>
      )}
      {row.kind === 'more' && (
        <Icons.chevronRight
          size={ICON_SIZE}
          className="text-base-content/70 shrink-0"
          aria-hidden
        />
      )}
    </div>
  )
})
