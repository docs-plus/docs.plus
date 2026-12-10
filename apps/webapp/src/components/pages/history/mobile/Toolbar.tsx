import ToolbarButton from '@components/TipTap/toolbar/ToolbarButton'
import Button from '@components/ui/Button'
import { ModalDrawerOpener } from '@components/ui/ModalDrawer'
import { Icons } from '@icons'
import { useHistoryStore, useSheetStore } from '@stores'
import { useShallow } from 'zustand/react/shallow'

import { HistoryCompareStepper } from '../components/HistoryCompareStepper'
import { CompareRangeText } from '../components/HistoryToolbarVersionBlock'
import { formatCompareRange, formatRestoreActionCopy, HISTORY_CHANGES_TOOLTIP } from '../helpers'
import { historySession } from '../historySession'
import { useCopyHistoryVersionLink } from '../hooks/useCopyHistoryVersionLink'
import { useGetVersionInfo } from '../hooks/useGetVersionInfo'
import { useVersionRestore } from '../hooks/useVersionRestore'

const ICON_SIZE = 20

const Toolbar = ({ onOpenCompareSheet }: { onOpenCompareSheet: () => void }) => {
  const {
    activeHistory,
    hasMultipleVersions,
    loadingHistory,
    compareMode,
    compareBaseItem,
    pendingCompareVersion,
    pendingWatchVersion,
    isSectionScoped
  } = useHistoryStore(
    useShallow((s) => ({
      activeHistory: s.active,
      hasMultipleVersions: s.list.length > 1,
      loadingHistory: s.loading,
      compareMode: s.compare.active,
      compareBaseItem: s.compare.baseItem,
      pendingCompareVersion: s.compare.pendingBaseVersion,
      pendingWatchVersion: s.pendingWatchVersion,
      isSectionScoped: s.sectionScope.tocId != null
    }))
  )

  const versionInfo = useGetVersionInfo()
  const { requestRestore, restoring, canRestore, allowRestore } = useVersionRestore()
  const canCompare = pendingWatchVersion == null && (compareMode || hasMultipleVersions)

  const close = useSheetStore((state) => state.closeSheet)
  const compareSheetOpen = useSheetStore((state) => state.activeSheet === 'historyCompare')
  const compareRange =
    compareMode && compareBaseItem && activeHistory
      ? formatCompareRange(compareBaseItem.createdAt, activeHistory.createdAt)
      : null
  const showCompareBar = compareMode && (compareRange != null || pendingCompareVersion != null)
  const {
    copy: copyVersionLink,
    copied,
    label: copyLinkLabel
  } = useCopyHistoryVersionLink(versionInfo?.version, versionInfo?.createdAt)
  const restoreCopy = versionInfo
    ? formatRestoreActionCopy(versionInfo.createdAt, isSectionScoped)
    : null

  const hideChanges = () => {
    historySession.compare({ kind: 'exit' })
    if (compareSheetOpen) close()
  }

  return (
    <header className="bg-base-100 sticky top-0 left-0 z-30 w-full shrink-0">
      <div className="border-base-300 flex min-h-12 w-full items-center border-b px-2">
        <ToolbarButton
          className="min-h-11 min-w-11 shrink-0 touch-manipulation"
          onClick={() => historySession.exit()}
          aria-label="Back to document"
          tooltip="Back to document"
          tooltipPlacement="right">
          <Icons.back size={ICON_SIZE} className="stroke-[1.75]" aria-hidden />
        </ToolbarButton>

        <div className="flex min-w-0 flex-1 items-center justify-center">
          {restoreCopy ? (
            <div className="text-base-content/60 min-w-0 truncate text-center text-sm whitespace-nowrap">
              <span className="text-base-content font-medium">{restoreCopy.date}</span>
              <span className="ml-2"> {restoreCopy.time}</span>
            </div>
          ) : (
            loadingHistory && (
              <div aria-hidden className="flex h-5 items-center">
                <div className="skeleton h-3.5 w-28" />
              </div>
            )
          )}
        </div>

        <div className="flex shrink-0 items-center">
          <ToolbarButton
            className="min-h-11 min-w-11 shrink-0 touch-manipulation"
            onClick={() => void copyVersionLink()}
            disabled={!versionInfo}
            tooltip={copyLinkLabel}
            aria-label={copyLinkLabel}>
            <span className={`swap ${copied ? 'swap-active' : ''}`} aria-hidden>
              <Icons.check
                size={ICON_SIZE}
                className="swap-on stroke-[1.75] text-[var(--success-ink)]"
              />
              <Icons.link size={ICON_SIZE} className="swap-off stroke-[1.75]" />
            </span>
          </ToolbarButton>
          <ToolbarButton
            className="min-h-11 min-w-11 shrink-0 touch-manipulation"
            onClick={() => {
              if (compareMode) {
                hideChanges()
                return
              }
              onOpenCompareSheet()
            }}
            isActive={compareMode}
            aria-pressed={compareMode}
            disabled={!canCompare && !compareMode}
            aria-label={compareMode ? 'Hide changes' : 'Show what changed'}
            tooltip={compareMode ? 'Hide changes' : HISTORY_CHANGES_TOOLTIP}>
            <Icons.splitVertical size={ICON_SIZE} className="stroke-[1.75]" aria-hidden />
          </ToolbarButton>

          {compareSheetOpen ? (
            <button
              type="button"
              disabled
              aria-label="Open version history"
              className="btn btn-sm btn-ghost btn-square min-h-11 min-w-11 shrink-0 touch-manipulation">
              <Icons.menu
                size={ICON_SIZE}
                className="text-base-content/70 stroke-[1.75]"
                aria-hidden
              />
            </button>
          ) : (
            <ModalDrawerOpener
              modalId="mobile_history_panel"
              ariaLabel="Open version history"
              className="btn btn-sm btn-ghost btn-square drawer-button min-h-11 min-w-11 shrink-0 touch-manipulation">
              <Icons.menu
                size={ICON_SIZE}
                className="text-base-content/70 stroke-[1.75]"
                aria-hidden
              />
            </ModalDrawerOpener>
          )}
        </div>
      </div>

      {allowRestore && versionInfo && !versionInfo.isLatestVersion && restoreCopy && (
        <div className="border-base-300 flex items-center justify-center border-b px-2 py-1.5">
          <Button
            variant="primary"
            size="sm"
            className="min-h-11"
            loading={restoring}
            loadingText="Restoring…"
            disabled={!canRestore}
            onClick={requestRestore}
            aria-label={restoreCopy.label}
            tooltip={restoreCopy.label}
            tooltipPlacement="bottom">
            {restoreCopy.buttonText}
          </Button>
        </div>
      )}

      {showCompareBar && (
        <div className="border-base-300 flex min-w-0 flex-wrap items-center justify-between gap-2 border-b px-2 py-1.5">
          {compareRange ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-11 min-w-0 flex-1 justify-start truncate font-normal"
              onClick={onOpenCompareSheet}
              aria-label={compareRange.ariaLabel}>
              <CompareRangeText fromLabel={compareRange.fromLabel} toLabel={compareRange.toLabel} />
            </Button>
          ) : (
            <div className="min-w-0 flex-1" />
          )}
          <div className="flex shrink-0 items-center gap-1.5">
            <HistoryCompareStepper variant="mobile" />
            <Button
              variant="ghost"
              size="sm"
              className="min-h-11 shrink-0"
              onClick={hideChanges}
              aria-label="Hide changes">
              Hide changes
            </Button>
          </div>
        </div>
      )}
    </header>
  )
}

export default Toolbar
