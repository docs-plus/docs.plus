import SessionExpiredBanner from '@components/pages/document/components/SessionExpiredBanner'
import SyncErrorCard from '@components/pages/document/components/SyncErrorCard'
import EditorContentSkeleton from '@components/skeleton/EditorContentSkeleton'
import { ScrollArea } from '@components/ui/ScrollArea'
import { useHistoryStore, useStore } from '@stores'
import { EditorContent as TiptapEditorContent } from '@tiptap/react'
import { isSessionExpired, shouldShowSyncErrorWhileLoading } from '@utils/providerCollabStatus'
import { twMerge } from '@utils/twMerge'
import { useShallow } from 'zustand/react/shallow'

import { HistoryPadTitleNotice } from './HistoryPadTitleNotice'
import { useLatestPadTitleChange } from './hooks/useLatestPadTitleChange'

type HistoryEditorVariant = 'desktop' | 'mobile'

const SCROLL_ROOT: Record<HistoryEditorVariant, string> = {
  desktop:
    'editorWrapper bg-[var(--pad-well)] flex min-h-0 min-w-0 flex-1 items-start justify-center border-t-0 px-3 py-4 sm:px-6 sm:py-6',
  mobile:
    'editor editorWrapper history-mobile-editor flex h-full min-h-0 w-full min-w-0 flex-1 border-t-0'
}

const SKELETON_CLASS: Record<HistoryEditorVariant, string> = {
  desktop: 'mb-12 border-t-0 px-6 pt-8 sm:mb-0 sm:p-8',
  mobile: 'docy_editor relative w-full'
}

const EDITOR_CLASS: Record<HistoryEditorVariant, string> = {
  desktop: 'tiptap__editor docy_editor mb-12 border-t-0 px-6 pt-8 sm:mb-0 sm:p-8',
  mobile: 'tiptap__editor docy_editor relative w-full'
}

export function HistoryEditorContent({ variant }: { variant: HistoryEditorVariant }) {
  const { loadingHistory, editor, compareMode } = useHistoryStore(
    useShallow((s) => ({
      loadingHistory: s.loading,
      editor: s.editor,
      compareMode: s.compare.active
    }))
  )
  const documentId = useStore((state) => state.settings.metadata?.documentId)
  const providerSyncing = useStore((state) => state.settings.editor.providerSyncing)
  const providerStatus = useStore((state) => state.settings.providerStatus)
  const accessRemoved = useStore((state) => Boolean(state.settings.accessRemoved))
  const padTitleNotice = useLatestPadTitleChange(documentId)

  const scrollRootClass = SCROLL_ROOT[variant]
  const skeletonClass = SKELETON_CLASS[variant]
  const editorClass = EDITOR_CLASS[variant]

  const needsAuth = !accessRemoved && isSessionExpired(providerStatus)
  const showSyncError =
    !accessRemoved &&
    ((providerSyncing && shouldShowSyncErrorWhileLoading(providerStatus)) ||
      (loadingHistory && providerStatus === 'offline'))
  const hideEditor = showSyncError || loadingHistory || !editor

  // Keep TiptapEditorContent mounted with `hidden` while loading/offline so ProseMirror
  // does not tear down and recreate every node view on version switches or reconnects.
  return (
    <ScrollArea className={scrollRootClass} scrollbarSize="thin">
      <div className="flex w-full min-w-0 flex-col items-center">
        {showSyncError ? (
          <SyncErrorCard
            offline={providerStatus === 'offline'}
            needsAuth={needsAuth}
            className={skeletonClass}
          />
        ) : hideEditor ? (
          <EditorContentSkeleton className={skeletonClass} />
        ) : (
          <>
            {needsAuth && <SessionExpiredBanner />}
            {/* Never stack two info banners: HistoryCompareBanner owns the info slot in Compare mode. */}
            {!compareMode && padTitleNotice ? (
              <HistoryPadTitleNotice notice={padTitleNotice} variant={variant} />
            ) : null}
          </>
        )}
        {editor && (
          <TiptapEditorContent
            editor={editor}
            className={twMerge(editorClass, hideEditor && 'hidden')}
          />
        )}
      </div>
    </ScrollArea>
  )
}
