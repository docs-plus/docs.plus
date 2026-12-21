import { canDesktopEditorBeEditable } from '@services/desktopReadingMode'
import { useStore } from '@stores'
import type { Editor, Range } from '@tiptap/core'
import type { EditorState } from '@tiptap/pm/state'
import { canCommentInDocument } from '@utils/documentAccessPolicy'

import {
  isLinkMarkName,
  readActiveBoundedMarkSummary,
  readActiveMarksAt
} from '../extensions/boundedInlineMarks'
import { isInsideCodeBlock } from '../extensions/shared/is-inside-code-block'
import { isTitlePos } from '../extensions/title-document/title-document'
import type {
  ListNodeName,
  SlashBlockKind,
  SlashCaretPosition,
  SlashContext,
  SlashGroup
} from './types'

const SPACE_CHAR_RE = /^[\s\u00A0]$/

/** True when the pad is on the mobile layout (drives the sheet host). */
export const isSlashPhone = (): boolean => Boolean(useStore.getState().settings.editor.isMobile)

/** Shared editability gate for opening and executing Slash commands. */
export function isSlashEditorEditable(editor: Pick<Editor, 'isDestroyed' | 'isEditable'>): boolean {
  return !editor.isDestroyed && editor.isEditable && canDesktopEditorBeEditable()
}

const isListNodeName = (name: string): name is ListNodeName =>
  name === 'bulletList' || name === 'orderedList' || name === 'taskList'

const hasActiveLinkMarkAt = (state: EditorState, pos: number): boolean =>
  readActiveMarksAt(state, pos).some((mark) => isLinkMarkName(mark.type.name))

/** True when `pos` sits inside a textblock immediately after an ASCII space or NBSP. */
export function isPrecededBySpace(state: EditorState, pos: number): boolean {
  if (pos <= 0 || pos > state.doc.content.size) return false
  const $pos = state.doc.resolve(pos)
  if ($pos.depth === 0 || pos <= $pos.start()) return false
  return SPACE_CHAR_RE.test(state.doc.textBetween(pos - 1, pos, '\ufffc'))
}

/**
 * Cross-mark boundary guard for `/` triggers.
 * Allows `/` at block start or immediately after whitespace (including NBSP), while rejecting
 * URLs (`https://`), dates (`12/21`), fractions (`1/2`), inline leaves (`<img>`), and
 * formatted-span boundaries (bold text immediately followed by `/`).
 */
export function canTriggerSlashAt(state: EditorState, from: number): boolean {
  if (from < 0 || from > state.doc.content.size) return false
  const $from = state.doc.resolve(from)
  if ($from.depth === 0) return false
  return from === $from.start() || isPrecededBySpace(state, from)
}

/**
 * Eligibility gate for opening the Slash menu (`/` at block start or after whitespace,
 * outside Title line 1, code blocks, active links, and read-only/Viewing/Full-Read modes).
 */
export function canOpenSlashMenu(
  editor: Pick<Editor, 'isEditable' | 'isDestroyed' | 'state'>,
  range: Range,
  state: EditorState = editor.state
): boolean {
  if (!isSlashEditorEditable(editor)) return false
  if (range.from < 0 || range.from > state.doc.content.size) return false
  const $from = state.doc.resolve(range.from)
  if ($from.depth === 0 || isTitlePos($from)) return false
  if (isInsideCodeBlock($from)) return false

  const clampedTo = Math.min(Math.max(range.from, range.to), state.doc.content.size)
  if (
    hasActiveLinkMarkAt(state, range.from) ||
    (clampedTo > range.from && hasActiveLinkMarkAt(state, clampedTo))
  ) {
    return false
  }
  if (!canTriggerSlashAt(state, range.from)) return false

  const querySlice = state.doc.textBetween(range.from, clampedTo, '\ufffc')
  if (querySlice.slice(1).includes('/')) return false

  return true
}

export function resolveSlashRangeFromQuery(state: EditorState, query: string): Range {
  const { $from, from, to } = state.selection
  if ($from.depth > 0) {
    const needle = `/${query}`
    const candidateFrom = from - needle.length
    if (
      candidateFrom >= $from.start() &&
      state.doc.textBetween(candidateFrom, from, '\ufffc') === needle
    ) {
      return { from: candidateFrom, to: from }
    }
  }
  return { from, to }
}

/** Derives the 6-context snapshot used to order, filter, and label Slash commands. */
export function readSlashContext(
  editor: Pick<Editor, 'state'> & Partial<Pick<Editor, 'can'>>,
  range?: Range
): SlashContext {
  const { state } = editor
  const effectiveRange = range ?? {
    from: state.selection.from,
    to: state.selection.to
  }
  const safeFrom = Math.max(0, Math.min(effectiveRange.from, state.doc.content.size))
  const safeTo = Math.max(safeFrom, Math.min(effectiveRange.to, state.doc.content.size))
  const $from = state.doc.resolve(safeFrom)

  let inTable = false
  let inBlockquote = false
  let nearestList: ListNodeName | null = null
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const { name } = $from.node(depth).type
    if (!inTable && (name === 'table' || name === 'tableCell' || name === 'tableHeader')) {
      inTable = true
    }
    if (!inBlockquote && name === 'blockquote') {
      inBlockquote = true
    }
    if (nearestList === null && isListNodeName(name)) {
      nearestList = name
    }
  }

  const parent = $from.parent
  const inHeading = parent.type.name === 'heading'
  const headingLevel = inHeading ? Number(parent.attrs.level ?? 1) : null
  const isTopLevelParagraph = $from.depth === 1 && parent.type.name === 'paragraph'
  const isSubtitle = parent.type.name === 'paragraph' && parent.attrs.paragraphStyle === 'subtitle'

  let isEmptyBlock = true
  let caretPosition: SlashCaretPosition = 'start'
  if ($from.depth > 0) {
    const blockStart = $from.start()
    const blockEnd = $from.end()
    const textBefore = state.doc.textBetween(blockStart, Math.max(blockStart, safeFrom), '\ufffc')
    const textAfter = state.doc.textBetween(Math.min(blockEnd, safeTo), blockEnd, '\ufffc')
    const hasBefore = textBefore.trim().length > 0
    const hasAfter = textAfter.trim().length > 0
    isEmptyBlock = !hasBefore && !hasAfter
    if (!hasBefore) caretPosition = 'start'
    else if (!hasAfter) caretPosition = 'end'
    else caretPosition = 'middle'
  }

  let blockKind: SlashBlockKind = 'other'
  if (inTable) blockKind = 'tableCell'
  else if (inHeading) blockKind = 'heading'
  else if (nearestList === 'taskList') blockKind = 'taskItem'
  else if (nearestList !== null) blockKind = 'listItem'
  else if (inBlockquote) blockKind = 'blockquote'
  else if (parent.type.name === 'paragraph') blockKind = 'paragraph'

  const canClearFormatting =
    typeof editor.can === 'function' ? Boolean(editor.can().clearFormatting?.()) : false
  const canComment = canCommentInDocument()

  // Inspect live caret marks at `safeTo` (end of `/query`) so armed marks on `/` after plain text are detected.
  const activeMarks = readActiveBoundedMarkSummary(state, safeTo)

  return {
    blockKind,
    isEmptyBlock,
    isTopLevelParagraph,
    caretPosition,
    inTable,
    inList: nearestList !== null,
    nearestListType: nearestList,
    inBlockquote,
    inHeading,
    headingLevel,
    isSubtitle,
    activeMarks,
    canComment,
    canClearFormatting
  }
}

/** Human-readable group header that adapts between empty-line browse and Turn-into/Insert-below. */
export function getSlashGroupLabel(group: SlashGroup, context?: SlashContext | null): string {
  switch (group) {
    case 'active':
      return 'Active formatting'
    case 'recent':
      return 'Recent'
    case 'table':
      return 'Table actions'
    case 'blocks':
      return context && !context.isEmptyBlock ? 'Turn into' : 'Basic blocks'
    case 'media':
      return context && !context.isEmptyBlock ? 'Insert below' : 'Media & code'
    case 'inline':
      return 'Inline & actions'
    case 'textColor':
      return 'Text color'
    case 'highlight':
      return 'Highlight'
  }
}
