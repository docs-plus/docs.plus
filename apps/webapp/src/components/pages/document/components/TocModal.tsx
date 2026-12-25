import { SheetFooter } from '@components/SheetFooter'
import TableOfContentsLoader from '@components/skeleton/TableOfContentsLoader'
import { indicatorDotClassName } from '@components/TipTap/toolbar/indicatorDot'
import { TocHeader, TocMobile } from '@components/toc'
import CloseButton from '@components/ui/CloseButton'
import { useModal } from '@components/ui/ModalDrawer'
import { ScrollArea } from '@components/ui/ScrollArea'
import { openOverlayHash } from '@hooks/useHashOverlay'
import { DocsPlusIcon, Icons } from '@icons'
import { consumeHistoryDismissEntry } from '@services/historyDismiss'
import {
  selectInProgressBookmarkCount,
  selectIsSignedIn,
  selectPadOwnsKeyboard,
  useAuthStore,
  useChatStore,
  useChatWindowsStore,
  useSheetStore,
  useStore,
  withInProgressBookmarks
} from '@stores'
import Link from 'next/link'
import { type ReactNode, useCallback } from 'react'
import type { IconType } from 'react-icons'

/**
 * A footer button: a 20px icon over its name. The buttons share the row equally, but none
 * gets narrower than its name: at 320px an equal share makes the two long names overlap.
 */
function TocModalTab({
  'aria-label': ariaLabel,
  disabled,
  dot,
  icon: Icon,
  label,
  onClick
}: {
  'aria-label'?: string
  disabled?: boolean
  dot?: ReactNode
  icon: IconType
  label: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={onClick}
      className="rounded-field text-base-content hover:bg-base-200 focus-visible:ring-primary disabled:text-base-content/40 flex h-14 flex-1 flex-col items-center justify-center gap-1 px-1 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none">
      <span className="relative flex w-8 justify-center">
        <Icon size={20} className={disabled ? undefined : 'text-base-content/70'} aria-hidden />
        {dot}
      </span>
      {label}
    </button>
  )
}

function TocModalRow({
  label,
  icon: Icon,
  onClick
}: {
  label: string
  icon: IconType
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-field text-base-content hover:bg-base-200 focus-visible:ring-primary flex min-h-11 w-full items-center gap-2.5 px-2.5 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none">
      <Icon size={18} className="text-base-content/70 shrink-0" aria-hidden />
      <span className="flex-1 text-left">{label}</span>
      <Icons.chevronRight size={16} className="text-base-content/50 shrink-0" aria-hidden />
    </button>
  )
}

const TocModal = () => {
  const { close: closeModal } = useModal() || {}
  // Keyed on the session as well as the profile, so Bookmarks does not pop into the tray late.
  const isSignedIn = useAuthStore(selectIsSignedIn)
  const openSheet = useSheetStore((state) => state.openSheet)
  const loading = useStore((state) => state.settings.editor.loading)
  const providerSyncing = useStore((state) => state.settings.editor.providerSyncing)
  const hasEditor = useStore((state) => Boolean(state.settings.editor.instance))
  // The drawer mounts only in MobileLayout, so this is always the phone rule.
  const findAllowed = useChatWindowsStore(selectPadOwnsKeyboard)
  const inProgressBookmarks = useChatStore(selectInProgressBookmarkCount)

  const hasActiveFilters = useStore(
    (state) => state.settings.editor.filterResult.sortedSlugs.length > 0
  )

  const closeTocThen = useCallback(
    (next: () => void) => {
      closeModal?.()
      next()
    },
    [closeModal]
  )

  // The drawer's Back entry pops after this tap, and a hash written before it lands is lost.
  const openDocuments = () => {
    closeModal?.()
    void consumeHistoryDismissEntry().then(() => openOverlayHash('settings', 'documents'))
  }

  const showLoader = loading || !hasEditor || providerSyncing

  return (
    <div className="bg-base-100 z-30 flex h-dvh max-h-dvh w-full max-w-[80%] min-w-[80%] flex-col overflow-hidden">
      {/* Landscape is too short for the fixed rows, so they scroll and the TOC keeps a height. */}
      <div className="modalWrapper z-30 flex min-h-0 flex-1 flex-col overflow-y-auto">
        <header className="border-base-300 bg-base-100 z-20 flex shrink-0 items-center justify-between border-b px-4 py-3">
          <Link
            href="/"
            className="text-base-content hover:text-primary rounded-field focus-visible:ring-primary flex items-center gap-1.5 transition-colors focus-visible:ring-2 focus-visible:outline-none"
            aria-label="Go to home">
            <DocsPlusIcon size={36} />
            <span className="text-base-content mt-1.5 font-bold">docs.plus</span>
          </Link>

          <CloseButton
            aria-label="Close sidebar"
            onClick={() => closeModal?.()}
            size="sm"
            iconSize={20}
          />
        </header>

        <div className="border-base-300 bg-base-100 shrink-0 border-b px-3 py-2">
          <TocModalRow
            label="Jump to"
            icon={Icons.search}
            onClick={() => closeTocThen(() => openSheet('commandJump'))}
          />
          <TocModalRow
            label="Share"
            icon={Icons.share}
            onClick={() => closeTocThen(() => openSheet('share'))}
          />
        </div>

        <div className="flex min-h-52 flex-1 flex-col overflow-hidden bg-[var(--pad-well)]">
          <TocHeader />
          <ScrollArea className="h-0 min-h-0 flex-1" scrollbarSize="thin" hideScrollbar fade="both">
            {showLoader ? (
              <TableOfContentsLoader density="mobile" />
            ) : (
              <TocMobile className="tiptap__toc w-full pb-6" />
            )}
          </ScrollArea>
        </div>

        <SheetFooter className="sticky bottom-0 z-40 px-1 pt-1">
          <div className="flex w-full">
            {findAllowed && (
              <TocModalTab
                label="Find"
                aria-label="Find in document"
                icon={Icons.search}
                // Disabled, not hidden, so the row does not shift when the editor arrives.
                disabled={!hasEditor}
                onClick={() =>
                  closeTocThen(() =>
                    useStore.getState().settings.editor.instance?.commands.openCaretFind()
                  )
                }
              />
            )}
            <TocModalTab
              label="Filter"
              aria-label={hasActiveFilters ? 'Open filters (active)' : 'Open filters'}
              icon={Icons.filter}
              onClick={() => closeTocThen(() => openSheet('filters'))}
              dot={
                hasActiveFilters && (
                  <span
                    data-testid="filter-active-indicator-mobile"
                    className={indicatorDotClassName('ring-base-100')}
                    aria-hidden
                  />
                )
              }
            />
            {isSignedIn && (
              <>
                <TocModalTab
                  label="Bookmarks"
                  aria-label={withInProgressBookmarks('Bookmarks', inProgressBookmarks)}
                  icon={Icons.bookmark}
                  onClick={() => closeTocThen(() => openSheet('bookmarks'))}
                  dot={
                    inProgressBookmarks > 0 && (
                      <span
                        data-testid="bookmarks-in-progress-indicator-mobile"
                        className={indicatorDotClassName('ring-base-100')}
                        aria-hidden
                      />
                    )
                  }
                />
                <TocModalTab label="Documents" icon={Icons.documents} onClick={openDocuments} />
              </>
            )}
          </div>
        </SheetFooter>
      </div>
    </div>
  )
}

export default TocModal
