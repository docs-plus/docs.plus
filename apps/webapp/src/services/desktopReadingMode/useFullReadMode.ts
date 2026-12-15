import { caretFindPluginKey } from '@components/TipTap/extensions/caret-find'
import { transactionRequiresTocRebuild } from '@components/toc/utils/headingTransaction'
import { outlineOf } from '@components/toc/utils/outline'
import { padOverlays } from '@services/padOverlays'
import { selectDocumentId, useFocusedHeadingStore, useStore } from '@stores'
import type { Transaction } from '@tiptap/pm/state'
import type { TocOutlineNode } from '@types'
import { prefersReducedMotion } from '@utils/motion'
import { scrollToHeading } from '@utils/padHeadingNavigation'
import { PAD_MAIN_ID } from '@utils/resolveDesktopPadGeometry'
import { isEditableShortcutTarget } from '@utils/shortcuts'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {
  applyFullReadFoldOverride,
  DEFAULT_FULL_READ_SCALE_INDEX,
  exitFullReadMode,
  FULL_READ_SCALES,
  handleFullReadFullscreenChange,
  resolveFullReadSectionState,
  resolveFullReadStepTarget
} from './actions'
import { PRESENT_THEMES } from './fullscreen'
import type { FullReadController, FullReadThemeChoice } from './types'

const SPACE_INTERACTIVE_SELECTOR =
  'button, a, [role="button"], [role="slider"], [role="menuitem"], [role="option"]'

const THEME_CYCLE_ORDER: readonly FullReadThemeChoice[] = ['app', 'dark', 'light']

function matchesSelector(target: EventTarget | null, selector: string): boolean {
  return target instanceof Element && target.closest(selector) !== null
}

function isFullReadEditableTarget(target: EventTarget | null): boolean {
  return isEditableShortcutTarget(target, { includeAriaWidgets: true })
}

/**
 * Coordinates desktop Read full screen (#614):
 * - Auto-exits on `#history`, `documentId` change, `accessRemoved`, or unmount.
 * - Restores focus to `#pad-main` on interactive exit so unmounting `FullReadBar` never drops focus.
 * - Anchors section stepping on live `focusedHeadingId` + `outlineOf(doc)` (Yjs-resilient).
 * - Syncs browser `fullscreenchange` and keyboard navigation cleanly via `padOverlays`.
 */
export function useFullReadMode({ isHistory }: { isHistory: boolean }): FullReadController {
  const fullRead = useStore((state) => state.settings.fullRead)
  const editor = useStore((state) => state.settings.editor.instance)
  const documentId = useStore(selectDocumentId)
  const accessRemoved = useStore((state) => Boolean(state.settings.accessRemoved))
  const focusedHeadingId = useFocusedHeadingStore((state) => state.focusedHeadingId)

  const [scaleIndex, setScaleIndex] = useState(DEFAULT_FULL_READ_SCALE_INDEX)
  const [themeChoice, setThemeChoice] = useState<FullReadThemeChoice>('app')
  const [sections, setSections] = useState<readonly TocOutlineNode[]>([])
  const prevDocumentIdRef = useRef(documentId)
  const focusRafRef = useRef<number | null>(null)

  const cancelFocusRaf = useCallback(() => {
    if (focusRafRef.current === null || typeof window === 'undefined') return
    window.cancelAnimationFrame(focusRafRef.current)
    focusRafRef.current = null
  }, [])

  const scheduleFocusPadMain = useCallback((): (() => void) => {
    if (typeof window === 'undefined') return () => {}
    cancelFocusRaf()
    const id = window.requestAnimationFrame(() => {
      focusRafRef.current = null
      document.getElementById(PAD_MAIN_ID)?.focus({ preventScroll: true })
    })
    focusRafRef.current = id
    return () => {
      if (focusRafRef.current === id) cancelFocusRaf()
    }
  }, [cancelFocusRaf])

  // Reset session-only scale/theme and focus reading pane on entry.
  useEffect(() => {
    if (!fullRead) {
      setScaleIndex(DEFAULT_FULL_READ_SCALE_INDEX)
      setThemeChoice('app')
      return
    }
    return scheduleFocusPadMain()
  }, [fullRead, scheduleFocusPadMain])

  // Auto-exit on `#history`, `accessRemoved`, `documentId` switch, or desktop layout unmount.
  useEffect(() => {
    if ((isHistory || accessRemoved) && useStore.getState().settings.fullRead) {
      exitFullReadMode({ announce: false })
    }
  }, [isHistory, accessRemoved])

  useEffect(() => {
    if (prevDocumentIdRef.current !== documentId) {
      prevDocumentIdRef.current = documentId
      if (useStore.getState().settings.fullRead) {
        exitFullReadMode({ announce: false })
      }
    }
  }, [documentId])

  useEffect(() => {
    return () => {
      cancelFocusRaf()
      if (useStore.getState().settings.fullRead) {
        exitFullReadMode({ announce: false })
      }
    }
  }, [cancelFocusRaf])

  // Keep `'full-read'` fold override active if the editor instance arrives or swaps mid-session.
  useEffect(() => {
    if (!fullRead || !editor || editor.isDestroyed) return
    applyFullReadFoldOverride(editor)
  }, [fullRead, editor])

  // Track live top-level headings from `outlineOf(doc)` only while `fullRead` is active.
  useEffect(() => {
    if (!fullRead || !editor || editor.isDestroyed) {
      setSections([])
      return
    }

    const syncSections = () => {
      if (editor.isDestroyed) return
      setSections(outlineOf(editor.state.doc))
    }

    syncSections()

    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (!transactionRequiresTocRebuild(transaction)) return
      syncSections()
    }

    editor.on('transaction', onTransaction)
    return () => {
      editor.off('transaction', onTransaction)
    }
  }, [fullRead, editor])

  const stepSection = useCallback((delta: -1 | 1) => {
    const liveEditor = useStore.getState().settings.editor.instance
    if (!liveEditor || liveEditor.isDestroyed) return
    const liveSections = outlineOf(liveEditor.state.doc)
    const currentFocused = useFocusedHeadingStore.getState().focusedHeadingId
    const target = resolveFullReadStepTarget(liveSections, currentFocused, delta)
    if (!target) return
    scrollToHeading(target.id, {
      behavior: prefersReducedMotion() ? 'instant' : 'smooth',
      block: 'start',
      lockSpy: true
    })
  }, [])

  const stepPrev = useCallback(() => stepSection(-1), [stepSection])
  const stepNext = useCallback(() => stepSection(1), [stepSection])
  const exit = useCallback(() => {
    if (exitFullReadMode()) {
      scheduleFocusPadMain()
    }
  }, [scheduleFocusPadMain])

  // Browser fullscreen exit sync + keyboard navigation (mounted only while `fullRead` is active).
  useEffect(() => {
    if (!fullRead) return

    const onFullscreenChange = () => {
      if (handleFullReadFullscreenChange()) {
        scheduleFocusPadMain()
      }
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return

      if (
        event.key === 'Escape' &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey
      ) {
        if (!padOverlays.canRun('full-read-exit')) return
        const liveEditor = useStore.getState().settings.editor.instance
        if (
          liveEditor &&
          !liveEditor.isDestroyed &&
          caretFindPluginKey.getState(liveEditor.state)?.open
        ) {
          return
        }
        event.preventDefault()
        exit()
        return
      }

      if (event.metaKey || event.ctrlKey || event.altKey) return

      if (event.key === ' ') {
        if (
          isFullReadEditableTarget(event.target) ||
          matchesSelector(event.target, SPACE_INTERACTIVE_SELECTOR)
        ) {
          return
        }
        if (!padOverlays.canRun('full-read-nav')) return
        event.preventDefault()
        stepSection(event.shiftKey ? -1 : 1)
        return
      }

      if (event.shiftKey) return

      if (event.key === 'ArrowRight' || event.key === 'PageDown') {
        if (isFullReadEditableTarget(event.target)) return
        if (!padOverlays.canRun('full-read-nav')) return
        event.preventDefault()
        stepSection(1)
        return
      }

      if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
        if (isFullReadEditableTarget(event.target)) return
        if (!padOverlays.canRun('full-read-nav')) return
        event.preventDefault()
        stepSection(-1)
      }
    }

    document.addEventListener('fullscreenchange', onFullscreenChange)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [fullRead, stepSection, exit, scheduleFocusPadMain])

  const sectionState = useMemo(
    () => resolveFullReadSectionState(sections, focusedHeadingId),
    [sections, focusedHeadingId]
  )

  const decreaseScale = useCallback(() => {
    setScaleIndex((i) => Math.max(0, i - 1))
  }, [])

  const increaseScale = useCallback(() => {
    setScaleIndex((i) => Math.min(FULL_READ_SCALES.length - 1, i + 1))
  }, [])

  const cycleTheme = useCallback(() => {
    setThemeChoice((prev) => {
      const idx = THEME_CYCLE_ORDER.indexOf(prev)
      return THEME_CYCLE_ORDER[(idx + 1) % THEME_CYCLE_ORDER.length]
    })
  }, [])

  const resolvedDataTheme = themeChoice === 'app' ? undefined : PRESENT_THEMES[themeChoice]

  return {
    fullRead,
    scale: FULL_READ_SCALES[scaleIndex],
    canDecreaseScale: scaleIndex > 0,
    canIncreaseScale: scaleIndex < FULL_READ_SCALES.length - 1,
    decreaseScale,
    increaseScale,
    themeChoice,
    resolvedDataTheme,
    cycleTheme,
    sectionState,
    stepPrev,
    stepNext,
    exit
  }
}
