import {
  clearFoldOverride,
  foldedSectionsAt,
  getFoldedIds,
  getFoldOverrideIds,
  getFoldSnapshot,
  hasFoldOverride,
  patchFoldOverride,
  revealFoldIds,
  setFoldOverride
} from '@components/TipTap/extensions/heading-fold'
import { setsEqual } from '@components/TipTap/extensions/shared'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Decoration } from '@tiptap/pm/view'
import type { Editor } from '@tiptap/react'

import {
  collectDescendantHeadingTocIds,
  getActiveSectionSpan,
  type SectionRanges,
  type TopLevelHeading,
  topLevelHeadingsOf
} from './sectionRanges'

function collectProtectedOpenIds(
  headings: readonly TopLevelHeading[],
  ranges: SectionRanges,
  sectionTocId: string
): Set<string> {
  const openIds = new Set<string>([sectionTocId])

  // Walk every heading before target (including untagged ones) so missing-ID headings
  // still pop earlier sibling chapters off the ancestor stack.
  const ancestorStack: TopLevelHeading[] = []
  for (const h of headings) {
    if (h.pos >= ranges.headingPos) break
    while (ancestorStack.length > 0 && ancestorStack[ancestorStack.length - 1].level >= h.level) {
      ancestorStack.pop()
    }
    ancestorStack.push(h)
  }

  for (const ancestor of ancestorStack) {
    if (ancestor.id && ancestor.level < ranges.headingLevel) {
      openIds.add(ancestor.id)
    }
  }

  // Keep a child-0 H1 document title open.
  const first = headings[0]
  if (first && first.index === 0 && first.id && first.level === 1) {
    openIds.add(first.id)
  }

  return openIds
}

export function collectHistorySectionFoldIds(
  doc: PMNode,
  ranges: SectionRanges,
  sectionTocId: string,
  includeSubheadings: boolean
): Set<string> {
  const headings = topLevelHeadingsOf(doc)
  if (headings.length === 0) return new Set()

  const openIds = collectProtectedOpenIds(headings, ranges, sectionTocId)

  if (includeSubheadings && ranges.hasSubheadings) {
    for (const childId of collectDescendantHeadingTocIds(doc, ranges)) {
      openIds.add(childId)
    }
  }

  const foldIds = new Set<string>()
  for (const h of headings) {
    if (h.id && !openIds.has(h.id)) {
      foldIds.add(h.id)
    }
  }
  return foldIds
}

export function setHistorySectionFolds(editor: Editor, foldIds: ReadonlySet<string>): boolean {
  if (editor.isDestroyed) return false
  const snap = getFoldSnapshot(editor.state)
  const existingOverride = getFoldOverrideIds(editor.state, 'history-section')
  if (
    existingOverride !== undefined &&
    snap.animating.size === 0 &&
    setsEqual(existingOverride, foldIds)
  ) {
    return false
  }

  editor.view.dispatch(setFoldOverride(editor.state.tr, 'history-section', foldIds))
  return true
}

export function clearHistorySectionFolds(editor: Editor): boolean {
  if (editor.isDestroyed || !hasFoldOverride(editor.state, 'history-section')) return false
  editor.view.dispatch(clearFoldOverride(editor.state.tr, 'history-section'))
  return true
}

/** Toggles only focused-section child folds so manually unfolded unrelated crinkles stay open. */
export function patchHistorySectionSubheadingFolds(
  editor: Editor,
  ranges: SectionRanges,
  sectionTocId: string,
  includeSubheadings: boolean
): boolean {
  if (editor.isDestroyed) return false
  const current = getFoldOverrideIds(editor.state, 'history-section')
  if (current === undefined) return false

  const childIds = collectDescendantHeadingTocIds(editor.state.doc, ranges)
  if (childIds.length === 0) return false

  if (includeSubheadings) {
    const toRemove = childIds.filter((id) => current.has(id))
    if (toRemove.length === 0) return false
    editor.view.dispatch(
      patchFoldOverride(editor.state.tr, 'history-section', { remove: toRemove })
    )
    return true
  }

  const protectedOpenIds = collectProtectedOpenIds(
    topLevelHeadingsOf(editor.state.doc),
    ranges,
    sectionTocId
  )
  const toAdd = childIds.filter((id) => !protectedOpenIds.has(id) && !current.has(id))
  if (toAdd.length === 0) return false
  editor.view.dispatch(patchFoldOverride(editor.state.tr, 'history-section', { add: toAdd }))
  return true
}

/** Reveals folded ancestors hiding `pos` without animation so step navigation lands on a visible block. */
export function revealFoldedSectionsAtPos(editor: Editor, pos: number): boolean {
  if (editor.isDestroyed) return false
  const foldedIds = getFoldedIds(editor.state)
  if (foldedIds.size === 0) return false

  const clamped = Math.max(0, Math.min(pos, editor.state.doc.content.size))
  const hiding = foldedSectionsAt(editor.state.doc, clamped, foldedIds)
  if (hiding.length === 0) return false

  editor.view.dispatch(
    revealFoldIds(
      editor.state.tr,
      hiding.map((section) => section.id)
    )
  )
  return true
}

function createSectionBoundaryWidget(kind: 'start' | 'end', label: string): HTMLElement {
  const el = document.createElement('div')
  el.className = `history-section-boundary history-section-boundary--${kind}`
  el.contentEditable = 'false'
  el.setAttribute('aria-hidden', 'true')

  const text = document.createElement('span')
  text.className = 'history-section-boundary__label'
  text.textContent = label
  el.appendChild(text)
  return el
}

export function buildSectionFocusDecorations(
  ranges: SectionRanges,
  sectionTocId: string,
  includeSubheadings: boolean
): Decoration[] {
  const showSubheadings = includeSubheadings && ranges.hasSubheadings
  const span = getActiveSectionSpan(ranges, showSubheadings)
  const startLabel = showSubheadings
    ? 'Focused section · including sub-headings'
    : 'Focused section'

  return [
    Decoration.widget(span.from, () => createSectionBoundaryWidget('start', startLabel), {
      side: -10,
      key: `history-section-start:${sectionTocId}:${span.from}:${showSubheadings ? 'sub' : 'flat'}`
    }),
    Decoration.node(ranges.headingPos, ranges.headingEndPos, {
      class: 'history-section-focused-heading'
    }),
    Decoration.widget(span.to, () => createSectionBoundaryWidget('end', 'End of section'), {
      side: 10,
      key: `history-section-end:${sectionTocId}:${span.to}`
    })
  ]
}

const isSectionFoldOverrideActive = (editor: Editor | null): boolean =>
  Boolean(editor && !editor.isDestroyed && hasFoldOverride(editor.state, 'history-section'))

export function createHistorySectionFoldSession() {
  let lastFoldState: { baseKey: string; showSubheadings: boolean } | null = null

  return {
    isActive: (editor: Editor): boolean => isSectionFoldOverrideActive(editor),

    sync(
      editor: Editor,
      params: {
        baseKey: string
        ranges: SectionRanges
        sectionTocId: string
        showSubheadings: boolean
      }
    ) {
      const { baseKey, ranges, sectionTocId, showSubheadings } = params
      if (
        !lastFoldState ||
        lastFoldState.baseKey !== baseKey ||
        !isSectionFoldOverrideActive(editor)
      ) {
        const foldIds = collectHistorySectionFoldIds(
          editor.state.doc,
          ranges,
          sectionTocId,
          showSubheadings
        )
        setHistorySectionFolds(editor, foldIds)
        lastFoldState = { baseKey, showSubheadings }
        return
      }
      if (lastFoldState.showSubheadings !== showSubheadings) {
        patchHistorySectionSubheadingFolds(editor, ranges, sectionTocId, showSubheadings)
        lastFoldState = { baseKey, showSubheadings }
      }
    },

    revealMissing(editor: Editor) {
      lastFoldState = null
      clearHistorySectionFolds(editor)
    },

    exit(editor: Editor) {
      lastFoldState = null
      clearHistorySectionFolds(editor)
    }
  }
}
