import { restoreLineSelection } from '@docs.plus/extension-indent'
import { type CommandProps, commands, Extension, getNodeType, type RawCommands } from '@tiptap/core'
import type { Node as PMNode, NodeType, ResolvedPos } from '@tiptap/pm/model'
import { wrapRangeInList } from '@tiptap/pm/schema-list'
import { Selection, TextSelection, type Transaction } from '@tiptap/pm/state'

import { ITEMS, joinSameKind, type ListKind, retypeItem } from './listItems'

/** A list item that owns a selected line. `first` means its own first line is selected. */
type Item = { pos: number; end: number; listPos: number; first: boolean }

/** Depth of the list item that owns the line at `$pos`. A table cell in between ends the search. */
const itemDepthAt = ($pos: ResolvedPos) => {
  for (let d = $pos.depth; d > 0; d--) {
    const node = $pos.node(d)
    if (ITEMS.includes(node.type.name)) return d
    if (/cell/.test(node.type.spec.tableRole ?? '')) break
  }
  return 0
}

/**
 * The selected items and the selected paragraphs outside lists. Headings and code blocks outside
 * lists are left alone, so a list button never changes them.
 */
const selectedLines = ({ doc, selection }: Transaction) => {
  const lines = new Set<number>()
  if (selection.empty) {
    if (selection.$from.parent.isTextblock) lines.add(selection.$from.start())
  } else {
    for (const { $from, $to } of selection.ranges) {
      doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
        if (!node.isTextblock) return true
        const start = pos + 1
        const end = start + node.content.size
        // A line needs a selected position: Shift-Down ends on the next line's first position.
        const touched = node.content.size
          ? Math.max($from.pos, start) < Math.min($to.pos, end)
          : $from.pos <= start && $to.pos > start
        if (touched) lines.add(start)
        return false
      })
    }
  }

  // A selected block, such as media, has no line. The item that holds it counts.
  if (!lines.size) lines.add(selection.from)

  const items = new Map<number, Item>()
  const paragraphs: number[] = []
  for (const start of lines) {
    const $pos = doc.resolve(start)
    const d = itemDepthAt($pos)
    // A line in a quote inside an item is its own line, not the item's.
    if (!d || $pos.depth > d + 1) {
      if ($pos.parent.type.name === 'paragraph') paragraphs.push(start - 1)
      continue
    }
    const pos = $pos.before(d)
    const first = $pos.index(d) === 0
    items.set(pos, {
      pos,
      end: $pos.after(d),
      listPos: $pos.before(d - 1),
      first: first || Boolean(items.get(pos)?.first)
    })
  }
  return { items: [...items.values()], paragraphs }
}

/** The list that #679 turns as one holds a checked item that the user did not select. */
const losesUnselectedCheck = (list: PMNode, listPos: number, selected: Set<number>): boolean => {
  if (list.type.name !== 'taskList') return false
  let loses = false
  list.forEach((item, offset) => {
    const pos = listPos + 1 + offset
    if (item.attrs.checked && !selected.has(pos)) loses = true
    item.forEach((child, childOffset) => {
      if (child.type === list.type) {
        loses = losesUnselectedCheck(child, pos + 1 + childOffset, selected) || loses
      }
    })
  })
  return loses
}

/**
 * A nested command reads `props.state`, which keeps the old selection until `state.tr` is read.
 */
const caretIn = (props: CommandProps, linePos: number) => {
  props.tr.setSelection(Selection.findFrom(props.tr.doc.resolve(linePos), 1, true)!)
  void props.state.tr
}

/** Joins the list at `listPos` with a list of its kind on each side. */
const joinAround = (tr: Transaction, listPos: number, list: NodeType) => {
  joinSameKind(tr, listPos + tr.doc.nodeAt(listPos)!.nodeSize, list)
  joinSameKind(tr, listPos, list)
}

/** Wraps the selected paragraphs of one parent that follow each other into one list. */
const wrapParagraphs = (tr: Transaction, first: number, last: number, kind: ListKind) => {
  const range = tr.doc.resolve(first + 1).blockRange(tr.doc.resolve(last + 1))
  if (!range || !wrapRangeInList(tr, range, kind.list, kind.listAttrs)) return
  joinAround(tr, range.start, kind.list)
}

/** Positions of paragraphs, grouped where they are next to each other. */
const paragraphRuns = (doc: PMNode, paragraphs: number[]) => {
  const runs: Array<{ first: number; last: number }> = []
  for (const pos of [...paragraphs].sort((a, b) => a - b)) {
    const run = runs[runs.length - 1]
    if (run && run.last + doc.nodeAt(run.last)!.nodeSize === pos) run.last = pos
    else runs.push({ first: pos, last: pos })
  }
  return runs
}

/**
 * A list button changes the selected lines only. An item moves with its sub-lists, which keep
 * their kind. A shape with no safe result, such as a later line of an item, stays as it is.
 */
const toggleListSafely: RawCommands['toggleList'] =
  (listTypeOrName, itemTypeOrName, keepMarks, attributes = {}) =>
  (props) => {
    const { tr, state } = props
    const list = getNodeType(listTypeOrName, state.schema)
    const item = getNodeType(itemTypeOrName, state.schema)
    const kind: ListKind = { list, item, listAttrs: attributes }
    const before = { doc: tr.doc, selection: tr.selection }
    const stepsBefore = tr.steps.length

    const { items, paragraphs } = selectedLines(tr)
    // With only later lines of items selected, such as a caret there, those items count.
    const whole = items.some((i) => i.first) || paragraphs.length > 0
    const selected = whole ? items.filter((i) => i.first) : items
    if (!selected.length && !paragraphs.length) return false
    const roots = selected.filter((i) => !selected.some((o) => o.pos < i.pos && i.pos < o.end))
    const isTarget = (listPos: number) => before.doc.nodeAt(listPos)!.type === list
    const picked = new Set(selected.map((i) => i.pos))
    const others = items.filter((i) => !picked.has(i.pos))

    // A selected bullet or number sub-line joins the change. A checklist keeps its boxes.
    const plainOdd = selected.filter(
      (i) => !isTarget(i.listPos) && before.doc.nodeAt(i.listPos)!.type.name !== 'taskList'
    )

    if (
      !paragraphs.length &&
      !plainOdd.length &&
      [...roots, ...others].every((i) => isTarget(i.listPos))
    ) {
      // Turn off, last first, so the earlier positions stay true.
      for (const { pos } of roots.sort((a, b) => b.pos - a.pos)) {
        caretIn(props, pos + 2)
        props.commands.outdentListItems()
      }
    } else {
      let odd = roots.filter((i) => !isTarget(i.listPos))
      if (!odd.length && !paragraphs.length) odd = plainOdd
      const targets = new Map<number, Item[]>()
      for (const item of odd)
        targets.set(item.listPos, [...(targets.get(item.listPos) ?? []), item])
      // A change inside an item moves the items after it, so each item position is read again.
      const collected = tr.steps.length
      const now = (pos: number) => tr.mapping.slice(collected).map(pos)
      // Last first, so the earlier list and paragraph positions stay true.
      const changes = [
        ...[...targets].map(([listPos, members]) => ({
          at: listPos,
          run: () => {
            const kept = new Set([...picked].map(now))
            if (!losesUnselectedCheck(tr.doc.nodeAt(listPos)!, listPos, kept)) {
              caretIn(props, now(members[0].pos) + 2)
              commands.toggleList(listTypeOrName, itemTypeOrName, keepMarks, attributes)(props)
              return
            }
            for (const member of members.sort((a, b) => b.pos - a.pos)) {
              joinAround(tr, retypeItem(tr, now(member.pos), kind), list)
            }
          }
        })),
        ...paragraphRuns(tr.doc, paragraphs).map(({ first, last }) => ({
          at: first,
          run: () => wrapParagraphs(tr, first, last, kind)
        }))
      ]
      for (const change of changes.sort((a, b) => b.at - a.at)) change.run()
    }

    if (before.selection instanceof TextSelection) restoreLineSelection(before, tr)
    else tr.setSelection(before.selection.map(tr.doc, tr.mapping.slice(stepsBefore)))
    return tr.steps.length > stepsBefore
  }

/** The list buttons, shortcuts and slash rows all go through `toggleList`. */
export const ListToggleGuard = Extension.create({
  name: 'listToggleGuard',
  addCommands() {
    return { toggleList: toggleListSafely }
  }
})
