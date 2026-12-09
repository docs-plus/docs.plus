import { announcePolite } from '@components/ui/AppLiveAnnouncer'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type Selection, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'

import { headingLabel } from '../../placeholders/headingLabel'
import { canMapDecorations, getTocId, transactionAffectsNodeType } from '../shared'
import {
  captureUnfoldContentSnapshot,
  consumeStagedSnapshot,
  mountContentIntoPleats
} from './helpers/fold-content-snapshot'
import {
  BOUNDED_HEIGHT_RATIO,
  COMPOSITOR_ONLY_TRAILING_BLOCKS,
  estimateBlockHeight,
  isFoldReducedMotion,
  MAX_ESTIMATED_HEIGHT,
  pleatCountForHeight,
  restingHeightForPleats,
  scanSectionInDoc,
  selectAnimMode
} from './helpers/fold-metrics'
import { saveFoldedIds } from './helpers/fold-storage'
import {
  createFoldWidget,
  destroyFoldWidgetDom,
  getFoldFocusRestoreSet,
  getFoldWidgetRegistry,
  readHoverLaunchSnapshot,
  resolveFoldWidgetEntry,
  stopFoldWidgetEvent,
  updateFoldWidgetAttrs
} from './helpers/fold-widget'
import { foldedSectionsAt } from './helpers/folded-sections'
import { clearFoldContentFromPleats, playPaperFoldAnimation } from './helpers/paper-fold-animator'
import type {
  ActiveFoldAnim,
  FoldAnimationMode,
  FoldAnimationPhase,
  FoldContentSnapshot,
  FoldCrinklePhase,
  FoldLiveState,
  FoldMetrics,
  FoldWidgetEntry,
  HeadingFoldMeta,
  HeadingFoldPluginOptions,
  HeadingFoldState
} from './types'

export const headingFoldPluginKey = new PluginKey<HeadingFoldState>('headingFold')

type CoreFoldState = Omit<HeadingFoldState, 'decos' | 'skipPersist' | 'announcement'>

/**
 * Drops folds of headings this edit removed. Other folds stay, even when their heading is
 * missing (on a cold load saved folds arrive before synced content).
 * Early-exits on `doc` when all tracked IDs still exist, avoiding a scan of `before`.
 */
function pruneStaleIds(state: CoreFoldState, doc: PMNode, before: PMNode): CoreFoldState {
  if (state.foldedIds.size === 0 && state.sessionOpen.size === 0) return state

  const missing = new Set<string>([...state.foldedIds, ...state.sessionOpen])
  for (let i = 0; i < doc.content.childCount; i++) {
    const node = doc.content.child(i)
    if (node.type.name === 'heading') {
      const id = getTocId(node.attrs)
      if (id && missing.delete(id) && missing.size === 0) return state
    }
  }

  // Only inspect `before` for the subset of tracked IDs not found in `doc`.
  const stale = new Set<string>()
  for (let i = 0; i < before.content.childCount; i++) {
    const node = before.content.child(i)
    if (node.type.name === 'heading') {
      const id = getTocId(node.attrs)
      if (id && missing.has(id)) {
        stale.add(id)
        if (stale.size === missing.size) break
      }
    }
  }
  if (stale.size === 0) return state

  const foldedIds = new Set<string>()
  const foldMetrics = new Map(state.foldMetrics)
  const animating = new Map(state.animating)
  for (const id of state.foldedIds) {
    if (!stale.has(id)) {
      foldedIds.add(id)
    } else {
      foldMetrics.delete(id)
      animating.delete(id)
    }
  }
  const sessionOpen = new Set<string>()
  for (const id of state.sessionOpen) {
    if (!stale.has(id)) sessionOpen.add(id)
  }
  return { foldedIds, foldMetrics, animating, sessionOpen }
}

function getAnnouncementText(doc: PMNode, headingId: string, folded: boolean): string | null {
  const scan = scanSectionInDoc(doc, headingId)
  if (!scan) return null
  const label = headingLabel({ text: scan.headingText, level: scan.headingLevel })
  return folded ? `Folded ${label}` : `Unfolded ${label}`
}

function setsDiffer(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return true
  for (const id of a) {
    if (!b.has(id)) return true
  }
  return false
}

function buildFoldDecorations(doc: PMNode, state: CoreFoldState): DecorationSet {
  const { foldedIds, foldMetrics, animating } = state
  if (foldedIds.size === 0) return DecorationSet.empty

  const decorations: Decoration[] = []
  const childCount = doc.content.childCount
  let offset = 0

  // Single-pass O(N): advancing `i` across folded body blocks skips nested headings in one walk.
  for (let i = 0; i < childCount;) {
    const child = doc.content.child(i)
    offset += child.nodeSize
    i++

    if (child.type.name !== 'heading') continue
    const tocId = getTocId(child.attrs)
    if (!tocId || !foldedIds.has(tocId)) continue

    const level = child.attrs.level as number
    const widgetPos = offset
    const hiddenNodes: Decoration[] = []
    let estimatedHeight = 0

    while (i < childCount) {
      const next = doc.content.child(i)
      if (next.type.name === 'heading' && (next.attrs.level as number) <= level) break
      hiddenNodes.push(
        Decoration.node(offset, offset + next.nodeSize, { class: 'heading-fold-hidden' })
      )
      if (estimatedHeight < MAX_ESTIMATED_HEIGHT) {
        estimatedHeight += estimateBlockHeight(next)
      }
      offset += next.nodeSize
      i++
    }

    // Skip emitting a phantom crinkle if the section body is empty (e.g. deleted remotely via Yjs).
    if (hiddenNodes.length === 0) continue

    const trailingBlocks = childCount - i
    const stored = foldMetrics.get(tocId)
    const effectiveTrailing = stored?.trailingBlocks ?? trailingBlocks
    const height = stored?.height ?? Math.min(estimatedHeight, MAX_ESTIMATED_HEIGHT)
    const foldPhase: FoldCrinklePhase = animating.get(tocId) ?? 'folded'
    const animMode = selectAnimMode(height, effectiveTrailing)
    const label = `Unfold "${headingLabel({ text: child.textContent, level })}"`

    decorations.push(
      Decoration.widget(
        widgetPos,
        (view) =>
          createFoldWidget(
            headingFoldPluginKey,
            tocId,
            height,
            effectiveTrailing,
            foldPhase,
            animMode,
            label,
            view
          ),
        {
          key: `fold-${tocId}`,
          side: 1,
          ignoreSelection: true,
          stopEvent: stopFoldWidgetEvent,
          destroy: (dom) => destroyFoldWidgetDom(dom, tocId)
        }
      ),
      ...hiddenNodes
    )
  }

  return decorations.length > 0 ? DecorationSet.create(doc, decorations) : DecorationSet.empty
}

/**
 * Resolves the final `animMode` and `openHeight` for a mounted widget and mounts per-facet
 * sanitized content slices when running in `bounded` 3D mode.
 * Also probes cold-loaded estimated sections on normal docs so wrapped single-paragraph sections
 * upgrade to 3D unfold if their true height qualifies, and downgrades tiny 1-liners to compositor.
 */
function prepareBoundedPleatMount(params: {
  view: EditorView
  id: string
  phase: FoldAnimationPhase
  entry: FoldWidgetEntry
  stagedSnapshot: FoldContentSnapshot | null
  metrics: FoldMetrics | undefined
  foldedIds: Set<string>
  initialAnimMode: FoldAnimationMode
  initialOpenHeight: number
  contentHeight: number
  restHeight: number
  trailingBlocks: number
  fromState: FoldLiveState | undefined
}): { animMode: FoldAnimationMode; openHeight: number } {
  const {
    view,
    id,
    phase,
    entry,
    stagedSnapshot,
    metrics,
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

  const alreadyMounted = Boolean(entry.stackEl.querySelector('.heading-fold-facet__content'))
  let snapshot: FoldContentSnapshot | null = phase === 'folding' ? stagedSnapshot : null
  if (!snapshot && !alreadyMounted) {
    snapshot = captureUnfoldContentSnapshot(
      view,
      id,
      entry.el,
      foldedIds,
      contentHeight,
      metrics?.topGap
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

function handleFoldBoundaryKeyDown(view: EditorView, event: KeyboardEvent): boolean {
  if (event.altKey || event.ctrlKey || event.metaKey) return false
  const { key } = event
  const pluginState = headingFoldPluginKey.getState(view.state)
  if (!pluginState || pluginState.foldedIds.size === 0) return false

  const { doc, selection } = view.state
  const { $head } = selection
  if ($head.depth === 0) return false

  // Guard editing boundaries around folded sections so Enter never traps the caret inside
  // a newly hidden paragraph and Backspace/Delete never silently merge across hidden blocks.
  if (!event.shiftKey && selection.empty) {
    const parentBlock = $head.node(1)
    const parentTocId =
      parentBlock.type.name === 'heading' ? getTocId(parentBlock.attrs) : undefined
    const isOnFoldedHeading = Boolean(parentTocId && pluginState.foldedIds.has(parentTocId))

    if (key === 'Enter' && isOnFoldedHeading && parentTocId && view.endOfTextblock('forward')) {
      const { tr } = view.state
      tr.setMeta(headingFoldPluginKey, {
        type: 'toggle',
        id: parentTocId,
        unfoldOnly: true,
        instant: isFoldReducedMotion(),
        announce: true
      } satisfies HeadingFoldMeta)
      view.dispatch(tr)
      return true
    }

    if (key === 'Delete' && isOnFoldedHeading && view.endOfTextblock('forward')) {
      return true
    }

    if (key === 'Backspace' && view.endOfTextblock('backward')) {
      const prevIndex = $head.index(0) - 1
      if (prevIndex >= 0) {
        const prevPos = $head.before(1) - doc.content.child(prevIndex).nodeSize
        if (foldedSectionsAt(doc, prevPos, pluginState.foldedIds).length > 0) return true
      }
    }
  }

  const direction =
    key === 'ArrowDown'
      ? 'down'
      : key === 'ArrowUp'
        ? 'up'
        : key === 'ArrowRight'
          ? 'forward'
          : key === 'ArrowLeft'
            ? 'backward'
            : null
  if (!direction || !view.endOfTextblock(direction)) return false

  const isForward = direction === 'down' || direction === 'forward'
  let targetPos: number
  if (isForward) {
    targetPos = $head.after(1)
    if (targetPos >= doc.content.size) return false
  } else {
    const prevIndex = $head.index(0) - 1
    if (prevIndex < 0) return false
    targetPos = $head.before(1) - doc.content.child(prevIndex).nodeSize
  }

  // Check `targetPos` directly so 1-token leaf blocks (<hr>, media atoms) at section end skip cleanly.
  const [outer] = foldedSectionsAt(doc, targetPos, pluginState.foldedIds)
  if (!outer) return false

  let nextSel: Selection
  if (isForward) {
    if (outer.to >= doc.content.size) return true
    const near = TextSelection.near(doc.resolve(Math.min(outer.to + 1, doc.content.size)), 1)
    nextSel = event.shiftKey ? TextSelection.between(selection.$anchor, near.$head) : near
  } else {
    const near = TextSelection.near(doc.resolve(outer.headingEnd), -1)
    nextSel = event.shiftKey ? TextSelection.between(selection.$anchor, near.$head) : near
  }

  view.dispatch(view.state.tr.setSelection(nextSel).scrollIntoView())
  return true
}

export function createHeadingFoldPlugin(
  options: HeadingFoldPluginOptions
): Plugin<HeadingFoldState> {
  return new Plugin<HeadingFoldState>({
    key: headingFoldPluginKey,

    state: {
      init(_, { doc }): HeadingFoldState {
        const base: CoreFoldState = {
          foldedIds: new Set(options.initialFoldedIds),
          foldMetrics: new Map(),
          animating: new Map(),
          sessionOpen: new Set()
        }
        return {
          ...base,
          decos: buildFoldDecorations(doc, base),
          skipPersist: false,
          announcement: null
        }
      },

      apply(tr, prev): HeadingFoldState {
        const clearAnnounce = () => (prev.announcement ? { ...prev, announcement: null } : prev)
        const meta = tr.getMeta(headingFoldPluginKey) as HeadingFoldMeta | undefined

        if (meta) {
          if (meta.type === 'toggle' && meta.id) {
            const { id } = meta
            const prevPhase = prev.animating.get(id)
            const isFolded = prev.foldedIds.has(id)

            // Crinkle click is unfold-only; ignore if already unfolding or already open.
            if (meta.unfoldOnly && (prevPhase === 'unfolding' || !isFolded)) {
              return clearAnnounce()
            }

            const instant = meta.instant ?? isFoldReducedMotion()
            const foldedIds = new Set(prev.foldedIds)
            const foldMetrics = new Map(prev.foldMetrics)
            const animating = new Map(prev.animating)
            const sessionOpen = new Set(prev.sessionOpen)
            // A hand toggle owns this section's saved state again.
            sessionOpen.delete(id)

            // Mid-animation reversal: flip phase smoothly without rebuilding DecorationSet.
            if (prevPhase) {
              const becomingFolded = prevPhase === 'unfolding'
              const announcement = meta.announce ? { id, folded: becomingFolded } : null

              if (instant) {
                animating.delete(id)
                if (!becomingFolded) {
                  foldedIds.delete(id)
                  foldMetrics.delete(id)
                  const base = { foldedIds, foldMetrics, animating, sessionOpen }
                  return {
                    ...base,
                    decos: buildFoldDecorations(tr.doc, base),
                    skipPersist: prev.skipPersist,
                    announcement
                  }
                }
                return {
                  foldedIds,
                  foldMetrics,
                  animating,
                  sessionOpen,
                  decos: prev.decos,
                  skipPersist: prev.skipPersist,
                  announcement
                }
              }

              animating.set(id, becomingFolded ? 'folding' : 'unfolding')
              return {
                foldedIds,
                foldMetrics,
                animating,
                sessionOpen,
                decos: prev.decos,
                skipPersist: prev.skipPersist,
                announcement
              }
            }

            if (isFolded) {
              const announcement = meta.announce ? { id, folded: false } : null
              if (instant) {
                foldedIds.delete(id)
                foldMetrics.delete(id)
                const base = { foldedIds, foldMetrics, animating, sessionOpen }
                return {
                  ...base,
                  decos: buildFoldDecorations(tr.doc, base),
                  skipPersist: prev.skipPersist,
                  announcement
                }
              }

              // Populate metrics for cold-loaded / filter-folded sections without DOM reads.
              if (!foldMetrics.has(id)) {
                const scan = scanSectionInDoc(tr.doc, id)
                if (scan) {
                  foldMetrics.set(id, {
                    height: scan.estimatedHeight,
                    trailingBlocks: scan.trailingBlocks,
                    estimated: true
                  })
                }
              }

              animating.set(id, 'unfolding')
              // Hidden blocks and widget position stay identical during unfold — reuse decos!
              return {
                foldedIds,
                foldMetrics,
                animating,
                sessionOpen,
                decos: prev.decos,
                skipPersist: prev.skipPersist,
                announcement
              }
            }

            // Folding from open state
            let height = meta.contentHeight
            let trailingBlocks = meta.trailingBlocks
            if (height === undefined || trailingBlocks === undefined) {
              const scan = scanSectionInDoc(tr.doc, id)
              if (!scan || scan.bodyCount === 0) return clearAnnounce()
              height = height ?? scan.estimatedHeight
              trailingBlocks = trailingBlocks ?? scan.trailingBlocks
            }

            foldedIds.add(id)
            foldMetrics.set(id, { height, trailingBlocks, topGap: meta.topGap })
            if (!instant) animating.set(id, 'folding')

            const base = { foldedIds, foldMetrics, animating, sessionOpen }
            return {
              ...base,
              decos: buildFoldDecorations(tr.doc, base),
              skipPersist: prev.skipPersist,
              announcement: meta.announce ? { id, folded: true } : null
            }
          }

          if (meta.type === 'endAnimation' && meta.id) {
            const phase = prev.animating.get(meta.id)
            if (!phase || (meta.expectedPhase && phase !== meta.expectedPhase)) {
              return clearAnnounce()
            }

            const animating = new Map(prev.animating)
            animating.delete(meta.id)

            if (phase === 'folding') {
              // Widget stays mounted with stable key; hidden nodes unchanged — skip DecorationSet rebuild!
              return { ...prev, animating, announcement: null }
            }

            const foldedIds = new Set(prev.foldedIds)
            const foldMetrics = new Map(prev.foldMetrics)
            foldedIds.delete(meta.id)
            foldMetrics.delete(meta.id)
            const base = { foldedIds, foldMetrics, animating, sessionOpen: prev.sessionOpen }
            return {
              ...base,
              decos: buildFoldDecorations(tr.doc, base),
              skipPersist: prev.skipPersist,
              announcement: null
            }
          }

          if (meta.type === 'set' && meta.ids) {
            const nextIds = new Set(meta.ids)
            const sessionOpen = new Set<string>()
            for (const id of prev.sessionOpen) {
              if (!nextIds.has(id)) sessionOpen.add(id)
            }
            const base: CoreFoldState = {
              foldedIds: nextIds,
              foldMetrics: new Map(),
              animating: new Map(),
              sessionOpen
            }
            return {
              ...base,
              decos: buildFoldDecorations(tr.doc, base),
              skipPersist: meta.persist === false,
              announcement: null
            }
          }

          // No animation, so the target shows before the scroll. Under a Filter or Find
          // fold layout the opened ids are not saved folds, so they stay out of sessionOpen.
          if (meta.type === 'reveal') {
            const foldedIds = new Set<string>()
            for (const id of prev.foldedIds) {
              if (!meta.ids.has(id)) foldedIds.add(id)
            }
            const foldMetrics = new Map(prev.foldMetrics)
            const animating = new Map(prev.animating)
            for (const id of meta.ids) {
              foldMetrics.delete(id)
              animating.delete(id)
            }
            const sessionOpen = prev.skipPersist
              ? prev.sessionOpen
              : new Set([...prev.sessionOpen, ...meta.ids])
            const base = { foldedIds, foldMetrics, animating, sessionOpen }
            return {
              ...base,
              decos: buildFoldDecorations(tr.doc, base),
              skipPersist: prev.skipPersist,
              announcement: null
            }
          }
        }

        if (!tr.docChanged) return clearAnnounce()

        if (canMapDecorations(tr, tr.before) || !transactionAffectsNodeType(tr, 'heading')) {
          if (prev.foldedIds.size === 0) return clearAnnounce()
          // A Yjs change (remote, undo, redo) replaces whole top-level blocks. That drops
          // their hidden node decoration, so the block would show. Rebuild on any drop.
          let dropped = false
          const decos = prev.decos.map(tr.mapping, tr.doc, {
            onRemove: () => {
              dropped = true
            }
          })
          if (!dropped) return { ...prev, decos, announcement: null }
        }

        const pruned = pruneStaleIds(prev, tr.doc, tr.before)
        return {
          ...pruned,
          decos: buildFoldDecorations(tr.doc, pruned),
          skipPersist: prev.skipPersist,
          announcement: null
        }
      }
    },

    // Safety net: if a raw toggle meta folds a section containing the active selection,
    // lift the caret onto the still-visible heading line so typing never edits hidden nodes.
    appendTransaction(transactions, _oldState, newState) {
      const state = headingFoldPluginKey.getState(newState)
      if (!state || state.foldedIds.size === 0) return null

      const foldedNow = transactions.some((tr) => {
        const meta = tr.getMeta(headingFoldPluginKey) as HeadingFoldMeta | undefined
        return meta?.type === 'toggle' && state.foldedIds.has(meta.id)
      })
      if (!foldedNow) return null

      const { from, to } = newState.selection
      const [outerFrom] = foldedSectionsAt(newState.doc, from, state.foldedIds)
      const [outerTo] =
        from === to ? [outerFrom] : foldedSectionsAt(newState.doc, to, state.foldedIds)
      const outer = outerFrom ?? outerTo
      if (!outer) return null

      return newState.tr.setSelection(
        TextSelection.near(newState.doc.resolve(outer.headingEnd), -1)
      )
    },

    props: {
      decorations(state) {
        return headingFoldPluginKey.getState(state)?.decos ?? DecorationSet.empty
      },
      handleKeyDown: handleFoldBoundaryKeyDown
    },

    // Tiptap's unmount and mount rebuild the view (and createView reconfigures plugins) while
    // ProseMirror preserves keyed widget DOM nodes; lifecycle timers live per plugin view while
    // widget registries live per EditorView at module scope.
    view(editorView) {
      let destroyed = false
      const registry = getFoldWidgetRegistry(editorView)
      const focusRestore = getFoldFocusRestoreSet(editorView)
      const activeAnims = new Map<string, ActiveFoldAnim>()
      const liveOpenHeights = new Map<string, number>()

      const initial = headingFoldPluginKey.getState(editorView.state)
      let prevDoc = editorView.state.doc
      let prevFoldedIds = initial?.foldedIds ?? new Set<string>()
      let prevAnimating = initial?.animating ?? new Map<string, FoldAnimationPhase>()

      const cancelAnim = (id: string) => {
        const active = activeAnims.get(id)
        if (!active) return
        active.handle.cancel()
        activeAnims.delete(id)
      }

      const syncFoldedHeadingLabels = (view: EditorView, doc: PMNode, foldedIds: Set<string>) => {
        if (foldedIds.size === 0) return
        for (let i = 0; i < doc.content.childCount; i++) {
          const child = doc.content.child(i)
          if (child.type.name !== 'heading') continue
          const id = getTocId(child.attrs)
          if (!id || !foldedIds.has(id)) continue
          const entry = resolveFoldWidgetEntry(view, registry, id)
          if (!entry) continue
          const nextLabel = `Unfold "${headingLabel({ text: child.textContent, level: child.attrs.level as number })}"`
          if (entry.el.getAttribute('aria-label') !== nextLabel) {
            entry.el.setAttribute('aria-label', nextLabel)
            if (entry.el.dataset.foldPhase === 'folded') entry.el.title = nextLabel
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

      const startFoldAnimation = (
        view: EditorView,
        id: string,
        phase: FoldAnimationPhase,
        entry: FoldWidgetEntry | undefined,
        metrics: FoldMetrics | undefined,
        foldedIds: Set<string>,
        fromState?: FoldLiveState,
        fromVisualHeight?: number,
        fromShadeOpacity?: number
      ) => {
        cancelAnim(id)
        // Consume any staged snapshot unconditionally so compositor / unmounted paths never leak DOM.
        const stagedSnapshot = phase === 'folding' ? consumeStagedSnapshot(view, id) : null
        const contentHeight = metrics?.height ?? 140
        const trailingBlocks = metrics?.trailingBlocks ?? 0
        const pleats = entry?.pleatCount || pleatCountForHeight(contentHeight)
        const restHeight = restingHeightForPleats(pleats)
        const initialAnimMode = selectAnimMode(contentHeight, trailingBlocks)

        const finish = () => {
          if (destroyed) return
          activeAnims.delete(id)
          const { tr } = view.state
          tr.setMeta(headingFoldPluginKey, {
            type: 'endAnimation',
            id,
            expectedPhase: phase
          } satisfies HeadingFoldMeta)
          view.dispatch(tr)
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
          foldedIds,
          initialAnimMode,
          initialOpenHeight: fromState?.openHeight ?? liveOpenHeights.get(id) ?? contentHeight,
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
          fromShadeOpacity,
          onComplete: finish
        })
        activeAnims.set(id, { el: entry.el, phase, handle })
      }

      // The old plugin view's destroy cleared its animations, so finish what it left mid-animation.
      for (const [id, phase] of prevAnimating) {
        const entry = resolveFoldWidgetEntry(editorView, registry, id)
        startFoldAnimation(
          editorView,
          id,
          phase,
          entry,
          initial?.foldMetrics.get(id),
          prevFoldedIds
        )
      }

      return {
        update(view) {
          const currentState = headingFoldPluginKey.getState(view.state)
          if (!currentState) return

          const { foldedIds, foldMetrics, animating, announcement } = currentState

          if (announcement) {
            const msg = getAnnouncementText(view.state.doc, announcement.id, announcement.folded)
            if (msg) announcePolite(msg)
          }

          if (view.state.doc !== prevDoc) {
            prevDoc = view.state.doc
            syncFoldedHeadingLabels(view, view.state.doc, foldedIds)
          }

          // O(1) reference-equality fast path: typing/selection edits pay zero Set/Map scans.
          if (foldedIds === prevFoldedIds && animating === prevAnimating) return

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

            const metrics = foldMetrics.get(id)
            const height = metrics?.height ?? 140
            const animMode = selectAnimMode(height, metrics?.trailingBlocks ?? 0)
            let fromState: FoldLiveState | undefined
            let fromVisualHeight: number | undefined
            let fromShadeOpacity: number | undefined

            if (entry) {
              if (prevPhase && prevPhase !== phase) {
                entry.hover.reset()
                fromState = active?.handle.getCurrentState()
              } else if (!prevPhase && phase === 'unfolding') {
                const launch = readHoverLaunchSnapshot(entry)
                fromVisualHeight = launch.height
                fromShadeOpacity = launch.shade
              } else {
                entry.hover.reset()
              }
              const existingLabel = entry.el.getAttribute('aria-label') ?? 'Unfold section'
              updateFoldWidgetAttrs(entry, height, phase, animMode, existingLabel)
            }

            startFoldAnimation(
              view,
              id,
              phase,
              entry,
              metrics,
              foldedIds,
              fromState,
              fromVisualHeight,
              fromShadeOpacity
            )
          }

          if (setsDiffer(foldedIds, prevFoldedIds)) {
            options.onFoldChange?.(foldedIds)
            if (!currentState.skipPersist) {
              const { sessionOpen } = currentState
              saveFoldedIds(
                options.documentId,
                sessionOpen.size ? new Set([...foldedIds, ...sessionOpen]) : foldedIds
              )
            }
          }

          prevFoldedIds = foldedIds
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
  })
}
