import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, TextSelection, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

import { headingLabel } from '../../placeholders/headingLabel'
import { canMapDecorations, getTocId, transactionAffectsNodeType } from '../shared'
import {
  applyFoldOps,
  createInitialFoldCore,
  FOLD_CARET_LIFT_META,
  getFoldOps,
  headingFoldPluginKey,
  pruneStaleIds,
  resetMetricsForDocSwap
} from './fold-state'
import { createFoldViewController } from './fold-view-controller'
import { handleFoldBoundaryKeyDown } from './helpers/fold-keyboard'
import { estimateSectionHeightFromIndex, selectAnimMode } from './helpers/fold-metrics'
import { createFoldWidget, destroyFoldWidgetDom, stopFoldWidgetEvent } from './helpers/fold-widget'
import { foldedSectionsAt } from './helpers/folded-sections'
import type {
  FoldCoreState,
  FoldCrinklePhase,
  HeadingFoldPluginOptions,
  HeadingFoldState
} from './types'

function buildFoldDecorations(
  doc: PMNode,
  state: Pick<HeadingFoldState, 'foldedIds' | 'foldMetrics' | 'animating'>
): DecorationSet {
  const { foldedIds, foldMetrics, animating } = state
  if (foldedIds.size === 0) return DecorationSet.empty

  const decorations: Decoration[] = []
  const childCount = doc.content.childCount
  let offset = 0

  // Single-pass O(N): advancing `i` across folded body blocks skips nested headings in one walk.
  for (let i = 0; i < childCount;) {
    const headingIdx = i
    const child = doc.content.child(i)
    offset += child.nodeSize
    i++

    if (child.type.name !== 'heading') continue
    const tocId = getTocId(child.attrs)
    if (!tocId || !foldedIds.has(tocId)) continue

    const level = child.attrs.level as number
    const widgetPos = offset
    const hiddenNodes: Decoration[] = []

    while (i < childCount) {
      const next = doc.content.child(i)
      if (next.type.name === 'heading' && (next.attrs.level as number) <= level) break
      hiddenNodes.push(
        Decoration.node(offset, offset + next.nodeSize, { class: 'heading-fold-hidden' })
      )
      offset += next.nodeSize
      i++
    }

    // Skip emitting a phantom crinkle if the section body is empty (e.g. deleted remotely via Yjs).
    if (hiddenNodes.length === 0) continue

    const trailingBlocks = childCount - i
    const stored = foldMetrics.get(tocId)
    const effectiveTrailing = stored?.trailingBlocks ?? trailingBlocks
    const height =
      stored?.height ?? estimateSectionHeightFromIndex(doc, headingIdx, tocId, level, foldedIds)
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

function tryMapDecorations(
  tr: Transaction,
  prevDecos: DecorationSet,
  hasFolded: boolean
): DecorationSet | null {
  if (
    tr.doc.content.childCount !== tr.before.content.childCount ||
    (!canMapDecorations(tr, tr.before) && transactionAffectsNodeType(tr, 'heading'))
  ) {
    return null
  }
  if (!hasFolded) return DecorationSet.empty
  // A Yjs change (remote, undo, redo) replaces whole top-level blocks. That drops
  // their hidden node decoration, so the block would show. Rebuild on any drop.
  let dropped = false
  const mapped = prevDecos.map(tr.mapping, tr.doc, {
    onRemove: () => {
      dropped = true
    }
  })
  return dropped ? null : mapped
}

function mapOrRebuildDecorations(
  tr: Transaction,
  prevDecos: DecorationSet,
  nextCore: FoldCoreState
): DecorationSet {
  return (
    tryMapDecorations(tr, prevDecos, nextCore.foldedIds.size > 0) ??
    buildFoldDecorations(tr.doc, nextCore)
  )
}

export function createHeadingFoldPlugin(
  options: HeadingFoldPluginOptions
): Plugin<HeadingFoldState> {
  const pruneStale = options.pruneStale ?? true

  return new Plugin<HeadingFoldState>({
    key: headingFoldPluginKey,

    state: {
      init(_, { doc }): HeadingFoldState {
        const initial = createInitialFoldCore(options.initialFoldedIds)
        return {
          ...initial,
          decos: buildFoldDecorations(doc, initial),
          announcement: null
        }
      },

      apply(tr, prev): HeadingFoldState {
        const clearAnnounce = () => (prev.announcement ? { ...prev, announcement: null } : prev)
        const ops = getFoldOps(tr)

        if (!ops) {
          if (!tr.docChanged) return clearAnnounce()

          const mapped = tryMapDecorations(tr, prev.decos, prev.foldedIds.size > 0)
          if (mapped) {
            return mapped === prev.decos
              ? clearAnnounce()
              : { ...prev, decos: mapped, announcement: null }
          }

          const nextCore = pruneStale
            ? pruneStaleIds(prev, tr.doc, tr.before)
            : resetMetricsForDocSwap(prev)
          return {
            ...nextCore,
            decos: buildFoldDecorations(tr.doc, nextCore),
            announcement: null
          }
        }

        const docBase = tr.docChanged
          ? pruneStale
            ? pruneStaleIds(prev, tr.doc, tr.before)
            : resetMetricsForDocSwap(prev)
          : prev

        const { core, announcement, needsDecoRebuild, changed } = applyFoldOps(
          prev,
          docBase,
          ops,
          tr.doc
        )

        if (!changed && !tr.docChanged) return clearAnnounce()

        const decos = needsDecoRebuild
          ? buildFoldDecorations(tr.doc, core)
          : tr.docChanged
            ? mapOrRebuildDecorations(tr, prev.decos, core)
            : prev.decos

        return { ...core, decos, announcement }
      }
    },

    // Single unified caret lift:
    // - Whenever folds grow (toggle, foldAll, filter override, history override, Find close),
    //   lift ANY selection (collapsed or range) whose `from` or `to` falls inside a folded body.
    // - Whenever folds didn't grow and a collapsed selection moved into a folded body, lift it
    //   while leaving non-empty range selections (e.g. Cmd+A) untouched.
    appendTransaction(transactions, oldState, newState) {
      if (transactions.some((tr) => tr.getMeta(FOLD_CARET_LIFT_META))) return null

      const nextState = headingFoldPluginKey.getState(newState)
      if (!nextState || nextState.foldedIds.size === 0) return null

      const prevState = headingFoldPluginKey.getState(oldState)
      let foldsGrew = false
      if (!prevState) {
        foldsGrew = true
      } else if (nextState.foldedIds !== prevState.foldedIds) {
        for (const id of nextState.foldedIds) {
          if (!prevState.foldedIds.has(id)) {
            foldsGrew = true
            break
          }
        }
      }

      const collapsedSelectionMoved =
        !foldsGrew && newState.selection.empty && transactions.some((tr) => tr.selectionSet)

      if (!foldsGrew && !collapsedSelectionMoved) return null

      const { from, to } = newState.selection
      const [outerFrom] = foldedSectionsAt(newState.doc, from, nextState.foldedIds)
      const [outerTo] =
        from === to ? [outerFrom] : foldedSectionsAt(newState.doc, to, nextState.foldedIds)
      const outer = outerFrom ?? outerTo
      if (!outer) return null

      return newState.tr
        .setSelection(TextSelection.near(newState.doc.resolve(outer.headingEnd), -1))
        .setMeta(FOLD_CARET_LIFT_META, true)
    },

    props: {
      decorations(state) {
        return headingFoldPluginKey.getState(state)?.decos ?? DecorationSet.empty
      },
      handleKeyDown: (view, event) => handleFoldBoundaryKeyDown(headingFoldPluginKey, view, event)
    },

    view: (editorView) => createFoldViewController(editorView, options)
  })
}
