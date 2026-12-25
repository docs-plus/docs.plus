import { Icons } from '@components/icons/registry'
import { EmptyState } from '@components/ui/EmptyState'
import { horizontalPadBleedClass } from '@utils/sheetBodyPadding'
import { type MouseEvent, type ReactNode, useCallback, useRef } from 'react'

import type { HyperlinkSuggestionsProps, LinkRow } from '../types'
import { SuggestionRow } from './SuggestionRow'

export function HyperlinkSuggestions({
  groups,
  highlightIndex,
  isBookmarksLoading,
  isDocumentsLoading,
  isBookmarksError,
  isDocumentsError,
  onRetryBookmarks,
  onRetryDocuments,
  onPick,
  onRowHover,
  rowIdPrefix,
  variant = 'desktop'
}: HyperlinkSuggestionsProps): ReactNode {
  const lastPointerRef = useRef('')

  // A list that appears or scrolls under a resting pointer picks nothing.
  const handleRowPointerMove = useCallback(
    (index: number, event: MouseEvent) => {
      const at = `${event.clientX},${event.clientY}`
      if (lastPointerRef.current === at) return
      lastPointerRef.current = at
      onRowHover(index)
    },
    [onRowHover]
  )

  const rows = groups.flatMap((group) => group.rows)
  const totalRows = rows.filter((row) => row.kind !== 'more').length
  const hasKind = (kind: LinkRow['kind']) => rows.some((row) => row.kind === kind)
  const anyLoading = isBookmarksLoading || isDocumentsLoading
  const hasLoadError = Boolean(isDocumentsError || isBookmarksError)
  // With no rows, the error's own alert speaks; "no matches" would be false.
  const statusMessage =
    hasLoadError && totalRows === 0 ? '' : suggestionStatusMessage(anyLoading, totalRows)

  let offset = 0
  const sections = groups.map((group) => {
    const start = offset
    offset += group.rows.length
    const options = group.rows.map((row, i) => (
      <SuggestionRow
        key={`${row.kind}-${row.id}`}
        id={`${rowIdPrefix}-row-${start + i}`}
        index={start + i}
        row={row}
        variant={variant}
        selected={highlightIndex === start + i}
        onPick={onPick}
        onPointerMove={handleRowPointerMove}
      />
    ))
    if (!group.label) return options
    return (
      <Section key={group.label} label={group.label}>
        {options}
      </Section>
    )
  })

  return (
    <div
      data-testid="hyperlink-suggestions"
      className={variant === 'mobile' ? horizontalPadBleedClass(2) : undefined}>
      <div role="status" aria-live="polite" className="sr-only">
        {statusMessage}
      </div>

      {/* The sheet body scrolls on a phone, so only the desktop list caps its height. */}
      <div className={variant === 'mobile' ? undefined : 'max-h-72 overflow-y-auto'}>
        <div role="listbox" id={`${rowIdPrefix}-listbox`} aria-label="Link suggestions">
          {sections}

          {!anyLoading && !hasLoadError && totalRows === 0 && (
            <div className="text-base-content/60 px-2 py-3 text-sm">
              No matches. Paste a full link.
            </div>
          )}
        </div>

        {isDocumentsLoading && !hasKind('document') && (
          <SuggestionsSkeleton
            label="Documents"
            icon={<Icons.fileText size={16} className="text-base-content/70 shrink-0" />}
          />
        )}

        {isBookmarksLoading && !hasKind('bookmark') && (
          <SuggestionsSkeleton
            label="Bookmarks"
            icon={<Icons.bookmark size={16} className="text-base-content/70 shrink-0" />}
          />
        )}
      </div>

      {/* Outside the scroll box, so a failed load is never below the fold. */}

      {isDocumentsError && (
        <LoadError title="Could not load documents." onRetry={onRetryDocuments} />
      )}

      {isBookmarksError && (
        <LoadError title="Could not load bookmarks." onRetry={onRetryBookmarks} />
      )}
    </div>
  )
}

function LoadError({ title, onRetry }: { title: string; onRetry?: () => void }): ReactNode {
  return (
    // Keep focus in the URL field, so Try again does not end the typing session.
    <div onMouseDown={(event) => event.preventDefault()}>
      <EmptyState
        layout="inline"
        tone="error"
        title={title}
        onRetry={onRetry}
        className="flex-row items-center justify-between px-2 py-1"
      />
    </div>
  )
}

function suggestionStatusMessage(isLoading: boolean, totalRows: number): string {
  if (totalRows === 0) {
    return isLoading ? 'Loading suggestions' : 'No matching suggestions'
  }
  const countLabel = `${totalRows} ${totalRows === 1 ? 'suggestion' : 'suggestions'}`
  return isLoading ? `${countLabel}, loading more` : countLabel
}

/**
 * Sits after the listbox, which may own only options and groups. Headings come from the
 * editor at once, while Documents and Bookmarks may still be loading asynchronously.
 */
function SuggestionsSkeleton({ label, icon }: { label: string; icon: ReactNode }): ReactNode {
  return (
    <div aria-hidden data-testid={`hyperlink-suggestions-skeleton-${label.toLowerCase()}`}>
      <Section label={label}>
        {['w-2/3', 'w-1/2'].map((width) => (
          <div key={width} className="flex min-h-9 items-center gap-2 px-2">
            {icon}
            <div className="flex h-5 flex-1 items-center">
              <div className={`skeleton h-3.5 ${width}`} />
            </div>
          </div>
        ))}
      </Section>
    </div>
  )
}

function Section({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <div role="group" aria-label={label}>
      <div className="text-base-content/70 text-meta px-2 pt-2 pb-1 font-semibold" aria-hidden>
        {label}
      </div>
      {children}
    </div>
  )
}
