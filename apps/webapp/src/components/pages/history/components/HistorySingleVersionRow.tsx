import type { HistoryItem } from '@types'
import { twMerge } from '@utils/twMerge'
import { memo } from 'react'

import type { HistoryVersionRowOptions } from '../types'
import {
  CopyVersionLinkButton,
  HistoryTimelineDot,
  resolveVersionRowState,
  VersionSummary
} from './HistorySidebarRowParts'

type HistorySingleVersionRowProps = HistoryVersionRowOptions & {
  version: HistoryItem
}

export const HistorySingleVersionRow = memo(function HistorySingleVersionRow({
  version,
  onSelectVersion,
  comparePick = false,
  sectionEditLog = false,
  ...rowOptions
}: HistorySingleVersionRowProps) {
  const { isActive, isLatest, pickBlocked, isSectionEditedDot, exceptionLabel } =
    resolveVersionRowState(version.version, { ...rowOptions, comparePick, sectionEditLog })

  return (
    <div
      className={twMerge(
        'group rounded-box flex min-h-11 items-stretch overflow-hidden border transition-colors duration-150 md:min-h-10',
        isActive
          ? 'border-primary/50 bg-primary/10'
          : 'border-base-300 bg-base-100 hover:border-base-content/20 hover:bg-base-200'
      )}
      data-testid={`history-version-row-${version.version}`}>
      {/* A plain button with an inset ring: the row clips overflow, so a btn outline would not show. */}
      <button
        type="button"
        onClick={() => onSelectVersion(version.version)}
        disabled={pickBlocked}
        aria-current={isActive ? 'true' : undefined}
        aria-label={pickBlocked ? 'This is the version you are viewing' : undefined}
        className={twMerge(
          'rounded-box focus-visible:ring-primary flex min-h-11 min-w-0 flex-1 cursor-pointer items-center justify-start gap-2.5 px-3 py-2.5 text-left focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset disabled:cursor-not-allowed md:min-h-10',
          comparePick && 'disabled:opacity-40'
        )}>
        <HistoryTimelineDot
          active={isActive}
          sectionEdited={isSectionEditedDot}
          className="size-2 shrink-0"
        />
        <VersionSummary
          version={version}
          active={isActive}
          showLatest={isLatest}
          hideCompareMarker={sectionEditLog}
          exceptionLabel={exceptionLabel}
          titleClassName="text-sm"
        />
      </button>
      {!comparePick && (
        <CopyVersionLinkButton
          version={version.version}
          createdAt={version.createdAt}
          isActiveRow={isActive}
          className="rounded-box"
        />
      )}
    </div>
  )
})
