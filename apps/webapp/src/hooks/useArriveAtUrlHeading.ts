import { padUrl } from '@services/padUrl'
import { selectDocumentId, useHistoryStore, useStore } from '@stores'
import type { Editor } from '@tiptap/core'
import { arriveAtHeading } from '@utils/padHeadingNavigation'
import { useRouter } from 'next/router'
import { useEffect, useRef } from 'react'

/**
 * A cold `?id=` lands after sync, and returning from section-scoped History takes precedence
 * over any stale `?id=` in the live URL (strictly scoped by `documentId`). Call it after
 * `useApplyFilters`, so a Filter folds first. No route deps: a TOC click writes `?id=`, and
 * a later Filter change must not land there.
 */
const useArriveAtUrlHeading = () => {
  const { isReady } = useRouter()
  const editor = useStore((state) => state.settings.editor.instance)
  const loading = useStore((state) => state.settings.editor.loading)
  const providerSyncing = useStore((state) => state.settings.editor.providerSyncing)
  const currentDocumentId = useStore(selectDocumentId)
  const pendingReturnToc = useHistoryStore((state) => state.pendingReturnToc)
  const handledRef = useRef<{ editor: Editor; headingId: string } | null>(null)

  useEffect(() => {
    if (!isReady || !editor || loading || providerSyncing) return

    let arrive: (() => void) | null = null

    if (pendingReturnToc) {
      if (!currentDocumentId) return
      if (pendingReturnToc.documentId !== currentDocumentId) {
        useHistoryStore.setState({ pendingReturnToc: null })
      } else {
        const { documentId: returnDocId, tocId: returnTocId } = pendingReturnToc
        arrive = () => {
          const latest = useHistoryStore.getState().pendingReturnToc
          if (latest?.documentId === returnDocId && latest.tocId === returnTocId) {
            useHistoryStore.setState({ pendingReturnToc: null })
          }
          // Record the live URL heading (if any) as handled for this editor mount so clearing
          // `pendingReturnToc` does not jump back to a stale `?id=` on the next effect tick.
          handledRef.current = { editor, headingId: padUrl.read()?.headingId ?? returnTocId }
          arriveAtHeading(returnTocId, { unfoldSelf: true })
        }
      }
    }

    if (!arrive) {
      const headingId = padUrl.read()?.headingId
      if (!headingId) return
      const handled = handledRef.current
      if (handled?.editor === editor && handled.headingId === headingId) return

      arrive = () => {
        handledRef.current = { editor, headingId }
        arriveAtHeading(headingId)
      }
    }

    // Sync can finish before EditorContent mounts the view, and an unmounted editor holds
    // an empty doc. Tiptap emits `create` once the view shows the synced content.
    if (editor.isInitialized) {
      arrive()
      return
    }
    editor.on('create', arrive)
    return () => {
      editor.off('create', arrive)
    }
  }, [isReady, editor, loading, providerSyncing, currentDocumentId, pendingReturnToc])
}

export default useArriveAtUrlHeading
