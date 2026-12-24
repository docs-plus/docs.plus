import { Extension } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { type EditorState, Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import { canJoin } from '@tiptap/pm/transform'
import type { EditorView } from '@tiptap/pm/view'
import { yUndoPluginKey } from '@tiptap/y-tiptap'

import { ITEMS, retypeItem } from './listItems'

const MARKERS = [
  { find: /^\[([ xX]?)\] $/, list: 'taskList', item: 'taskItem' },
  { find: /^(\d+)\. $/, list: 'orderedList', item: 'listItem' },
  { find: /^[-+*] $/, list: 'bulletList', item: 'listItem' }
]

/** The marker that `text` completes at the start of an item's first line. */
const matchMarker = (state: EditorState, from: number, to: number, text: string) => {
  const $from = state.doc.resolve(from)
  const d = $from.depth
  if (from !== to || d < 3 || $from.parent.type.name !== 'paragraph') return null
  if (!ITEMS.includes($from.node(d - 1).type.name) || $from.index(d - 1) !== 0) return null
  // As the upstream input rules: text in code is never a marker.
  const beside = $from.nodeBefore ?? $from.nodeAfter
  if ($from.parent.type.spec.code || beside?.marks.some((mark) => mark.type.spec.code)) return null

  // A leaf, such as a hard break, becomes one character that no marker holds.
  const typed = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc') + text
  for (const marker of MARKERS) {
    const match = marker.find.exec(typed)
    if (match && $from.node(d - 2).type.name !== marker.list) return { ...marker, match }
  }
  return null
}

/** Changes only the item at the caret. Yjs still re-creates what sits after a split in a list. */
const retype = (state: EditorState, marker: NonNullable<ReturnType<typeof matchMarker>>) => {
  const { schema, tr } = state
  const { $from } = state.selection
  const itemPos = $from.before($from.depth - 1)
  const listType = schema.nodes[marker.list]
  const number = Number(marker.match[1])

  tr.delete($from.start(), $from.pos)
  const listPos = retypeItem(tr, itemPos, {
    list: listType,
    item: schema.nodes[marker.item],
    listAttrs: marker.list === 'orderedList' ? { start: number } : null,
    itemAttrs: marker.item === 'taskItem' ? { checked: /x/i.test(marker.match[1]) } : null
  })
  tr.setSelection(TextSelection.create(tr.doc, listPos + 3))

  // Join the list above, as the top-level markers do; a list below is left as it is.
  const before = tr.doc.resolve(listPos).nodeBefore
  const continues =
    before?.type === listType &&
    (marker.list !== 'orderedList' || before.attrs.start + before.childCount === number)
  if (continues && canJoin(tr.doc, listPos)) tr.join(listPos)

  return tr.scrollIntoView()
}

/** The next transaction becomes its own undo step, with either undo manager. */
const stopCapturing = (view: EditorView) =>
  yUndoPluginKey.getState(view.state)?.undoManager.stopCapturing()

/**
 * `[ ] `, `[x] `, `- ` and `1. ` typed at the start of an item change that item's kind. The upstream input
 * rules cannot: they wrap the paragraph, and a list cannot be the first child of an item.
 */
export const ListItemRetype = Extension.create({
  name: 'listItemRetype',

  addProseMirrorPlugins() {
    const key = new PluginKey('listItemRetype')

    /** Retypes when the text up to `from`, plus `text`, is a marker. `insert` types `text`. */
    const convert = (
      view: EditorView,
      from: number,
      to: number,
      text: string,
      insert?: () => void
    ) => {
      const marker = matchMarker(view.state, from, to, text)
      if (!marker) return false

      // Type the space first, so that one undo returns every typed character.
      insert?.()
      stopCapturing(view)
      const change = retype(view.state, marker)
      const caret = view.state.selection.from
      change.setMeta(key, { transform: change, from: caret, to: caret, text: '' })
      view.dispatch(closeHistory(change))
      stopCapturing(view)
      return true
    }

    return [
      new Plugin({
        key,
        // Read by `undoInputRule`, so Backspace right after gives the typed marker back.
        isInputRules: true,
        state: {
          init: () => null,
          apply(tr, previous) {
            const undoable = tr.getMeta(key)
            if (undoable) return undoable
            return tr.selectionSet || tr.docChanged ? null : previous
          }
        },
        props: {
          handleTextInput(view, from, to, text, insert) {
            if (view.composing) return false
            return convert(view, from, to, text, () => view.dispatch(insert()))
          },
          handleDOMEvents: {
            // An IME, such as an Android keyboard, types the marker inside a composition.
            compositionend: (view) => {
              setTimeout(() => {
                const { selection } = view.state
                if (selection.empty && !view.isDestroyed) {
                  convert(view, selection.from, selection.from, '')
                }
              })
              return false
            }
          }
        }
      })
    ]
  }
})
