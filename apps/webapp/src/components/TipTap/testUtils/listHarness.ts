import { Indent } from '@docs.plus/extension-indent'
import { Editor, type Extensions, type JSONContent } from '@tiptap/core'
import { Collaboration } from '@tiptap/extension-collaboration'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { TableKit } from '@tiptap/extension-table'
import type { Node as PMNode } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import StarterKit from '@tiptap/starter-kit'
import { yUndoPluginKey } from '@tiptap/y-tiptap'
import * as Y from 'yjs'

import { PasteLists } from '../extensions/paste-lists/paste-lists'
import { TitleDocument } from '../extensions/title-document'
import { HeadingJoinGuard } from '../headingJoinGuard'
import { ListGapJoin } from '../listGapJoin'
import { ListItemRetype } from '../listItemRetype'
import { ListKeymapWithoutTab } from '../listKeymapWithoutTab'
import { ListNodeSelectionGuard } from '../listNodeSelectionGuard'
import { ListToggleGuard } from '../listToggleGuard'

/**
 * A list-only copy of the pad extension list, with the same priorities and order as TipTap.tsx.
 * Fixtures mark the caret with `|`, or a range with `<` and `>`, inside any text.
 */

export type Block = JSONContent

const textContent = (value: string): Block[] | undefined =>
  value ? [{ type: 'text', text: value }] : undefined
const block = (type: string, ...content: Block[]): Block => ({ type, content })

export const p = (value: string): Block => ({ type: 'paragraph', content: textContent(value) })
export const h = (level: number, value: string): Block => ({
  type: 'heading',
  attrs: { level },
  content: textContent(value)
})
export const code = (value: string): Block => ({ type: 'codeBlock', content: textContent(value) })
export const hr = (): Block => ({ type: 'horizontalRule' })

const itemContent = (content: Array<string | Block>): Block[] =>
  content.map((child) => (typeof child === 'string' ? p(child) : child))

export const li = (...content: Array<string | Block>): Block =>
  block('listItem', ...itemContent(content))
export const task = (...content: Array<string | Block>): Block => ({
  type: 'taskItem',
  attrs: { checked: false },
  content: itemContent(content)
})
export const done = (...content: Array<string | Block>): Block => ({
  type: 'taskItem',
  attrs: { checked: true },
  content: itemContent(content)
})
export const ul = (...items: Block[]) => block('bulletList', ...items)
export const ol = (...items: Block[]) => block('orderedList', ...items)
export const olAt = (start: number, ...items: Block[]): Block => ({
  ...ol(...items),
  attrs: { start }
})
export const tl = (...items: Block[]) => block('taskList', ...items)
export const quote = (...content: Block[]) => block('blockquote', ...content)
export const cell = (...content: Array<string | Block>) =>
  block('tableCell', ...itemContent(content))
export const tr = (...cells: Block[]) => block('tableRow', ...cells)
export const table = (...rows: Block[]) => block('table', ...rows)

/** Removes the selection marks and returns where they were, by textblock index. */
const takeMarks = (blocks: Block[]) => {
  const found: Record<string, { index: number; offset: number }> = {}
  let index = 0
  const visit = (node: Block): Block => {
    if (['paragraph', 'heading', 'codeBlock'].includes(node.type!)) {
      const raw = node.content?.[0]?.text ?? ''
      let clean = ''
      for (const char of raw) {
        if (char === '|' || char === '<' || char === '>')
          found[char] = { index, offset: clean.length }
        else clean += char
      }
      index++
      // Keep the marks of the text, such as inline code.
      const marked = clean ? [{ ...node.content![0], text: clean }] : undefined
      return { ...node, content: marked }
    }
    return node.content ? { ...node, content: node.content.map(visit) } : node
  }
  return { content: blocks.map(visit), found }
}

const textblockStarts = (doc: PMNode) => {
  const starts: number[] = []
  doc.descendants((node, pos) => {
    if (node.isTextblock) starts.push(pos + 1)
  })
  return starts
}

export type Peer = { editor: Editor; doc: Y.Doc; errors: string[] }

const peers: Peer[] = []

export const createPeer = (seed?: Y.Doc, extra: Extensions = []): Peer => {
  const doc = new Y.Doc()
  if (seed) Y.applyUpdate(doc, Y.encodeStateAsUpdate(seed))
  const errors: string[] = []
  const editor = new Editor({
    element: document.body.appendChild(document.createElement('div')),
    enableContentCheck: true,
    onContentError: ({ error }) => {
      errors.push(error.message)
    },
    extensions: [
      StarterKit.configure({
        document: false,
        undoRedo: false,
        trailingNode: false,
        link: false,
        listKeymap: false
      }),
      ListKeymapWithoutTab,
      ListGapJoin,
      HeadingJoinGuard,
      ListNodeSelectionGuard,
      ListToggleGuard,
      ListItemRetype,
      PasteLists,
      TaskList,
      TaskItem.configure({ nested: true }),
      TitleDocument,
      Indent.configure({
        indentChars: '\t',
        allowedIndentContexts: [
          { textblock: 'paragraph', parent: 'doc' },
          { textblock: 'paragraph', parent: 'blockquote' },
          { textblock: 'heading', parent: 'doc' }
        ]
      }),
      TableKit,
      Collaboration.configure({ document: doc }),
      ...extra
    ]
  })
  const peer = { editor, doc, errors }
  peers.push(peer)
  return peer
}

export const destroyPeers = () => {
  for (const { editor, doc } of peers.splice(0)) {
    editor.destroy()
    doc.destroy()
  }
  document.body.innerHTML = ''
}

/** The next change becomes its own undo step. */
export const stopCapturing = (editor: Editor) =>
  yUndoPluginKey.getState(editor.state)?.undoManager.stopCapturing()

/** Writes the fixture below a Title and places the selection where the marks were. */
export const load = (editor: Editor, ...blocks: Block[]) => {
  const { content, found } = takeMarks([h(1, 'Title'), ...blocks])
  editor.commands.setContent({ type: 'doc', content })
  const starts = textblockStarts(editor.state.doc)
  const at = (mark: string) => starts[found[mark].index] + found[mark].offset
  const anchor = found['<'] ? at('<') : found['|'] ? at('|') : 1
  const head = found['>'] ? at('>') : anchor
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, anchor, head))
  )
  stopCapturing(editor)
}

export const open = (...blocks: Block[]): Editor => {
  const { editor } = createPeer()
  load(editor, ...blocks)
  return editor
}

const NAMES: Record<string, string> = {
  bulletList: 'ul',
  orderedList: 'ol',
  taskList: 'tl',
  listItem: 'li',
  blockquote: 'quote',
  table: 'table',
  tableRow: 'tr',
  tableCell: 'td',
  tableHeader: 'th'
}

/** The whole document and the selection, as one line. The Title is left out. */
export const show = (editor: Editor): string => {
  const { selection, doc } = editor.state
  const marks = new Map<number, string>()
  if (selection instanceof TextSelection) {
    if (selection.empty) marks.set(selection.from, '|')
    else {
      marks.set(selection.from, '<')
      marks.set(selection.to, '>')
    }
  }

  const inline = (node: PMNode, start: number) => {
    let out = ''
    node.forEach((child, offset) => {
      const text = child.isText ? child.text! : '↵'
      for (let i = 0; i < child.nodeSize; i++)
        out += (marks.get(start + offset + i) ?? '') + text[i]
    })
    return out + (marks.get(start + node.content.size) ?? '')
  }

  const render = (node: PMNode, pos: number): string => {
    if (node.isTextblock) {
      const prefix =
        node.type.name === 'heading'
          ? `h${node.attrs.level}`
          : node.type.name === 'codeBlock'
            ? 'code'
            : ''
      return `${prefix}"${inline(node, pos + 1)}"`
    }
    if (node.isLeaf) return node.type.name === 'horizontalRule' ? 'hr' : node.type.name
    const children: string[] = []
    node.forEach((child, offset) => children.push(render(child, pos + 1 + offset)))
    let name = NAMES[node.type.name] ?? node.type.name
    if (node.type.name === 'taskItem') name = node.attrs.checked ? '[x]' : '[ ]'
    if (node.type.name === 'orderedList' && node.attrs.start !== 1) name += `@${node.attrs.start}`
    return `${name}(${children.join(' ')})`
  }

  const blocks: string[] = []
  doc.forEach((node, offset, index) => {
    if (index > 0) blocks.push(render(node, offset))
  })
  const special =
    selection instanceof TextSelection ? '' : ` {${selection.constructor.name} ${selection.from}}`
  return blocks.join(' ') + special
}

const KEYS: Record<string, KeyboardEventInit> = {
  Tab: { key: 'Tab', keyCode: 9 },
  Enter: { key: 'Enter', keyCode: 13 },
  Backspace: { key: 'Backspace', keyCode: 8 },
  Delete: { key: 'Delete', keyCode: 46 },
  Escape: { key: 'Escape', keyCode: 27 },
  ArrowLeft: { key: 'ArrowLeft', keyCode: 37 },
  '7': { key: '&', keyCode: 55 },
  '8': { key: '*', keyCode: 56 },
  '9': { key: '(', keyCode: 57 },
  z: { key: 'z', keyCode: 90 }
}

/** A real keydown on the editor, such as `Shift-Tab` or `Mod-Shift-8`. True when consumed. */
export const press = (editor: Editor, chord: string): boolean => {
  const parts = chord.split('-')
  const key = parts.pop()!
  const event = new KeyboardEvent('keydown', {
    ...KEYS[key],
    // jsdom is not a Mac, so Mod is Control.
    ctrlKey: parts.includes('Mod') || parts.includes('Ctrl'),
    shiftKey: parts.includes('Shift'),
    altKey: parts.includes('Alt'),
    bubbles: true,
    cancelable: true
  })
  editor.view.dom.dispatchEvent(event)
  return event.defaultPrevented
}

/** Types through the input rules, one character at a time. */
export const type = (editor: Editor, text: string) => {
  for (const char of text) {
    const { view } = editor
    const { from, to } = view.state.selection
    const insert = () => view.state.tr.insertText(char, from, to)
    if (!view.someProp('handleTextInput', (handle) => handle(view, from, to, char, insert)))
      view.dispatch(insert())
  }
}

/** One press and one undo return the exact document and selection, and redo repeats them (C4). */
export const expectUndoRedo = (editor: Editor, before: string, after: string) => {
  editor.commands.undo()
  expect(show(editor)).toBe(before)
  editor.commands.redo()
  expect(show(editor)).toBe(after)
}

/** Gives each peer the changes of the other one. */
export const sync = (a: Peer, b: Peer) => {
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc))
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc))
}

/** Types at the end of the line that holds `text`, as a second user would. */
export const append = (editor: Editor, text: string, added: string) => {
  let end = 0
  editor.state.doc.descendants((node, pos) => {
    if (node.isTextblock && node.textContent === text) end = pos + 1 + node.content.size
  })
  editor.view.dispatch(editor.state.tr.insertText(added, end))
}
