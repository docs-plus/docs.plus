import { getCachedProsemirrorFromHistoryYdoc } from '@components/pages/history/historyDecodeCache'
import {
  buildActiveCompareStepDecoration,
  buildCompareDecorations
} from '@components/pages/history/utils/compareDecorations'
import {
  createMetaDecorationPlugin,
  dispatchDecorationSet
} from '@components/pages/history/utils/metaDecorationPlugin'
import * as toast from '@components/toast'
import { announcePolite } from '@components/ui/AppLiveAnnouncer'
import { useStore } from '@stores'
import { PluginKey } from '@tiptap/pm/state'
import { DecorationSet } from '@tiptap/pm/view'
import type { Editor } from '@tiptap/react'
import { prefersReducedMotion } from '@utils/motion'
import { useEffect, useRef } from 'react'

const historyComparePluginKey = new PluginKey<DecorationSet>('historyCompare')
const historyCompareActiveStepPluginKey = new PluginKey<DecorationSet>('historyCompareActiveStep')

/**
 * Resolves a ProseMirror position to its DOM element without calling `getClientRects()`
 * or looping over DOM nodes, then scrolls it into view.
 */
function scrollDocPosIntoView(
  editor: Editor,
  pos: number,
  options: { behavior: ScrollBehavior; block: ScrollLogicalPosition }
): void {
  if (editor.isDestroyed) return
  const clamped = Math.max(0, Math.min(pos, editor.state.doc.content.size))

  let target: HTMLElement | null = null
  const nodeDom = editor.view.nodeDOM(clamped)
  if (nodeDom instanceof HTMLElement) {
    target = nodeDom
  } else {
    try {
      const domAt = editor.view.domAtPos(clamped)
      if (domAt.node instanceof HTMLElement) {
        target = domAt.node
      } else if (domAt.node.parentElement) {
        target = domAt.node.parentElement
      }
    } catch {
      target = null
    }
  }

  if (target && typeof target.scrollIntoView === 'function') {
    target.scrollIntoView({ block: options.block, behavior: options.behavior })
  }
}

/**
 * Compare marks live in two isolated plugin states moved by transaction metadata:
 * 1) `historyComparePluginKey` holds the base diff decorations (rebuilt only on pair/section change).
 * 2) `historyCompareActiveStepPluginKey` holds only the 1 active-step decoration (O(1) on Next/Prev).
 * Toggling compare or stepping changes never reconfigures the editor or forces `getClientRects()`.
 */
export const useHistoryCompareDecorations = () => {
  const editor = useStore((state) => state.editor)
  const loadingHistory = useStore((state) => state.loadingHistory)
  const compareMode = useStore((state) => state.compareMode)
  const compareBaseItem = useStore((state) => state.compareBaseItem)
  const activeHistory = useStore((state) => state.activeHistory)
  const compareSectionTocId = useStore((state) => state.compareSectionTocId)
  const compareSteps = useStore((state) => state.compareSteps)
  const compareActiveStepIndex = useStore((state) => state.compareActiveStepIndex)
  const setCompareDiffState = useStore((state) => state.setCompareDiffState)
  const resetCompareDiffState = useStore((state) => state.resetCompareDiffState)

  const autoScrollKeyRef = useRef<string | null>(null)
  const skipNextStepScrollRef = useRef(false)

  useEffect(() => {
    if (!editor || editor.isDestroyed) return

    editor.registerPlugin(createMetaDecorationPlugin(historyComparePluginKey))
    editor.registerPlugin(createMetaDecorationPlugin(historyCompareActiveStepPluginKey))
    return () => {
      if (editor.isDestroyed) return
      editor.unregisterPlugin(historyCompareActiveStepPluginKey)
      editor.unregisterPlugin(historyComparePluginKey)
    }
  }, [editor])

  // Effect 1: Compute base diff decorations and stepper ranges when the compare pair or section changes.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return

    if (!compareMode || !compareBaseItem || !activeHistory || loadingHistory) {
      if (!compareMode) {
        autoScrollKeyRef.current = null
        dispatchDecorationSet(editor, historyComparePluginKey, DecorationSet.empty)
        resetCompareDiffState()
      }
      return
    }

    // Pass the live PMNode directly — avoids a `toJSON() -> nodeFromJSON()` round-trip
    // and guarantees decoration positions align with the rendered editor doc.
    const capturedDoc = editor.state.doc
    const jsonA = getCachedProsemirrorFromHistoryYdoc(compareBaseItem.version, compareBaseItem.data)
    if (jsonA == null) {
      dispatchDecorationSet(editor, historyComparePluginKey, DecorationSet.empty)
      resetCompareDiffState()
      return
    }

    const result = buildCompareDecorations(editor.schema, jsonA, capturedDoc, {
      sectionTocId: compareSectionTocId
    })
    if ('error' in result) {
      dispatchDecorationSet(editor, historyComparePluginKey, DecorationSet.empty)
      resetCompareDiffState()
      toast.Error("Can't compare this version")
      return
    }

    // `DecorationSet.create` NULLS entries in the array it is given (prosemirror-view
    // `takeSpansForNode`), so `buildCompareDecorations` always returns a fresh array.
    dispatchDecorationSet(
      editor,
      historyComparePluginKey,
      result.decorations.length > 0
        ? DecorationSet.create(capturedDoc, result.decorations)
        : DecorationSet.empty
    )

    const initialStepIndex = result.steps.length > 0 ? 0 : -1
    skipNextStepScrollRef.current = true
    setCompareDiffState({
      steps: result.steps,
      activeStepIndex: initialStepIndex,
      coarse: result.coarse,
      sectionStatus: result.sectionStatus,
      sectionHeadingText: result.sectionHeadingText
    })

    // Outside-editor AT announcement on empty diffs (zero inline sr-only inside .ProseMirror).
    if (result.steps.length === 0) {
      if (result.sectionStatus === 'unchanged') {
        announcePolite('This section did not change between these versions.')
      } else if (result.sectionStatus === 'subheadings-only') {
        announcePolite('Only sub-headings changed in this section.')
      } else if (result.sectionStatus === 'not-in-latest') {
        announcePolite('History cannot find this section in the latest saved version.')
      } else {
        announcePolite('No changes between these versions')
      }
    }

    // Auto-scroll once per (base, active, section) tuple:
    // - Section mode: instant-scroll to the heading once (RFC).
    // - Whole-doc mode: scroll to Change 1 once.
    const scrollKey = `${compareBaseItem.version}:${activeHistory.version}:${compareSectionTocId ?? 'whole'}`
    if (autoScrollKeyRef.current === scrollKey) return
    autoScrollKeyRef.current = scrollKey

    let scrollPos: number | null = null
    let scrollBlock: ScrollLogicalPosition = 'center'
    let scrollBehavior: ScrollBehavior = 'auto'

    if (compareSectionTocId && result.sectionHeadingPos != null) {
      scrollPos = result.sectionHeadingPos
      scrollBlock = 'start'
      scrollBehavior = 'instant'
    } else if (result.steps.length > 0) {
      scrollPos = result.steps[0].from
      scrollBlock = 'center'
      scrollBehavior = 'auto'
    }

    if (scrollPos == null) return
    const targetPos = scrollPos
    const rafId = requestAnimationFrame(() => {
      scrollDocPosIntoView(editor, targetPos, { behavior: scrollBehavior, block: scrollBlock })
    })
    return () => cancelAnimationFrame(rafId)
  }, [
    editor,
    loadingHistory,
    compareMode,
    compareBaseItem,
    activeHistory,
    compareSectionTocId,
    setCompareDiffState,
    resetCompareDiffState
  ])

  // Effect 2: Update only the isolated active-step DecorationSet (O(1)) and scroll on manual step.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return

    if (
      !compareMode ||
      compareSteps.length === 0 ||
      compareActiveStepIndex < 0 ||
      compareActiveStepIndex >= compareSteps.length
    ) {
      skipNextStepScrollRef.current = false
      dispatchDecorationSet(editor, historyCompareActiveStepPluginKey, DecorationSet.empty)
      return
    }

    const activeStep = compareSteps[compareActiveStepIndex]
    const activeDeco = buildActiveCompareStepDecoration(editor.state.doc, activeStep)
    dispatchDecorationSet(
      editor,
      historyCompareActiveStepPluginKey,
      activeDeco ? DecorationSet.create(editor.state.doc, [activeDeco]) : DecorationSet.empty
    )

    if (skipNextStepScrollRef.current) {
      skipNextStepScrollRef.current = false
      return
    }

    const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth'
    const rafId = requestAnimationFrame(() => {
      scrollDocPosIntoView(editor, activeStep.from, { behavior, block: 'center' })
    })
    return () => cancelAnimationFrame(rafId)
  }, [editor, compareMode, compareSteps, compareActiveStepIndex])
}
