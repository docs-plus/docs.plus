import { ChunkLoadFallback } from '@components/ChunkLoadFallback'
import { clearHistoryHash } from '@components/pages/history/historyShareUrl'
import EditorContentSkeleton from '@components/skeleton/EditorContentSkeleton'
import Button from '@components/ui/Button'
import { Icons } from '@icons'
import type { DynamicOptionsLoadingProps } from 'next/dynamic'

type HistoryChunkFallbackProps = DynamicOptionsLoadingProps & {
  variant: 'desktop' | 'mobile'
}

function HistoryBackHeader({ variant }: { variant: 'desktop' | 'mobile' }) {
  return (
    <header className="border-base-300 bg-base-100 flex h-14 shrink-0 items-center justify-between gap-2 border-b px-3">
      <Button
        variant="ghost"
        size="sm"
        shape="square"
        onClick={() => clearHistoryHash()}
        aria-label="Back to document"
        className={variant === 'mobile' ? 'min-h-11 min-w-11' : undefined}>
        <Icons.back size={variant === 'mobile' ? 20 : 16} aria-hidden />
      </Button>
      <div className="flex items-center gap-2" aria-hidden>
        <div className="skeleton h-3.5 w-32" />
        <div className="skeleton rounded-field h-8 w-24" />
      </div>
    </header>
  )
}

/**
 * Dynamic-chunk loader for `DesktopHistory` and `MobileHistory`.
 * Keeps a working Back control mounted even if the chunk fails offline.
 */
export function HistoryChunkFallback({ variant, ...loadingProps }: HistoryChunkFallbackProps) {
  if (loadingProps.error) {
    return (
      <div
        className={
          variant === 'mobile'
            ? 'mobileLayoutRoot bg-base-100 flex h-full min-h-0 w-full flex-col overflow-hidden'
            : 'flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--pad-well)]'
        }>
        <HistoryBackHeader variant={variant} />
        <ChunkLoadFallback {...loadingProps} skeleton={null} className="flex-1 justify-center" />
      </div>
    )
  }

  if (variant === 'mobile') {
    return (
      <div className="mobileLayoutRoot pad tiptap history_editor border-base-300 flex min-h-0 w-full flex-col overflow-hidden border-solid">
        <HistoryBackHeader variant="mobile" />
        <div className="editor editorWrapper history-mobile-editor flex h-full min-h-0 w-full min-w-0 flex-1 overflow-hidden border-t-0">
          <EditorContentSkeleton className="docy_editor relative w-full" />
        </div>
      </div>
    )
  }

  return (
    <div className="pad tiptap history_editor flex h-full min-h-0 flex-col overflow-hidden bg-[var(--pad-well)]">
      <div className="editor relative flex min-h-0 min-w-0 flex-1 flex-row justify-around align-top">
        <div className="mainWrapper relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden align-top">
          <HistoryBackHeader variant="desktop" />
          <div
            aria-hidden
            className="tiptap__toolbar border-base-300 bg-base-100 flex h-11 shrink-0 items-center gap-1.5 border-b px-3">
            <div className="skeleton rounded-field size-8" />
            <div className="skeleton rounded-field size-8" />
            <div className="skeleton rounded-field h-8 w-24" />
          </div>
          <div className="editorWrapper flex min-h-0 min-w-0 flex-1 items-start justify-center overflow-hidden border-t-0 bg-[var(--pad-well)] px-3 py-4 sm:px-6 sm:py-6">
            <EditorContentSkeleton className="mb-12 border-t-0 px-6 pt-8 sm:mb-0 sm:p-8" />
          </div>
        </div>
        <aside
          aria-hidden
          className="sidebar bg-base-200 border-base-300 h-full min-h-0 w-[25%] max-w-96 min-w-72 shrink-0 border-l">
          <div className="border-base-300 bg-base-200 border-b px-3 py-3">
            <div className="skeleton h-4 w-28" />
            <div className="skeleton mt-2 h-3 w-20" />
          </div>
          <div className="space-y-3 p-3">
            <div className="skeleton rounded-box h-20 w-full" />
            <div className="skeleton rounded-box h-14 w-full" />
            <div className="skeleton rounded-box h-14 w-full" />
          </div>
        </aside>
      </div>
    </div>
  )
}
