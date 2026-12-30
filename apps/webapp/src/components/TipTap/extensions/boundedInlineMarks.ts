import type { Editor } from '@tiptap/core'
import type { Mark } from '@tiptap/pm/model'
import type { EditorState, Transaction } from '@tiptap/pm/state'

/**
 * Short spans that Escape, a boundary arrow, Enter or a Slash exit item ends, in exit order.
 * Prose marks (bold, italic) stay sticky, and links keep their own exit (#392).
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
const BOUNDED_MARK_NAMES_BY_KIND = {
  highlight: ['highlight'],
  textColor: ['textStyle'],
  inlineCode: ['inlineCode', 'code'],
  superscript: ['superscript'],
  subscript: ['subscript']
} as const satisfies Record<BoundedInlineMarkKind, readonly string[]>

type BoundedInlineMarkName = (typeof BOUNDED_MARK_NAMES_BY_KIND)[BoundedInlineMarkKind][number]

const BOUNDED_INLINE_MARKS: readonly BoundedInlineMarkName[] = BOUNDED_INLINE_MARK_KINDS.flatMap(
  (kind) => BOUNDED_MARK_NAMES_BY_KIND[kind]
)

const BOUNDED_INLINE_MARK_SET: ReadonlySet<string> = new Set(BOUNDED_INLINE_MARKS)

function isBoundedInlineMarkName(name: string): name is BoundedInlineMarkName {
  return BOUNDED_INLINE_MARK_SET.has(name)
}

/** Link mark names preserved by `ClearFormatting` (#392) and blocked by Slash trigger rules. */
const LINK_MARK_NAMES = ['hyperlink', 'link'] as const

type LinkMarkName = (typeof LINK_MARK_NAMES)[number]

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
}

/**
 * `storedMarks` belong to the caret, so a read at another position must not inherit them.
 * An empty list is an answer too: Escape has just ended the marks there.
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
    }
  }

  return {
    highlight,
    textColor,
    inlineCode,
    superscript,
    subscript
  }
}

export const isBoundedMarkKindActive = (
  summary: ActiveBoundedMarkSummary,
  kind: BoundedInlineMarkKind
): boolean => Boolean(summary[kind])

export function clearBoundedStoredMarks(tr: Transaction, marks: readonly Mark[]): void {
  for (const mark of marks) {
    tr.removeStoredMark(mark.type)
  }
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
          (BOUNDED_MARK_NAMES_BY_KIND[kind] as readonly string[]).includes(mark.type.name)
        )
      : readActiveBoundedMarks(editor.state))

  if (activeMarks.length === 0) return false
  const tr = editor.state.tr
  clearBoundedStoredMarks(tr, activeMarks)
  editor.view.dispatch(tr)
  return true
}
