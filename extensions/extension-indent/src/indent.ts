import { type CommandProps, type Editor, Extension, isiOS, isMacOS } from '@tiptap/core'
import { Fragment, type Node, type ResolvedPos } from '@tiptap/pm/model'
import { liftListItem, sinkListItem } from '@tiptap/pm/schema-list'
import type { Transaction } from '@tiptap/pm/state'
import { EditorState, NodeSelection, Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import { Transform } from '@tiptap/pm/transform'
import type { EditorView } from '@tiptap/pm/view'

/** Table commands come from @tiptap/extension-table when present — not declared on core Editor types. */
function tryGoToNextCell(editor: Editor): boolean {
  const commands = editor.commands as { goToNextCell?: () => boolean }
  const can = editor.can() as { goToNextCell?: () => boolean }
  if (can.goToNextCell?.()) {
    return commands.goToNextCell?.() ?? false
  }
  return false
}

function tryGoToPreviousCell(editor: Editor): boolean {
  const commands = editor.commands as { goToPreviousCell?: () => boolean }
  const can = editor.can() as { goToPreviousCell?: () => boolean }
  if (can.goToPreviousCell?.()) {
    return commands.goToPreviousCell?.() ?? false
  }
  return false
}

const LIST_ITEM_NAMES = ['listItem', 'taskItem']

const isListItem = (node: Node) => LIST_ITEM_NAMES.includes(node.type.name)

/** Depth of the list item that owns the line at `$pos`. A table cell in between ends the search. */
function itemDepthAt($pos: ResolvedPos): number {
  for (let d = $pos.depth; d > 0; d--) {
    const node = $pos.node(d)
    if (isListItem(node)) return d
    if (/cell/.test(node.type.spec.tableRole ?? '')) break
  }
  return 0
}

type SelectedItem = { pos: number; end: number; listPos: number; index: number; nested: boolean }

type TouchedItem = SelectedItem & { first: boolean }

/** Sibling items of one list, named by their positions. */
type ItemRun = { first: number; last: number; lastIndex: number; listPos: number; nested: boolean }

/**
 * The items whose first line the selection touches, or else those with a touched later line. An
 * item moves with its sub-lists, so roots only.
 */
function selectedItems({ doc, selection }: EditorState): SelectedItem[] {
  // A cell or whole-document selection belongs to the table and literal-indent paths.
  if (!(selection instanceof TextSelection || selection instanceof NodeSelection)) return []
  const found = new Map<number, TouchedItem>()
  const add = (pos: number) => {
    const $pos = doc.resolve(pos)
    const d = itemDepthAt($pos)
    if (!d) return
    const first = $pos.depth === d + 1 && $pos.index(d) === 0
    found.set($pos.before(d), {
      first: first || Boolean(found.get($pos.before(d))?.first),
      pos: $pos.before(d),
      end: $pos.after(d),
      listPos: $pos.before(d - 1),
      index: $pos.index(d - 1),
      nested: d > 2 && isListItem($pos.node(d - 2))
    })
  }

  const { from, to, empty } = selection
  if (!empty) {
    doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isTextblock) return true
      const start = pos + 1
      const end = start + node.content.size
      // A line needs a selected position: Shift-Down ends on the next line's first position.
      if (
        node.content.size ? Math.max(from, start) < Math.min(to, end) : from <= start && to > start
      )
        add(start)
      return false
    })
  }
  if (!found.size) add(from)

  const touched = [...found.values()].sort((a, b) => a.pos - b.pos)
  const whole = touched.filter((item) => item.first)
  // In document order, so an item inside the last root starts before that root ends.
  let end = 0
  return (whole.length ? whole : touched).filter((item) => {
    if (item.pos < end) return false
    end = item.end
    return true
  })
}

function toRuns(items: SelectedItem[]): ItemRun[] {
  const runs: ItemRun[] = []
  for (const { pos, listPos, index, nested } of items) {
    const run = runs[runs.length - 1]
    if (run && run.listPos === listPos && run.lastIndex === index - 1) {
      run.last = pos
      run.lastIndex = index
    } else runs.push({ first: pos, last: pos, lastIndex: index, listPos, nested })
  }
  return runs
}

/**
 * Lift nested list items into siblings of the outer item when the two item types differ
 * (`listItem` vs `taskItem`). ProseMirror's `liftListItem` only splits a parent item of the same
 * type, otherwise dumping bare paragraphs inside the parent item.
 */
function liftToOuterMixedListItem(state: EditorState): Transaction | null {
  const { $from, $to } = state.selection
  const innerType = $from.node(itemDepthAt($from)).type
  const range = $from.blockRange(
    $to,
    (node) => node.childCount > 0 && node.firstChild!.type === innerType
  )
  if (!range || range.depth < 2) return null

  const outerItemDepth = range.depth - 1
  const outerItem = $from.node(outerItemDepth)
  const outerType = outerItem.type

  const innerListIndexInOuter = $from.index(outerItemDepth)
  if (innerListIndexInOuter === 0) return null

  const outerList = $from.node(outerItemDepth - 1)
  const sampleOuter = outerType.createAndFill()
  if (!sampleOuter || !outerList.type.validContent(Fragment.from(sampleOuter))) return null

  const innerList = range.parent
  const lifted: Node[] = []
  for (let i = range.startIndex; i < range.endIndex; i++) {
    const child = innerList.child(i)
    if (!outerType.validContent(child.content)) return null
    lifted.push(outerType.create(null, child.content))
  }

  const trailingInner: Node[] = []
  for (let i = range.endIndex; i < innerList.childCount; i++) {
    trailingInner.push(innerList.child(i))
  }

  const trailingOuter: Node[] = []
  for (let i = innerListIndexInOuter + 1; i < outerItem.childCount; i++) {
    trailingOuter.push(outerItem.child(i))
  }

  const extraChildren: Node[] = []
  if (trailingInner.length > 0) {
    extraChildren.push(innerList.copy(Fragment.from(trailingInner)))
  }
  extraChildren.push(...trailingOuter)

  if (extraChildren.length > 0) {
    const last = lifted[lifted.length - 1]
    const mergedContent = last.content.append(Fragment.from(extraChildren))
    if (!outerType.validContent(mergedContent)) return null
    lifted[lifted.length - 1] = outerType.create(last.attrs, mergedContent)
  }

  const tr = state.tr
  const outerItemEnd = $from.after(outerItemDepth)
  const innerListPos = $from.before(range.depth)

  if (trailingOuter.length > 0) {
    tr.delete($from.after(range.depth), outerItemEnd - 1)
  }

  if (range.startIndex === 0) {
    tr.delete(innerListPos, innerListPos + innerList.nodeSize)
  } else {
    tr.delete(range.start, $from.end(range.depth))
  }

  return tr.insert(tr.mapping.map(outerItemEnd), Fragment.from(lifted))
}

type Direction = 'sink' | 'lift'

/** Runs one ProseMirror list command on a run and adds its steps to `tr`. */
function applyToRun(
  tr: Transform,
  { first, last, nested }: Pick<ItemRun, 'first' | 'last' | 'nested'>,
  direction: Direction
): boolean {
  const state = EditorState.create({
    doc: tr.doc,
    selection: TextSelection.create(tr.doc, first + 2, last + 2)
  })
  const $item = tr.doc.resolve(first + 1)
  const itemType = $item.parent.type
  let result: Transaction | null = null
  const capture = (next: Transaction) => {
    result = next
  }

  if (direction === 'sink') {
    try {
      sinkListItem(itemType)(state, capture)
    } catch {
      // The sink step throws for an item that takes no sub-list, as a `TaskItem` does by default.
    }
  } else if (nested && $item.node($item.depth - 2).type !== itemType)
    result = liftToOuterMixedListItem(state)
  else liftListItem(itemType)(state, capture)

  const steps = (result as Transaction | null)?.steps ?? []
  for (const step of steps) tr.step(step)
  return steps.length > 0
}

const textblockStarts = (doc: Node): number[] => {
  const starts: number[] = []
  doc.descendants((node, pos) => {
    if (node.isTextblock) starts.push(pos + 1)
  })
  return starts
}

/**
 * For a change that keeps every line in order, such as indent or a list type change: puts the
 * selection of `before` back on the same line numbers and offsets in `tr`. Position mapping alone
 * loses it when the items are rebuilt.
 */
export function restoreLineSelection(
  before: Pick<EditorState, 'doc' | 'selection'>,
  tr: Transaction
): void {
  const { selection } = before
  if (!(selection instanceof TextSelection)) return
  const from = textblockStarts(before.doc)
  const to = textblockStarts(tr.doc)
  const move = (pos: number) => {
    let line = from.length - 1
    while (line > 0 && from[line] > pos) line--
    return to[line] + (pos - from[line])
  }
  const anchor = move(selection.anchor)
  const head = move(selection.head)
  // `setSelection` drops the stored marks, so leave a selection that is already right.
  if (tr.selection.anchor === anchor && tr.selection.head === head) return
  tr.setSelection(TextSelection.create(tr.doc, anchor, head))
}

/**
 * Sink or lift every selected item by one level, in one transaction. Runs go last to first, so
 * earlier positions stay true.
 */
function moveItems(
  { state, tr, dispatch }: CommandProps,
  items: SelectedItem[],
  direction: Direction
): boolean {
  const runs = toRuns(items).reverse()
  // `can()` passes an untouched `tr`, on every transaction, and a move takes one step per item. So
  // the first item answers for its run. A command that changed `tr`, as `toggleList` does, moves.
  if (!dispatch && !tr.docChanged && !tr.selectionSet)
    return runs.some((run) =>
      applyToRun(new Transform(tr.doc), { ...run, last: run.first }, direction)
    )

  let moved = false
  for (const run of runs) {
    if (applyToRun(tr, run, direction)) moved = true
  }
  if (!moved) return false
  restoreLineSelection(state, tr)
  tr.scrollIntoView()
  return true
}

function outdentItems(props: CommandProps): boolean {
  const items = selectedItems(props.state)
  // A range that reaches nested items outdents those only, so no unselected parent leaves its list.
  const nested = items.filter((item) => item.nested)
  return moveItems(props, nested.length ? nested : items, 'lift')
}

/** An empty line that ends a nested item becomes an item of the parent list. */
function outdentEmptyItem(state: EditorState, tr: Transaction): boolean {
  const { $from, empty } = state.selection
  if (!empty || !$from.parent.isTextblock || $from.parent.content.size) return false
  if ($from.parent.type.spec.code) return false
  const d = itemDepthAt($from)
  if (d < 3 || d !== $from.depth - 1 || !isListItem($from.node(d - 2))) return false
  const item = $from.node(d)
  if ($from.index(d) !== item.childCount - 1) return false

  // A failed lift must leave no split behind: Tiptap dispatches `tr` even on `false`.
  const work = EditorState.create({ doc: tr.doc }).tr
  let itemPos = $from.before(d)
  if (item.childCount > 1) {
    itemPos = $from.before() + 1
    work.split($from.before(), 1, [{ type: item.type }])
  }
  const run = { first: itemPos, last: itemPos, nested: true }
  if (!applyToRun(work, run, 'lift')) return false
  for (const step of work.steps) tr.step(step)
  restoreLineSelection(state, tr)
  tr.scrollIntoView()
  return true
}

/**
 * Tab and Shift-Tab for a selection in list items. A list always keeps the key, except where the
 * table takes it: a first item (next cell) and a top-level item on Shift-Tab (previous cell).
 */
function handleListTab(editor: Editor, direction: 'sink' | 'lift'): boolean {
  const { state } = editor
  const items = selectedItems(state)
  if (!items.length) return false
  const inTable = editor.isActive('table')

  if (direction === 'lift') {
    if (inTable && !items.some((item) => item.nested)) return false
    editor.commands.outdentListItems()
    return true
  }
  if (editor.commands.indentListItems()) return true
  if (inTable) return false
  // A blockquote inside an item still takes a literal tab; anything else stays put.
  editor.commands.indent()
  return true
}

/** Backspace at the start of a nested item whose parent item has the other type. */
function handleMixedBackspace(editor: Editor): boolean {
  const { $from, empty } = editor.state.selection
  if (!empty || $from.parentOffset !== 0) return false
  const d = itemDepthAt($from)
  if (d < 3 || d !== $from.depth - 1 || $from.index(d) !== 0) return false
  const outer = $from.node(d - 2)
  if (!isListItem(outer) || outer.type === $from.node(d).type) return false
  if (editor.can().undoInputRule()) return false
  return editor.commands.outdentListItems()
}

// The views where Escape was the last key, so the next Tab leaves the editor.
const leaving = new WeakSet<EditorView>()

const MODIFIERS = ['Shift', 'Control', 'Alt', 'Meta']

/** Tab stays in the editor inside a list, so keyboard users need this way out. */
const tabEscapePlugin = () =>
  new Plugin({
    key: new PluginKey('indentTabEscape'),
    props: {
      // Runs last (priority 25), so an Escape that closed a menu never arms this.
      handleKeyDown(view, event) {
        if (event.key === 'Escape') leaving.add(view)
        return false
      },
      handleDOMEvents: {
        // Disarms here, ahead of each keymap, because a keymap that takes a key hides it from above.
        keydown: (view, event) => {
          // True stops every keymap without preventDefault, so the browser moves focus.
          if (event.key === 'Tab') return leaving.delete(view)
          if (event.key !== 'Escape' && !MODIFIERS.includes(event.key)) leaving.delete(view)
          return false
        },
        mousedown: (view) => {
          leaving.delete(view)
          return false
        },
        blur: (view) => {
          leaving.delete(view)
          return false
        }
      }
    }
  })

export type IndentContext = { textblockName: string; parentName: string }

export type IndentContextRule = {
  textblock: string
  parent: string
}

const defaultAllowedIndentContexts: IndentContextRule[] = [
  { textblock: 'paragraph', parent: 'doc' },
  { textblock: 'paragraph', parent: 'blockquote' }
]

/** @internal exported for unit tests */
export function indentContextAtPos(doc: Node, pos: number): IndentContext | null {
  const $pos = doc.resolve(pos)
  for (let d = $pos.depth; d > 0; d--) {
    const node = $pos.node(d)
    if (node.isTextblock) {
      const parent = $pos.node(d - 1)
      return { textblockName: node.type.name, parentName: parent.type.name }
    }
  }
  return null
}

export interface IndentOptions {
  /**
   * @default '  ' (2 spaces)
   */
  indentChars: string

  /**
   * @default true
   */
  enabled: boolean

  /**
   * Full `(textblock, parent)` type-name allowlist for literal indent/outdent — `configure()` replaces
   * the whole list (no merge). `[]` disables literal indent; Tab still sinks lists and moves table cells.
   * @default `paragraph` under `doc`, and `paragraph` under `blockquote`
   */
  allowedIndentContexts: IndentContextRule[]
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    indent: {
      indent: () => ReturnType
      outdent: () => ReturnType
      /** Sink every list item the selection touches by one level, as Tab does in a list. */
      indentListItems: () => ReturnType
      /** Lift every list item the selection touches by one level, across mixed item types. */
      outdentListItems: () => ReturnType
      /** Turn an empty line that ends a nested item into an item of the parent list. */
      outdentEmptyListItem: () => ReturnType
    }
  }
}

function contextMatchesAllowedIndent(
  ctx: IndentContext | null,
  rules: IndentContextRule[]
): boolean {
  if (!ctx || rules.length === 0) return false
  return rules.some((r) => r.textblock === ctx.textblockName && r.parent === ctx.parentName)
}

function isIndentContextAllowed(
  state: EditorState,
  pos: number,
  rules: IndentContextRule[]
): boolean {
  const ctx = indentContextAtPos(state.doc, pos)
  return contextMatchesAllowedIndent(ctx, rules)
}

function isCaretContextAllowed(state: EditorState, rules: IndentContextRule[]): boolean {
  return isIndentContextAllowed(state, state.selection.from, rules)
}

type IndentLine = { text: string; pos: number }

/** Outdent deletes by position, not by measured chars: hop zero-width leaves (e.g. hardBreak). */
function skipZeroWidthLeaves(doc: Node, pos: number): number {
  let p = pos
  for (let node = doc.nodeAt(p); node && node.isLeaf && !node.isText; node = doc.nodeAt(p)) {
    p += node.nodeSize
  }
  return p
}

/**
 * One linear walk over the selected textblocks. Each line is targeted at its content start, so a
 * selection beginning mid-line still indents from the line start. Each line's text is read to the
 * block end, so leading-indent checks see the full line. Empty blocks are not visual lines.
 * Returns `false` if any line sits in a disallowed context.
 */
function multilineLinesIfAllowed(
  state: EditorState,
  rules: IndentContextRule[]
): false | IndentLine[] {
  const lines: IndentLine[] = []
  let disallowed = false

  // A `CellSelection` exposes only its head cell on `from`/`to`; the rest of the rectangle
  // is reachable through `ranges`. Every other selection type has exactly one range.
  for (const { $from, $to } of state.selection.ranges) {
    const from = $from.pos
    const to = $to.pos

    state.doc.nodesBetween(from, to, (node, pos) => {
      if (disallowed) return false
      if (!node.isTextblock) return true

      const start = pos + 1
      const end = start + node.content.size
      // `nodesBetween` also yields a block the selection merely touches at a
      // boundary (Shift-Down landing on the next block's first position). A line
      // needs at least one selected position, or Tab aborts on the block beyond it.
      if (Math.max(from, start) < Math.min(to, end)) {
        if (!isIndentContextAllowed(state, start, rules)) {
          disallowed = true
          return false
        }
        lines.push({ text: node.textContent, pos: start })
      }
      // Textblocks hold inline content only — no nested line to find.
      return false
    })

    if (disallowed) return false
  }

  return lines
}

/**
 * Indent extension: line-prefix indent/outdent with Tab precedence delegated to
 * list and table commands (see keyboard shortcuts).
 */
export const Indent = Extension.create<IndentOptions>({
  name: 'indent',

  priority: 25,

  addOptions() {
    return {
      indentChars: '  ',
      enabled: true,
      allowedIndentContexts: defaultAllowedIndentContexts
    }
  },

  addCommands() {
    return {
      indentListItems: () => (props: CommandProps) =>
        moveItems(props, selectedItems(props.state), 'sink'),

      outdentListItems: () => outdentItems,

      outdentEmptyListItem:
        () =>
        ({ state, tr }: CommandProps) =>
          outdentEmptyItem(state, tr),

      indent:
        () =>
        ({ tr, state, dispatch }: CommandProps) => {
          if (!this.options.enabled || !this.options.indentChars) return false

          const { selection } = state
          const { indentChars } = this.options
          const rules = this.options.allowedIndentContexts

          if (selection.empty) {
            if (!isCaretContextAllowed(state, rules)) return false
            if (dispatch) {
              tr.insertText(indentChars, selection.from, selection.to)
              dispatch(tr)
            }
            return true
          }

          const lines = multilineLinesIfAllowed(state, rules)
          if (lines === false) return false
          if (lines.length === 0) return false

          if (dispatch) {
            const positions = lines.map(({ pos }) => pos).sort((a, b) => b - a)
            for (const p of positions) {
              tr.insertText(indentChars, p, p)
            }
            dispatch(tr)
          }

          return true
        },

      outdent:
        () =>
        ({ tr, state, dispatch }: CommandProps) => {
          if (!this.options.enabled || !this.options.indentChars) return false

          const { selection } = state
          const { indentChars } = this.options
          const rules = this.options.allowedIndentContexts

          if (selection.empty) {
            if (!isCaretContextAllowed(state, rules)) return false
            const $cursor = (selection as TextSelection).$cursor
            if (!$cursor) return false

            const cursorPos = $cursor.pos
            const lineStart = $cursor.start()
            const textBeforeCursor = state.doc.textBetween(lineStart, cursorPos)
            const isAtLineStart = cursorPos === lineStart

            // Deletes count positions while the checks count chars; the window equality
            // refuses to delete zero-width leaves (e.g. hardBreak) in place of indent chars.
            const removeTrailing =
              textBeforeCursor.length >= indentChars.length &&
              state.doc.textBetween(cursorPos - indentChars.length, cursorPos) === indentChars
            // At line start there is no text before the cursor, so look forward at
            // the line's own leading indent. Otherwise Shift-Tab at line start is a no-op.
            const lineLeading = isAtLineStart ? state.doc.textBetween(lineStart, $cursor.end()) : ''
            const removeLeading =
              isAtLineStart &&
              lineLeading.startsWith(indentChars) &&
              state.doc.textBetween(lineStart, lineStart + indentChars.length) === indentChars

            if (!removeTrailing && !removeLeading) {
              return false
            }

            if (dispatch) {
              if (removeTrailing) {
                tr.delete(cursorPos - indentChars.length, cursorPos)
              } else {
                tr.delete(lineStart, lineStart + indentChars.length)
              }
              dispatch(tr)
            }

            return true
          }

          const lines = multilineLinesIfAllowed(state, rules)
          if (lines === false) return false

          const toDelete = lines
            .filter(({ text }) => text.startsWith(indentChars))
            .map(({ pos }) => skipZeroWidthLeaves(state.doc, pos))
            .filter((p) => state.doc.textBetween(p, p + indentChars.length) === indentChars)
          if (toDelete.length === 0) {
            return false
          }

          if (dispatch) {
            for (const p of toDelete.sort((a, b) => b - a)) {
              tr.delete(p, p + indentChars.length)
            }
            dispatch(tr)
          }

          return true
        }
    }
  },

  addExtensions() {
    const getEnabled = () => this.options.enabled
    // Runs ahead of the list and table keymaps (priority 100), so a list keeps its own keys.
    return [
      Extension.create({
        name: 'indentNestedListPriority',
        priority: 101,
        addKeyboardShortcuts() {
          const editor = () => this.editor
          const backspace = () => getEnabled() && handleMixedBackspace(editor())
          return {
            Tab: () => getEnabled() && handleListTab(editor(), 'sink'),
            'Shift-Tab': () => getEnabled() && handleListTab(editor(), 'lift'),
            Enter: () => getEnabled() && editor().commands.outdentEmptyListItem(),
            // The keys that reach Backspace in @tiptap/core; the last two exist on Apple only.
            Backspace: backspace,
            'Mod-Backspace': backspace,
            'Shift-Backspace': backspace,
            ...(isiOS() || isMacOS() ? { 'Ctrl-h': backspace, 'Alt-Backspace': backspace } : {})
          }
        }
      })
    ]
  },

  addProseMirrorPlugins() {
    return this.options.enabled ? [tabEscapePlugin()] : []
  },

  addKeyboardShortcuts() {
    const handleTab = (dir: 'forward' | 'back'): boolean => {
      if (!this.options.enabled) return false

      const editor = this.editor

      if (dir === 'forward') {
        if (tryGoToNextCell(editor)) return true
        return editor.commands.indent()
      }

      if (tryGoToPreviousCell(editor)) return true
      return editor.commands.outdent()
    }

    return {
      Tab: () => handleTab('forward'),
      'Shift-Tab': () => handleTab('back')
    }
  }
})
