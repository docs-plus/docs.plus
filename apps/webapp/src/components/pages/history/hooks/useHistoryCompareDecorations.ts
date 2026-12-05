import { decodeHistorySnapshot } from '@components/pages/history/historyDecodeCache'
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
import { useHistoryStore } from '@stores'
import { PluginKey } from '@tiptap/pm/state'
import { DecorationSet } from '@tiptap/pm/view'
import type { Editor } from '@tiptap/react'
import { prefersReducedMotion } from '@utils/motion'
import { useEffect, useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'

const historyComparePluginKey = new PluginKey<DecorationSet>('historyCompare')
const historyCompareActiveStepPluginKey = new PluginKey<DecorationSet>('historyCompareActiveStep')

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

function clearDiffState(): void {
  useHistoryStore.setState((s) => {
    if (
      s.compare.steps.length === 0 &&
      s.compare.activeStepIndex === -1 &&
      !s.compare.coarse &&
      s.compare.sectionStatus === null &&
      s.compare.sectionHeadingText === null
    ) {
      return s
    }
    return {
      compare: {
        ...s.compare,
        steps: [],
        activeStepIndex: -1,
        coarse: false,
        sectionStatus: null,
        sectionHeadingText: null
      }
    }
  })
}

/**
 * Compare marks live in two isolated plugin states moved by transaction metadata:
 * 1) `historyComparePluginKey` holds the base diff decorations (rebuilt only on pair/section change).
 * 2) `historyCompareActiveStepPluginKey` holds only the 1 active-step decoration (O(1) on Next/Prev).
 */
export const useHistoryCompareDecorations = () => {
  const {
    editor,
    loading,
    compareActive,
    compareBaseItem,
    active,
    compareSectionTocId,
    compareSteps,
    compareActiveStepIndex
  } = useHistoryStore(
    useShallow((s) => ({
      editor: s.editor,
      loading: s.loading,
      compareActive: s.compare.active,
      compareBaseItem: s.compare.baseItem,
      active: s.active,
      compareSectionTocId: s.compare.sectionTocId,
      compareSteps: s.compare.steps,
      compareActiveStepIndex: s.compare.activeStepIndex
    }))
  )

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

    if (!compareActive || !compareBaseItem || !active || loading) {
      if (!compareActive) {
        autoScrollKeyRef.current = null
        dispatchDecorationSet(editor, historyComparePluginKey, DecorationSet.empty)
        clearDiffState()
      }
      return
    }

    const capturedDoc = editor.state.doc
    const decodedA = decodeHistorySnapshot(compareBaseItem.version, compareBaseItem.data)
    if (!decodedA) {
      dispatchDecorationSet(editor, historyComparePluginKey, DecorationSet.empty)
      clearDiffState()
      return
    }

    const result = buildCompareDecorations(editor.schema, decodedA.doc, capturedDoc, {
      sectionTocId: compareSectionTocId
    })
    if ('error' in result) {
      dispatchDecorationSet(editor, historyComparePluginKey, DecorationSet.empty)
      clearDiffState()
      toast.Error("Can't compare this version")
      return
    }

    dispatchDecorationSet(
      editor,
      historyComparePluginKey,
      result.decorations.length > 0
        ? DecorationSet.create(capturedDoc, result.decorations)
        : DecorationSet.empty
    )

    const initialStepIndex = result.steps.length > 0 ? 0 : -1
    skipNextStepScrollRef.current = true
    useHistoryStore.setState((s) => ({
      compare: {
        ...s.compare,
        steps: result.steps,
        activeStepIndex: initialStepIndex,
        coarse: result.coarse,
        sectionStatus: result.sectionStatus,
        sectionHeadingText: result.sectionHeadingText
      }
    }))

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

    const scrollKey = `${compareBaseItem.version}:${active.version}:${compareSectionTocId ?? 'whole'}`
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
  }, [editor, loading, compareActive, compareBaseItem, active, compareSectionTocId])

  // Effect 2: Update only the isolated active-step DecorationSet (O(1)) and scroll on manual step.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return

    if (
      !compareActive ||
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
  }, [editor, compareActive, compareSteps, compareActiveStepIndex])
}
