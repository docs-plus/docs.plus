import ToolbarButton from '@components/TipTap/toolbar/ToolbarButton'
import Button from '@components/ui/Button'
import { Icons } from '@icons'
import { useHistoryStore } from '@stores'
import { useShallow } from 'zustand/react/shallow'

import { HistoryCompareStepper } from '../components/HistoryCompareStepper'
import { HistoryToolbarVersionBlock } from '../components/HistoryToolbarVersionBlock'
import { formatCompareRange } from '../helpers'
import { historySession } from '../historySession'
import { useCopyHistoryVersionLink } from '../hooks/useCopyHistoryVersionLink'
import { useGetVersionInfo } from '../hooks/useGetVersionInfo'
import { useVersionRestore } from '../hooks/useVersionRestore'

const ICON_SIZE = 16

const Toolbar = () => {
  const {
    activeHistory,
    historyList,
    compareMode,
    compareBaseItem,
    pendingCompareVersion,
    pendingWatchVersion
  } = useHistoryStore(
    useShallow((s) => ({
      activeHistory: s.active,
      historyList: s.list,
      compareMode: s.compare.active,
      compareBaseItem: s.compare.baseItem,
      pendingCompareVersion: s.compare.pendingBaseVersion,
      pendingWatchVersion: s.pendingWatchVersion
    }))
  )

  const versionInfo = useGetVersionInfo()
  const { requestRestore, restoring, canRestore, allowRestore } = useVersionRestore()
  const activeIndex = activeHistory
    ? historyList.findIndex((item) => item.version === activeHistory.version)
    : -1
  const canCompare =
    pendingWatchVersion == null && activeIndex >= 0 && Boolean(historyList[activeIndex + 1])

  const {
    copy: copyVersionLink,
    copied,
    label: copyLinkLabel
  } = useCopyHistoryVersionLink(versionInfo?.version, versionInfo?.createdAt)
  const compareRange =
    compareMode && compareBaseItem && activeHistory
      ? formatCompareRange(compareBaseItem.createdAt, activeHistory.createdAt)
      : null
  const showCompareBar = compareMode && (compareRange != null || pendingCompareVersion != null)

  return (
    <>
      <header className="border-base-300 bg-base-100 flex h-14 shrink-0 items-center border-b px-3">
        <ToolbarButton
          onClick={() => historySession.exit()}
          aria-label="Back to document"
          tooltip="Back to document"
          tooltipPlacement="right">
          <Icons.back size={ICON_SIZE} aria-hidden />
        </ToolbarButton>
        <div className="ml-auto flex min-w-0 items-center justify-end">
          <HistoryToolbarVersionBlock
            versionInfo={versionInfo}
            onRequestRestore={requestRestore}
            restoring={restoring}
            canRestore={canRestore}
            allowRestore={allowRestore}
          />
        </div>
      </header>

      <div className="tiptap__toolbar border-base-300 bg-base-100 flex min-w-0 flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5">
        <div className="flex items-center gap-0.5">
          <ToolbarButton onClick={() => window.print()} tooltip="Print (⌘+P)" aria-label="Print">
            <Icons.print size={ICON_SIZE} aria-hidden />
          </ToolbarButton>
          {/* Always mounted, so Changes does not move when the list lands. */}
          <ToolbarButton
            onClick={() => void copyVersionLink()}
            disabled={!versionInfo}
            tooltip={copyLinkLabel}
            aria-label={copyLinkLabel}>
            <span className={`swap ${copied ? 'swap-active' : ''}`} aria-hidden>
              <Icons.check size={ICON_SIZE} className="swap-on text-success stroke-[1.75]" />
              <Icons.link size={ICON_SIZE} className="swap-off stroke-[1.75]" />
            </span>
          </ToolbarButton>
          <ToolbarButton
            shape={null}
            className="gap-1 px-2"
            onClick={() => historySession.compare({ kind: 'toggle' })}
            isActive={compareMode}
            aria-pressed={compareMode}
            disabled={!canCompare && !compareMode}
            aria-label={compareMode ? 'Hide changes' : 'Show what changed'}
            tooltip={
              compareMode
                ? 'Hide changes'
                : 'Show what changed between versions (additions, deletions, and formatting edits).'
            }>
            <Icons.splitVertical size={ICON_SIZE} aria-hidden />
            {/* `.is-active` paints text-primary, which is 3.95:1 on its own tint at 12px. */}
            <span className={compareMode ? 'text-[var(--primary-ink)]' : undefined}>Changes</span>
          </ToolbarButton>
        </div>

        {showCompareBar && (
          <div className="text-base-content/60 flex min-w-0 shrink flex-wrap items-center justify-end gap-2 text-sm">
            {compareRange && (
              <span
                className="min-w-0 truncate whitespace-nowrap tabular-nums"
                aria-label={compareRange.ariaLabel}>
                <span className="text-base-content font-medium">{compareRange.fromLabel}</span>
                <span aria-hidden className="text-base-content/50 mx-1.5">
                  →
                </span>
                <span className="text-base-content font-medium">{compareRange.toLabel}</span>
              </span>
            )}
            <HistoryCompareStepper variant="desktop" />
            <Button
              variant="ghost"
              size="xs"
              className="shrink-0"
              onClick={() => historySession.compare({ kind: 'exit' })}
              aria-label="Hide changes"
              tooltip="Hide changes">
              Hide changes
            </Button>
          </div>
        )}
      </div>
    </>
  )
}

export default Toolbar
