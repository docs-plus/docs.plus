import type { Editor } from '@tiptap/core'
import type { Mark } from '@tiptap/pm/model'
import type { EditorState, Transaction } from '@tiptap/pm/state'

/**
 * Logical bounded inline-mark families in exit-priority order.
 *
 * Bounded inline marks are spans users enter briefly (highlights, text color, inline code,
 * superscript, subscript) and expect to exit on `Escape`, boundary arrows, `Enter`, or a
 * contextual Slash exit item. Standard prose marks (`bold`, `italic`, `underline`, `strike`)
 * stay sticky across arrows and `Enter`, and link marks (`hyperlink`, `link`) keep their own
 * `exitable` handling and stay preserved by `ClearFormatting` (`#392`).
 */
export const BOUNDED_INLINE_MARK_KINDS = [
  'highlight',
  'textColor',
  'inlineCode',
  'superscript',
  'subscript'
] as const

export type BoundedInlineMarkKind = (typeof BOUNDED_INLINE_MARK_KINDS)[number]

/** Schema mark names belonging to each logical bounded inline-mark family. */
export const BOUNDED_MARK_NAMES_BY_KIND = {
  highlight: ['highlight'],
  textColor: ['textStyle'],
  inlineCode: ['inlineCode', 'code'],
  superscript: ['superscript'],
  subscript: ['subscript']
} as const satisfies Record<BoundedInlineMarkKind, readonly string[]>

export type BoundedInlineMarkName =
  (typeof BOUNDED_MARK_NAMES_BY_KIND)[BoundedInlineMarkKind][number]

export const BOUNDED_INLINE_MARKS: readonly BoundedInlineMarkName[] =
  BOUNDED_INLINE_MARK_KINDS.flatMap((kind) => BOUNDED_MARK_NAMES_BY_KIND[kind])

const BOUNDED_MARK_SETS_BY_KIND: Readonly<Record<BoundedInlineMarkKind, ReadonlySet<string>>> = {
  highlight: new Set(BOUNDED_MARK_NAMES_BY_KIND.highlight),
  textColor: new Set(BOUNDED_MARK_NAMES_BY_KIND.textColor),
  inlineCode: new Set(BOUNDED_MARK_NAMES_BY_KIND.inlineCode),
  superscript: new Set(BOUNDED_MARK_NAMES_BY_KIND.superscript),
  subscript: new Set(BOUNDED_MARK_NAMES_BY_KIND.subscript)
}

const BOUNDED_INLINE_MARK_SET: ReadonlySet<string> = new Set(BOUNDED_INLINE_MARKS)

export function isBoundedInlineMarkName(name: string): name is BoundedInlineMarkName {
  return BOUNDED_INLINE_MARK_SET.has(name)
}

/** Link mark names preserved by `ClearFormatting` (#392) and blocked by Slash trigger rules. */
export const LINK_MARK_NAMES = ['hyperlink', 'link'] as const

export type LinkMarkName = (typeof LINK_MARK_NAMES)[number]

const LINK_MARK_SET: ReadonlySet<string> = new Set(LINK_MARK_NAMES)

export function isLinkMarkName(name: string): name is LinkMarkName {
  return LINK_MARK_SET.has(name)
}

export type ActiveBoundedMarkSummary = {
  highlight: string | null
  textColor: string | null
  inlineCode: boolean
  superscript: boolean
  subscript: boolean
  inLink: boolean
}

/**
 * Position-safe reader for active marks (`storedMarks` vs `$pos.marks()`).
 *
 * Trusts `state.storedMarks` only when the collapsed selection actually sits at the inspected
 * position, so chained inline commands (`/redbg` -> `/blue`) and post-`Escape` empty `storedMarks`
 * are preserved while programmatic reads at another position never inherit unrelated caret marks.
 */
export function readActiveMarksAt(state: EditorState, pos?: number): readonly Mark[] {
  const targetPos =
    pos === undefined ? state.selection.from : Math.max(0, Math.min(pos, state.doc.content.size))

  if (state.storedMarks !== null && state.selection.empty && state.selection.from === targetPos) {
    return state.storedMarks
  }

  return targetPos === state.selection.from
    ? state.selection.$from.marks()
    : state.doc.resolve(targetPos).marks()
}

export function readActiveBoundedMarks(state: EditorState, pos?: number): Mark[] {
  return readActiveMarksAt(state, pos).filter((mark) => isBoundedInlineMarkName(mark.type.name))
}

export function readActiveBoundedMarkSummary(
  state: EditorState,
  pos?: number
): ActiveBoundedMarkSummary {
  const activeMarks = readActiveMarksAt(state, pos)
  let highlight: string | null = null
  let textColor: string | null = null
  let inlineCode = false
  let superscript = false
  let subscript = false
  let inLink = false

  for (const mark of activeMarks) {
    const { name } = mark.type
    if (name === 'highlight' && highlight === null) {
      const color = mark.attrs.color
      highlight = typeof color === 'string' && color.length > 0 ? color : 'default'
    } else if (
      name === 'textStyle' &&
      textColor === null &&
      typeof mark.attrs.color === 'string' &&
      mark.attrs.color.length > 0
    ) {
      textColor = mark.attrs.color
    } else if (name === 'inlineCode' || name === 'code') {
      inlineCode = true
    } else if (name === 'superscript') {
      superscript = true
    } else if (name === 'subscript') {
      subscript = true
    } else if (isLinkMarkName(name)) {
      inLink = true
    }
  }

  return {
    highlight,
    textColor,
    inlineCode,
    superscript,
    subscript,
    inLink
  }
}

export function isBoundedMarkKindActive(
  summary: ActiveBoundedMarkSummary,
  kind: BoundedInlineMarkKind
): boolean {
  switch (kind) {
    case 'highlight':
      return summary.highlight !== null
    case 'textColor':
      return summary.textColor !== null
    case 'inlineCode':
      return summary.inlineCode
    case 'superscript':
      return summary.superscript
    case 'subscript':
      return summary.subscript
  }
}

export function clearBoundedStoredMarks(tr: Transaction, marks: readonly Mark[]): boolean {
  if (marks.length === 0) return false
  for (const mark of marks) {
    tr.removeStoredMark(mark.type)
  }
  return true
}

export function clearActiveBoundedMarks(
  editor: Pick<Editor, 'state' | 'view'>,
  options?: {
    kind?: BoundedInlineMarkKind
    marks?: readonly Mark[]
  }
): boolean {
  const kind = options?.kind
  const activeMarks =
    options?.marks ??
    (kind
      ? readActiveMarksAt(editor.state).filter((mark) =>
          BOUNDED_MARK_SETS_BY_KIND[kind].has(mark.type.name)
        )
      : readActiveBoundedMarks(editor.state))

  if (activeMarks.length === 0) return false
  const tr = editor.state.tr
  clearBoundedStoredMarks(tr, activeMarks)
  editor.view.dispatch(tr)
  return true
}
