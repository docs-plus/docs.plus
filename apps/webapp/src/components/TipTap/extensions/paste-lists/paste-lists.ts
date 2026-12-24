import { Extension } from '@tiptap/core'
import { Fragment, type Node as PMNode } from '@tiptap/pm/model'
import {
  AllSelection,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Transaction
} from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

import { ITEMS, sameKind } from '../../listItems'
import { normalizePastedListHtml } from './pasteListHtml'

const LISTS = ['bulletList', 'orderedList', 'taskList']

const isList = (node: PMNode) => LISTS.includes(node.type.name)

/** One plain item with one line is a copied line, so it still joins the line it lands in. */
const isLine = ({ childCount, firstChild }: Fragment) =>
  childCount === 1 &&
  isList(firstChild!) &&
  firstChild!.type.name !== 'taskList' &&
  firstChild!.childCount === 1 &&
  firstChild!.firstChild!.childCount === 1

const holdsList = (node: PMNode): boolean => isList(node) || node.content.content.some(holdsList)

/** The open ends of a slice may hold an empty item or quote, which the schema refuses. */
const fill = (content: Fragment): Fragment | null => {
  const nodes: PMNode[] = []
  for (const node of content.content) {
    if (node.isLeaf) {
      nodes.push(node)
      continue
    }
    const inner = fill(node.content)
    if (!inner) return null
    const filled = node.type.validContent(inner)
      ? node.copy(inner)
      : node.type.createAndFill(node.attrs, inner, node.marks)
    if (!filled) return null
    nodes.push(filled)
  }
  return Fragment.fromArray(nodes)
}

/** Gives `children` to the last item of the list that ends `content`. */
const adoptChildren = (content: Fragment, children: Fragment): Fragment => {
  const list = content.lastChild!
  const item = list.lastChild!
  const items = list.content.replaceChild(
    list.childCount - 1,
    item.copy(item.content.append(children))
  )
  return content.replaceChild(content.childCount - 1, list.copy(items))
}

/** Sends the change, unless it would leave a document the schema refuses. */
const dispatchPaste = (view: EditorView, tr: Transaction, markdown = false): boolean => {
  try {
    tr.doc.check()
  } catch {
    return false
  }
  if (!markdown) {
    view.dispatch(tr.scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'))
    return true
  }
  // Parsed Markdown is final: `paste` runs paste rules on it, and a scroll here reads as typing.
  view.dispatch(tr)
  view.dispatch(view.state.tr.scrollIntoView())
  return true
}

/** The caret goes to the end of the pasted text, or past a rule, media or table that ends it. */
const putCaret = (tr: Transaction, end: number, last: PMNode) => {
  const past = last.isLeaf || last.type.spec.tableRole === 'table'
  const found = Selection.findFrom(tr.doc.resolve(end), past ? 1 : -1, true)
  if (found) return void tr.setSelection(found)
  // A rule or embed with nothing after it would be selected, and the next key would replace it.
  if (last.isLeaf) tr.insert(end, tr.doc.type.schema.nodes.paragraph.create())
  tr.setSelection(Selection.near(tr.doc.resolve(end)))
}

/**
 * The default fit puts the first item of a list into the Title and drops its box, so a paste over
 * the whole document keeps the list whole under an empty Title.
 */
const pasteOverDocument = (view: EditorView, content: Fragment): boolean => {
  const { doc, schema, tr } = view.state
  const title = schema.nodes.heading.create({ level: 1 })
  tr.replaceWith(0, doc.content.size, content.addToStart(title))
  putCaret(tr, tr.doc.content.size, content.lastChild!)
  return dispatchPaste(view, tr)
}

/**
 * Places pasted lists as whole blocks. ProseMirror's own fit melts the first item into the line it
 * lands in, which drops that item's box or number and can leave an empty item behind.
 */
export const pasteListBlocks = (
  view: EditorView,
  slice: Fragment,
  { fromWord = false, markdown = false } = {}
): boolean => {
  const { state } = view
  let content = fill(slice)
  if (!content?.firstChild) return false
  const listAtEnd = isList(content.firstChild) || isList(content.lastChild!)
  // A Word list paragraph is copied whole, so even one of them is a list.
  if (!fromWord && isLine(content)) return false
  if (state.selection instanceof AllSelection) {
    const { firstChild } = content
    return !firstChild.isTextblock && holdsList(firstChild) && pasteOverDocument(view, content)
  }
  if (!listAtEnd || !(state.selection instanceof TextSelection)) return false

  const tr = state.tr
  if (!state.selection.empty) tr.deleteSelection()
  // Headings keep the default paste, so the Title rules stay in charge there.
  if (tr.selection.$from.parent.type.name !== 'paragraph') return false

  // A paragraph at either end of the paste still joins the line, as pasted paragraphs do.
  const head = content.firstChild!
  if (head.type.name === 'paragraph' && tr.selection.$from.parentOffset > 0) {
    tr.insert(tr.selection.from, head.content)
    content = content.cut(head.nodeSize)
  }

  const { $from } = tr.selection
  const line = $from.parent
  const foot = content.lastChild!
  const tail =
    foot.type.name === 'paragraph' && $from.parentOffset < line.content.size ? foot.content : null
  if (tail) content = content.cut(0, content.size - foot.nodeSize)

  const container = $from.node(-1)
  const inItem = ITEMS.includes(container.type.name) && $from.index(-1) === 0
  // The pasted blocks go beside the whole item, or beside the paragraph outside a list.
  const depth = inItem ? $from.depth - 1 : $from.depth
  const bare = !line.content.size
  // An empty parent item hands its sub-lists to the last pasted item.
  const children = bare && inItem ? container.content.cut(line.nodeSize) : Fragment.empty
  const adopts = children.size > 0 && isList(content.lastChild!)
  const empty = bare && (!inItem || !children.size || adopts)
  if (adopts) content = adoptChildren(content, children)
  let from = $from.before(depth)
  let to = $from.after(depth)
  // Where the rest of the line starts, when pasted text goes in front of it.
  let rest = $from.pos

  if (!empty) {
    if ($from.parentOffset === 0) to = from
    else if ($from.parentOffset === line.content.size) from = to
    else {
      const levels = inItem ? 2 : 1
      const after = inItem ? [{ type: container.type }, { type: line.type, attrs: line.attrs }] : []
      tr.split($from.pos, levels, after.length ? after : undefined)
      from = to = $from.pos + levels
      rest = from + levels
    }
  }
  let caret = 0
  let mapFrom = 0
  if (tail) {
    tr.insert(rest, tail)
    caret = rest + tail.size
    mapFrom = tr.steps.length
  }

  let pasted = content
  let merged = false
  if (inItem) {
    const list = $from.node(-2)
    if (content.childCount === 1 && sameKind(list, content.firstChild!)) {
      pasted = content.firstChild!.content
      merged = true
    } else if (empty && list.childCount === 1) {
      // The list goes with its only, empty item.
      from -= 1
      to += 1
    } else {
      // Another kind of list splits this one around the paste, and numbers count on.
      tr.delete(from, to)
      const $at = tr.doc.resolve(from)
      const index = $at.index()
      if (index === 0) from -= 1
      else if (index === $at.parent.childCount) from += 1
      else {
        tr.split(from)
        from += 1
        const { start } = $at.parent.attrs
        if (start != null) {
          tr.setNodeMarkup(from, null, { ...$at.parent.attrs, start: start + index })
        }
      }
      to = from
    }
  }

  tr.replaceWith(from, to, pasted)
  if (tail) tr.setSelection(TextSelection.create(tr.doc, tr.mapping.slice(mapFrom).map(caret)))
  else {
    // Adopted sub-lists sit after the pasted text, inside the item and, unmerged, its list.
    const skip = adopts ? children.size + (merged ? 1 : 2) : 0
    putCaret(tr, from + pasted.size - skip, pasted.lastChild!)
  }
  return dispatchPaste(view, tr, markdown)
}

/**
 * Pasted lists from other apps. A copy from any ProseMirror editor, the pad included, is left to
 * the default paste.
 */
export const PasteLists = Extension.create({
  name: 'pasteLists',

  addProseMirrorPlugins() {
    // Set by the HTML hook and read by the paste that follows it at once.
    let external = false
    let fromWord = false

    return [
      new Plugin({
        key: new PluginKey('pasteLists'),
        props: {
          transformPastedHTML: (html) => {
            external = !html.includes('data-pm-slice')
            fromWord = external && /mso-list:|ListContainerWrapper/i.test(html)
            return external ? normalizePastedListHtml(html) : html
          },
          handlePaste: (view, _event, slice) => {
            // A copy from the pad keeps the default paste, except over the whole document.
            const run = external || view.state.selection instanceof AllSelection
            const word = fromWord
            external = fromWord = false
            return run && pasteListBlocks(view, slice.content, { fromWord: word })
          }
        }
      })
    ]
  }
})
