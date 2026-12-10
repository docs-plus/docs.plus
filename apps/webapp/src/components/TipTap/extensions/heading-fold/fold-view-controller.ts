import { announcePolite } from '@components/ui/AppLiveAnnouncer'
import type { Node as PMNode } from '@tiptap/pm/model'
import { type PluginView, TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

import { headingLabel } from '../../placeholders/headingLabel'
import { getTocId, setsDiffer } from '../shared'
import {
  EMPTY_ANIMATING,
  EMPTY_METRICS,
  EMPTY_SET,
  endFoldAnimation,
  headingFoldPluginKey
} from './fold-state'
import {
  captureUnfoldContentSnapshot,
  consumeStagedSnapshot,
  hasDirectMountedFacetContent,
  mountContentIntoPleats
} from './helpers/fold-content-snapshot'
import {
  BOUNDED_HEIGHT_RATIO,
  COMPOSITOR_ONLY_TRAILING_BLOCKS,
  pleatCountForHeight,
  restingHeightForPleats,
  scanSectionInDoc,
  selectAnimMode
} from './helpers/fold-metrics'
import { saveFoldedIds } from './helpers/fold-storage'
import {
  getFoldFocusRestoreSet,
  getFoldWidgetRegistry,
  readHoverLaunchSnapshot,
  resolveFoldWidgetEntry,
  updateFoldWidgetAttrs
} from './helpers/fold-widget'
import { clearFoldContentFromPleats, playPaperFoldAnimation } from './helpers/paper-fold-animator'
import type {
  ActiveFoldAnim,
  FoldAnimationMode,
  FoldAnimationPhase,
  FoldContentSnapshot,
  FoldLiveState,
  FoldMetrics,
  FoldWidgetEntry,
  HeadingFoldPluginOptions
} from './types'

interface PrepareBoundedPleatParams {
  view: EditorView
  id: string
  phase: FoldAnimationPhase
  entry: FoldWidgetEntry
  stagedSnapshot: FoldContentSnapshot | null
  metrics: FoldMetrics | undefined
  foldMetrics: ReadonlyMap<string, FoldMetrics>
  foldedIds: ReadonlySet<string>
  initialAnimMode: FoldAnimationMode
  initialOpenHeight: number
  contentHeight: number
  restHeight: number
  trailingBlocks: number
  fromState: FoldLiveState | undefined
}

interface StartFoldAnimationOptions {
  view: EditorView
  id: string
  phase: FoldAnimationPhase
  entry: FoldWidgetEntry | undefined
  metrics: FoldMetrics | undefined
  foldMetrics: ReadonlyMap<string, FoldMetrics>
  foldedIds: ReadonlySet<string>
  prevPhase?: FoldAnimationPhase
  active?: ActiveFoldAnim
  syncWidgetAttrs?: boolean
}

function getAnnouncementText(doc: PMNode, headingId: string, folded: boolean): string | null {
  const scan = scanSectionInDoc(doc, headingId)
  if (!scan) return null
  const label = headingLabel({ text: scan.headingText, level: scan.headingLevel })
  return folded ? `Folded ${label}` : `Unfolded ${label}`
}

/**
 * Resolves the final `animMode` and `openHeight` for a mounted widget and mounts per-facet
 * sanitized content slices when running in `bounded` 3D mode.
 * Also probes cold-loaded estimated sections on normal docs so wrapped single-paragraph sections
 * upgrade to 3D unfold if their true height qualifies, and downgrades tiny 1-liners to compositor.
 */
function prepareBoundedPleatMount(params: PrepareBoundedPleatParams): {
  animMode: FoldAnimationMode
  openHeight: number
} {
  const {
    view,
    id,
    phase,
    entry,
    stagedSnapshot,
    metrics,
    foldMetrics,
    foldedIds,
    contentHeight,
    restHeight,
    trailingBlocks,
    fromState
  } = params

  let animMode = params.initialAnimMode
  let openHeight = params.initialOpenHeight

  const shouldProbeColdUnfold =
    phase === 'unfolding' &&
    animMode === 'compositor' &&
    Boolean(metrics?.estimated) &&
    trailingBlocks <= COMPOSITOR_ONLY_TRAILING_BLOCKS &&
    !fromState

  if (animMode !== 'bounded' && !shouldProbeColdUnfold) {
    return { animMode, openHeight }
  }

  const alreadyMounted = hasDirectMountedFacetContent(entry.stackEl)
  let snapshot: FoldContentSnapshot | null = phase === 'folding' ? stagedSnapshot : null
  if (!snapshot && !alreadyMounted) {
    snapshot = captureUnfoldContentSnapshot(
      view,
      id,
      entry.el,
      foldedIds,
      contentHeight,
      metrics?.topGap,
      foldMetrics
    )
  }

  if (snapshot) {
    openHeight = snapshot.openHeight
    entry.el.style.setProperty('--fold-content-height', `${Math.round(openHeight)}px`)
    if (phase === 'folding' || openHeight >= restHeight * BOUNDED_HEIGHT_RATIO || fromState) {
      if (animMode !== 'bounded') {
        animMode = 'bounded'
        entry.el.dataset.foldAnim = 'bounded'
      }
      mountContentIntoPleats(entry.stackEl, entry.pleatCount, openHeight, snapshot)
    }
  }

  if (openHeight < restHeight * BOUNDED_HEIGHT_RATIO && !fromState) {
    clearFoldContentFromPleats(entry.el, entry.stackEl)
    animMode = 'compositor'
    entry.el.dataset.foldAnim = 'compositor'
  }

  return { animMode, openHeight }
}

/**
 * Per-view lifecycle controller for fold crinkle widgets. Tiptap's unmount/mount rebuilds the
 * view while ProseMirror preserves keyed widget DOM nodes; active animations live per plugin view
 * while widget registries live per EditorView at module scope.
 */
export function createFoldViewController(
  editorView: EditorView,
  options: Pick<HeadingFoldPluginOptions, 'documentId' | 'onFoldChange'>
): PluginView {
  let destroyed = false
  const registry = getFoldWidgetRegistry(editorView)
  const focusRestore = getFoldFocusRestoreSet(editorView)
  const activeAnims = new Map<string, ActiveFoldAnim>()
  const liveOpenHeights = new Map<string, number>()

  const initial = headingFoldPluginKey.getState(editorView.state)
  let prevDoc = editorView.state.doc
  let prevFoldedIds: ReadonlySet<string> = initial?.foldedIds ?? EMPTY_SET
  let prevBaseFolded: ReadonlySet<string> = initial?.baseFolded ?? EMPTY_SET
  let prevAnimating: ReadonlyMap<string, FoldAnimationPhase> = initial?.animating ?? EMPTY_ANIMATING

  const cancelAnim = (id: string) => {
    const active = activeAnims.get(id)
    if (!active) return
    active.handle.cancel()
    activeAnims.delete(id)
  }

  const syncFoldedHeadingLabels = (
    view: EditorView,
    doc: PMNode,
    foldedIds: ReadonlySet<string>
  ) => {
    if (foldedIds.size === 0) return
    const childCount = doc.content.childCount
    // Skip hidden nested folded headings so typing never triggers DOM fallback lookups on unmounted widgets.
    for (let i = 0; i < childCount;) {
      const child = doc.content.child(i)
      i++
      if (child.type.name !== 'heading') continue
      const id = getTocId(child.attrs)
      if (!id || !foldedIds.has(id)) continue

      const level = child.attrs.level as number
      const entry = resolveFoldWidgetEntry(view, registry, id)
      if (entry) {
        const nextLabel = `Unfold "${headingLabel({ text: child.textContent, level })}"`
        if (entry.el.getAttribute('aria-label') !== nextLabel) {
          entry.el.setAttribute('aria-label', nextLabel)
          if (entry.el.dataset.foldPhase === 'folded') entry.el.title = nextLabel
        }
      }
      while (i < childCount) {
        const next = doc.content.child(i)
        if (next.type.name === 'heading' && (next.attrs.level as number) <= level) break
        i++
      }
    }
  }

  const restoreFocusAfterUnfold = (view: EditorView, id: string) => {
    if (!focusRestore.delete(id)) return
    if (view.editable) {
      const scan = scanSectionInDoc(view.state.doc, id)
      if (scan && scan.bodyCount > 0) {
        const target = Math.min(scan.headingEnd + 1, view.state.doc.content.size)
        view.dispatch(
          view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(target), 1))
        )
      }
      view.focus()
    } else {
      view.dom.closest<HTMLElement>('main')?.focus({ preventScroll: true })
    }
  }

  const startFoldAnimation = ({
    view,
    id,
    phase,
    entry,
    metrics,
    foldMetrics,
    foldedIds,
    prevPhase,
    active,
    syncWidgetAttrs = false
  }: StartFoldAnimationOptions) => {
    const isReversal = Boolean(prevPhase && prevPhase !== phase)
    let fromState: FoldLiveState | undefined
    let fromVisualHeight: number | undefined
    let fromBackShade: number | undefined
    let fromFrontShade: number | undefined

    if (entry && syncWidgetAttrs) {
      if (isReversal) {
        entry.hover.reset()
        fromState = active?.handle.getCurrentState()
      } else if (!prevPhase && phase === 'unfolding') {
        const launch = readHoverLaunchSnapshot(entry)
        fromVisualHeight = launch.height
        fromBackShade = launch.backShade
        fromFrontShade = launch.frontShade
      } else {
        entry.hover.reset()
      }
    }

    cancelAnim(id)
    // Consume any staged snapshot unconditionally so compositor / unmounted paths never leak DOM.
    const stagedSnapshot = phase === 'folding' ? consumeStagedSnapshot(view, id) : null
    const contentHeight = metrics?.height ?? 140
    const trailingBlocks = metrics?.trailingBlocks ?? 0
    const effectiveHeight = fromState?.openHeight ?? liveOpenHeights.get(id) ?? contentHeight
    const initialAnimMode: FoldAnimationMode =
      (fromState || isReversal) && entry?.el.dataset.foldLive === 'true'
        ? 'bounded'
        : selectAnimMode(effectiveHeight, trailingBlocks)

    if (entry && syncWidgetAttrs) {
      if (isReversal) {
        // Keep existing mounted pleats intact on mid-flight reversal so fromState.pleatThetas matches.
        entry.el.dataset.foldPhase = phase
        entry.el.dataset.foldAnim = initialAnimMode
        entry.el.setAttribute('aria-expanded', phase === 'unfolding' ? 'true' : 'false')
        entry.el.removeAttribute('title')
      } else {
        const existingLabel = entry.el.getAttribute('aria-label') ?? 'Unfold section'
        updateFoldWidgetAttrs(entry, effectiveHeight, phase, initialAnimMode, existingLabel)
      }
    }

    const pleats = entry?.pleatCount || pleatCountForHeight(effectiveHeight)
    const restHeight = restingHeightForPleats(pleats)

    const finish = () => {
      if (destroyed) return
      activeAnims.delete(id)
      view.dispatch(endFoldAnimation(view.state.tr, id, phase))
    }

    if (!entry) {
      // Nested folded heading or unmounted widget: settle via fallback timer.
      const timer = setTimeout(finish, 340)
      activeAnims.set(id, {
        el: null,
        phase,
        handle: {
          cancel: () => clearTimeout(timer),
          getCurrentState: () => ({
            openHeight: contentHeight,
            totalHeight: restHeight,
            pleatThetas: Array.from({ length: pleats }, () => 0.8)
          })
        }
      })
      return
    }

    const { animMode, openHeight } = prepareBoundedPleatMount({
      view,
      id,
      phase,
      entry,
      stagedSnapshot,
      metrics,
      foldMetrics,
      foldedIds,
      initialAnimMode,
      initialOpenHeight: effectiveHeight,
      contentHeight,
      restHeight,
      trailingBlocks,
      fromState
    })

    liveOpenHeights.set(id, openHeight)
    const handle = playPaperFoldAnimation({
      el: entry.el,
      stackEl: entry.stackEl,
      direction: phase,
      openHeight,
      restHeight,
      pleatCount: entry.pleatCount,
      animMode,
      fromState,
      fromVisualHeight,
      fromBackShade,
      fromFrontShade,
      onComplete: finish
    })
    activeAnims.set(id, { el: entry.el, phase, handle })
  }

  // The old plugin view's destroy cleared its animations, so finish what it left mid-animation.
  for (const [id, phase] of prevAnimating) {
    startFoldAnimation({
      view: editorView,
      id,
      phase,
      entry: resolveFoldWidgetEntry(editorView, registry, id),
      metrics: initial?.foldMetrics.get(id),
      foldMetrics: initial?.foldMetrics ?? EMPTY_METRICS,
      foldedIds: prevFoldedIds
    })
  }

  return {
    update(view) {
      const currentState = headingFoldPluginKey.getState(view.state)
      if (!currentState) return

      const { foldedIds, baseFolded, foldMetrics, animating, announcement } = currentState

      if (announcement) {
        const msg = getAnnouncementText(view.state.doc, announcement.id, announcement.folded)
        if (msg) announcePolite(msg)
      }

      if (view.state.doc !== prevDoc) {
        prevDoc = view.state.doc
        syncFoldedHeadingLabels(view, view.state.doc, foldedIds)
      }

      // O(1) reference-equality fast path: typing/selection edits pay zero Set/Map scans.
      if (
        foldedIds === prevFoldedIds &&
        animating === prevAnimating &&
        baseFolded === prevBaseFolded
      ) {
        return
      }

      // Cancel animations that left `animating`, strip transient clones, and settle DOM.
      for (const [id, prevPhase] of prevAnimating) {
        if (animating.has(id)) continue
        cancelAnim(id)
        liveOpenHeights.delete(id)
        if (foldedIds.has(id)) {
          const entry = resolveFoldWidgetEntry(view, registry, id)
          if (entry) {
            clearFoldContentFromPleats(entry.el, entry.stackEl)
            entry.el.dataset.foldPhase = 'folded'
            entry.el.setAttribute('aria-expanded', 'false')
            const label = entry.el.getAttribute('aria-label')
            if (label) entry.el.title = label
          }
        } else if (prevPhase === 'unfolding') {
          restoreFocusAfterUnfold(view, id)
        }
      }

      // Handle instant (reduced-motion) keyboard unfold that bypassed `animating`.
      for (const id of [...focusRestore]) {
        if (!foldedIds.has(id) && !animating.has(id)) {
          restoreFocusAfterUnfold(view, id)
        }
      }

      // Start, reverse, or rebind active animations on reused widgets.
      for (const [id, phase] of animating) {
        const prevPhase = prevAnimating.get(id)
        const entry = resolveFoldWidgetEntry(view, registry, id)
        const active = activeAnims.get(id)
        if (prevPhase === phase && active?.el === (entry?.el ?? null)) continue

        startFoldAnimation({
          view,
          id,
          phase,
          entry,
          metrics: foldMetrics.get(id),
          foldMetrics,
          foldedIds,
          prevPhase,
          active,
          syncWidgetAttrs: true
        })
      }

      if (foldedIds !== prevFoldedIds && setsDiffer(foldedIds, prevFoldedIds)) {
        options.onFoldChange?.(foldedIds)
      }
      if (baseFolded !== prevBaseFolded) {
        saveFoldedIds(options.documentId, baseFolded)
      }

      prevFoldedIds = foldedIds
      prevBaseFolded = baseFolded
      prevAnimating = animating
    },

    destroy() {
      destroyed = true
      for (const id of [...activeAnims.keys()]) cancelAnim(id)
      for (const entry of registry.values()) entry.hover.reset()
      liveOpenHeights.clear()
    }
  }
}
