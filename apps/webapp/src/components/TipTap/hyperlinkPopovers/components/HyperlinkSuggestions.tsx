import { Icons } from '@components/icons/registry'
import { horizontalPadBleedClass, sheetBodyBleedClassName } from '@utils/sheetBodyPadding'
import type { ReactNode } from 'react'

import type { HyperlinkSuggestionsProps, HyperlinkVariant, Suggestion } from '../types'
import { SuggestionRow } from './SuggestionRow'

const SHELL_LAYOUT: Record<
  HyperlinkVariant,
  {
    listPad: string
    sectionPad: string
    rowPad: string
    rowInsetPx: number
    expanderClass: string
    panelClass: string | undefined
    /** Full-bleed against parent horizontal pad (see {@link sheetBodyPadClassName} in sheetBodyPadding). */
    bleedClass: string
  }
> = {
  desktop: {
    listPad: 'px-2',
    sectionPad: 'px-2 py-1',
    rowPad: 'px-2',
    rowInsetPx: 8,
    expanderClass:
      'border-base-300 hover:bg-base-200 text-base-content/70 -mb-2 flex w-full items-center justify-between rounded-b-field border-t px-3 py-2 text-sm transition-colors',
    panelClass: undefined,
    bleedClass: horizontalPadBleedClass(2)
  },
  mobile: {
    listPad: 'px-4',
    sectionPad: 'px-4 py-1',
    rowPad: 'px-4',
    rowInsetPx: 16,
    expanderClass:
      'border-base-300 hover:bg-base-200 text-base-content/70 flex w-full items-center justify-between border-t px-4 py-2.5 text-sm transition-colors',
    panelClass: 'border-base-300 border-t pt-2',
    bleedClass: sheetBodyBleedClassName
  }
}

export function HyperlinkSuggestions({
  panel,
  headings,
  documents,
  bookmarks,
  highlightIndex,
  isLoading,
  isBookmarksLoading,
  isDocumentsLoading,
  onPick,
  onExpand,
  onBack,
  onRowHover,
  rowIdPrefix,
  variant = 'desktop'
}: HyperlinkSuggestionsProps): ReactNode {
  const layout = SHELL_LAYOUT[variant]

  if (panel === 'collapsed') {
    return (
      <div className={layout.bleedClass}>
        <button
          type="button"
          onClick={onExpand}
          data-testid="hyperlink-suggestions-expand"
          className={layout.expanderClass}>
          <span>Browse headings, docs &amp; bookmarks</span>
          <Icons.chevronRight size={16} className="opacity-60" aria-hidden />
        </button>
      </div>
    )
  }

  const bookmarksLoading = isBookmarksLoading ?? isLoading
  const documentsLoading = isDocumentsLoading ?? false
  const anyLoading = isLoading || bookmarksLoading || documentsLoading
  const totalRows = headings.length + documents.length + bookmarks.length
  const statusMessage = suggestionStatusMessage(anyLoading, totalRows)

  const renderSection = (
    label: string,
    items: ReadonlyArray<Suggestion>,
    indexOffset: number,
    keyPrefix: string
  ) => {
    if (items.length === 0) return null
    return (
      <Section label={label} labelClassName={layout.sectionPad}>
        {items.map((suggestion, i) => {
          const flatIndex = indexOffset + i
          return (
            <SuggestionRow
              key={`${keyPrefix}-${suggestion.id}`}
              id={`${rowIdPrefix}-row-${flatIndex}`}
              index={flatIndex}
              rowPadClass={layout.rowPad}
              rowInsetPx={layout.rowInsetPx}
              suggestion={suggestion}
              selected={highlightIndex === flatIndex}
              onPick={onPick}
              onHover={onRowHover}
            />
          )
        })}
      </Section>
    )
  }

  return (
    <div className={layout.bleedClass}>
      <div data-testid="hyperlink-suggestions" className={layout.panelClass}>
        {panel === 'searching' && onBack && (
          <button
            type="button"
            onClick={onBack}
            data-testid="hyperlink-suggestions-back"
            className="text-base-content/70 hover:bg-base-200 rounded-field text-meta mb-1 flex items-center gap-1 px-2 py-1.5 transition-colors">
            <Icons.chevronLeft size={16} aria-hidden />
            <span>Back</span>
          </button>
        )}

        <div role="status" aria-live="polite" className="sr-only">
          {statusMessage}
        </div>

        {/* One scroll box for the rows and loading skeletons so loaded rows land smoothly. */}
        <div className="max-h-72 overflow-y-auto">
          <div role="listbox" id={`${rowIdPrefix}-listbox`} aria-label="Link suggestions">
            {renderSection('Headings', headings, 0, 'h')}
            {renderSection('Documents', documents, headings.length, 'd')}
            {renderSection('Bookmarks', bookmarks, headings.length + documents.length, 'b')}

            {!anyLoading && totalRows === 0 && (
              <div className={`text-base-content/60 py-3 text-sm ${layout.listPad}`}>
                No matches. Try a shorter or different query.
              </div>
            )}
          </div>

          {documentsLoading && documents.length === 0 && (
            <SuggestionsSkeleton
              label="Documents"
              icon={<Icons.fileText size={16} className="text-base-content/70 shrink-0" />}
              sectionPad={layout.sectionPad}
              rowPad={layout.rowPad}
            />
          )}

          {bookmarksLoading && bookmarks.length === 0 && (
            <SuggestionsSkeleton
              label="Bookmarks"
              icon={<Icons.bookmark size={16} className="text-base-content/70 shrink-0" />}
              sectionPad={layout.sectionPad}
              rowPad={layout.rowPad}
            />
          )}
        </div>
      </div>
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
function SuggestionsSkeleton({
  label,
  icon,
  sectionPad,
  rowPad
}: {
  label: string
  icon: ReactNode
  sectionPad: string
  rowPad: string
}): ReactNode {
  return (
    <div aria-hidden data-testid={`hyperlink-suggestions-skeleton-${label.toLowerCase()}`}>
      <Section label={label} labelClassName={sectionPad}>
        {['w-2/3', 'w-1/2'].map((width) => (
          <div key={width} className={`flex min-h-11 items-center gap-2 py-2 ${rowPad}`}>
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

function Section({
  label,
  labelClassName,
  children
}: {
  label: string
  labelClassName: string
  children: ReactNode
}): ReactNode {
  return (
    <div role="group" aria-label={label} className="mb-1">
      <div className={`text-base-content/70 text-meta font-semibold ${labelClassName}`} aria-hidden>
        {label}
      </div>
      {children}
    </div>
  )
}
