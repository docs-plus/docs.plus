import { Extension } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

import { createHeadingFoldPlugin, headingFoldPluginKey } from './heading-fold-plugin'
import {
  captureFoldContentSnapshot,
  stageFoldContentSnapshot
} from './helpers/fold-content-snapshot'
import {
  findHeadingElement,
  findPadScroller,
  isFoldReducedMotion,
  measureSectionForFold,
  scanSectionInDoc,
  selectAnimMode
} from './helpers/fold-metrics'
import { loadFoldedIds } from './helpers/fold-storage'
import { foldedSectionsAt } from './helpers/folded-sections'
import type { HeadingFoldMeta, HeadingFoldOptions } from './types'

/**
 * Captures the first visible block below `scrollerRect.top` and returns a restorer that keeps
 * reading position pinned on off-screen folds/unfolds across Chrome, Firefox, and Safari.
 */
function captureVisibleScrollAnchor(
  view: EditorView,
  scroller: HTMLElement | null
): (() => void) | null {
  if (!scroller) return null
  const scrollerTop = scroller.getBoundingClientRect().top
  const children = view.dom.children
  for (let i = 0; i < children.length; i++) {
    const child = children[i]
    if (!(child instanceof HTMLElement) || child.classList.contains('heading-fold-hidden')) continue
    const r = child.getBoundingClientRect()
    if (r.height > 0 && r.bottom > scrollerTop + 4) {
      const topBefore = r.top
      return () => {
        if (!child.isConnected) return
        const delta = child.getBoundingClientRect().top - topBefore
        if (Math.abs(delta) > 0.5) scroller.scrollTop += delta
      }
    }
  }
  return null
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    headingFold: {
      toggleFold: (headingId: string) => ReturnType
    }
  }
}

export const HeadingFold = Extension.create<HeadingFoldOptions>({
  name: 'headingFold',

  addOptions() {
    return {
      documentId: 'default',
      onFoldChange: undefined
    }
  },

  addCommands() {
    return {
      toggleFold:
        (headingId: string) =>
        ({ tr, dispatch, view }) => {
          const state = headingFoldPluginKey.getState(view.state)
          const isFolded = state?.foldedIds.has(headingId) ?? false
          const animPhase = state?.animating.get(headingId)

          // Truthful dry-run for `editor.can().toggleFold(id)`: unfolding/reversing is always
          // allowed; folding an open section requires at least one body block.
          if (!dispatch) {
            if (isFolded || animPhase) return true
            const scan = scanSectionInDoc(view.state.doc, headingId)
            return Boolean(scan && scan.bodyCount > 0)
          }

          const reducedMotion = isFoldReducedMotion()
          const scan = scanSectionInDoc(view.state.doc, headingId)
          const hiddenInAncestor = Boolean(
            scan &&
            state &&
            foldedSectionsAt(view.state.doc, scan.headingPos, state.foldedIds).length > 0
          )

          // Mid-animation reversal or unfolding an already-folded section
          if (isFolded || animPhase) {
            let instant = reducedMotion || hiddenInAncestor
            let restoreScroll: (() => void) | null = null

            // Skip invisible off-screen unfold animations and preserve reading scroll position
            // when unfolding a section completely above the viewport.
            if (isFolded && !animPhase && !instant) {
              const scroller = findPadScroller(view)
              const headingEl = scroller ? findHeadingElement(view, headingId) : null
              if (scroller && headingEl) {
                const scrollerRect = scroller.getBoundingClientRect()
                const hr = headingEl.getBoundingClientRect()
                const crinkleSib = headingEl.nextElementSibling
                const bottomEdge =
                  crinkleSib instanceof HTMLElement &&
                  crinkleSib.classList.contains('heading-fold-crinkle')
                    ? crinkleSib.getBoundingClientRect().bottom
                    : hr.bottom
                if (bottomEdge <= scrollerRect.top || hr.top >= scrollerRect.bottom) {
                  instant = true
                  if (bottomEdge <= scrollerRect.top) {
                    restoreScroll = captureVisibleScrollAnchor(view, scroller)
                  }
                }
              }
            }

            tr.setMeta(headingFoldPluginKey, {
              type: 'toggle',
              id: headingId,
              instant,
              announce: true
            } satisfies HeadingFoldMeta)
            dispatch(tr)
            restoreScroll?.()
            return true
          }

          // Folding a nested section that is already hidden inside a folded ancestor:
          // skip DOM measurement/snapshots and mark instant so metrics stay estimated until revealed.
          if (hiddenInAncestor) {
            if (!scan || scan.bodyCount === 0) return false
            tr.setMeta(headingFoldPluginKey, {
              type: 'toggle',
              id: headingId,
              instant: true,
              announce: true
            } satisfies HeadingFoldMeta)
            dispatch(tr)
            return true
          }

          // Folding an open section: measure in O(1) via view.nodeDOM and refuse empty sections.
          const measured = measureSectionForFold(view, headingId)
          if (!measured || measured.section.bodyCount === 0) return false

          const {
            section,
            contentHeight,
            headingAboveViewport,
            sectionFullyOffscreen,
            sectionAboveViewport,
            scrollerEl,
            headingTopDelta
          } = measured

          const deepInsideTallSection = headingAboveViewport && -headingTopDelta > 600
          const instant = reducedMotion || sectionFullyOffscreen || deepInsideTallSection
          const willUseBounded =
            !instant && selectAnimMode(contentHeight, section.trailingBlocks) === 'bounded'
          const restoreScroll = sectionAboveViewport
            ? captureVisibleScrollAnchor(view, scrollerEl)
            : null
          // Compute scroll target BEFORE dispatch so browser scrollTop clamping on bottom-of-doc
          // instant folds never overshoots to top: 0.
          const headingScrollTarget =
            !restoreScroll && headingAboveViewport && scrollerEl
              ? Math.max(0, scrollerEl.scrollTop + headingTopDelta - 24)
              : null

          // Capture sanitized visual slice ONLY for bounded 3D animations (zero leaks in compositor mode).
          let topGap: number | undefined
          if (willUseBounded) {
            const snapshot = captureFoldContentSnapshot(
              view,
              headingId,
              contentHeight,
              state?.foldedIds ?? new Set()
            )
            if (snapshot) {
              topGap = snapshot.topGap
              stageFoldContentSnapshot(view, headingId, snapshot)
            }
          }

          // Lift caret out of the body being hidden in the same transaction (without stealing focus).
          const bodyStart = section.headingEnd + 1
          const { from, to } = tr.selection
          if (
            (from >= bodyStart && from < section.sectionTo) ||
            (to >= bodyStart && to < section.sectionTo)
          ) {
            tr.setSelection(TextSelection.near(tr.doc.resolve(section.headingEnd), -1))
          }

          tr.setMeta(headingFoldPluginKey, {
            type: 'toggle',
            id: headingId,
            contentHeight,
            trailingBlocks: section.trailingBlocks,
            topGap,
            instant,
            announce: true
          } satisfies HeadingFoldMeta)
          dispatch(tr)

          if (restoreScroll) {
            restoreScroll()
          } else if (headingScrollTarget !== null && scrollerEl) {
            // Bring off-screen heading back into view cleanly without Element.scrollIntoView.
            scrollerEl.scrollTo({
              top: headingScrollTarget,
              behavior: reducedMotion || deepInsideTallSection ? 'auto' : 'smooth'
            })
          }

          return true
        }
    }
  },

  addProseMirrorPlugins() {
    const initialFoldedIds = loadFoldedIds(this.options.documentId)
    return [
      createHeadingFoldPlugin({
        documentId: this.options.documentId,
        initialFoldedIds,
        onFoldChange: this.options.onFoldChange
      })
    ]
  }
})
