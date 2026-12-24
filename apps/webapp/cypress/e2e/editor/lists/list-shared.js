export const EDITOR = '.docy_editor .tiptap.ProseMirror'

export const block = (type, content, attrs) => ({ type, ...(attrs && { attrs }), content })
export const p = (text) =>
  text ? block('paragraph', [{ type: 'text', text }]) : { type: 'paragraph' }
export const h = (level, text) => block('heading', [{ type: 'text', text }], { level })
const items = (content) => content.map((c) => (typeof c === 'string' ? p(c) : c))
export const li = (...c) => block('listItem', items(c))
export const task = (...c) => block('taskItem', items(c), { checked: false })
export const done = (...c) => block('taskItem', items(c), { checked: true })
export const ul = (...c) => block('bulletList', c)
export const ol = (...c) => block('orderedList', c)
export const tl = (...c) => block('taskList', c)
export const table = (...rows) => block('table', rows)
export const row = (...cells) => block('tableRow', cells)
export const cell = (...c) => block('tableCell', items(c))

const NAMES = {
  bulletList: 'ul',
  orderedList: 'ol',
  taskList: 'tl',
  listItem: 'li',
  table: 'table',
  tableRow: 'tr',
  tableCell: 'td'
}

/** The document below the Title as one line, with `|` at the caret or `<` `>` around a range. */
export const show = (editor) => {
  const { doc, selection } = editor.state
  const marks = new Map()
  if (selection.empty) marks.set(selection.from, '|')
  else {
    marks.set(selection.from, '<')
    marks.set(selection.to, '>')
  }
  const render = (node, pos) => {
    if (node.isTextblock) {
      let out = ''
      const text = node.textContent
      for (let i = 0; i <= text.length; i++) out += (marks.get(pos + 1 + i) ?? '') + (text[i] ?? '')
      return `${node.type.name === 'heading' ? `h${node.attrs.level}` : ''}"${out}"`
    }
    if (node.isLeaf) return node.type.name
    const children = []
    node.forEach((child, offset) => children.push(render(child, pos + 1 + offset)))
    let name = NAMES[node.type.name] ?? node.type.name
    if (node.type.name === 'taskItem') name = node.attrs.checked ? '[x]' : '[ ]'
    if (node.type.name === 'orderedList' && node.attrs.start > 1) name = `ol@${node.attrs.start}`
    return `${name}(${children.join(' ')})`
  }
  const blocks = []
  doc.forEach((node, offset, index) => index > 0 && blocks.push(render(node, offset)))
  return blocks.join(' ')
}

export const expectDoc = (expected) =>
  cy.window().should((win) => expect(show(win._editor)).to.equal(expected))

/** Loads blocks below a Title, then puts the caret or range at `from` and `to`. */
export const seed = (blocks, from, to = from) => {
  cy.window().then((win) => {
    const editor = win._editor
    editor.commands.setContent({ type: 'doc', content: [h(1, 'Title'), ...blocks] })
    const at = ([text, offset]) => {
      let found = null
      editor.state.doc.descendants((node, pos) => {
        if (found == null && node.isTextblock && node.textContent === text) found = pos + 1 + offset
      })
      expect(found, `line "${text}"`).to.be.a('number')
      return found
    }
    editor.commands.setTextSelection({ from: at(from), to: at(to) })
    editor.view.focus()
  })
  cy.get(EDITOR).should('have.focus')
  // Outlast the Yjs undo captureTimeout (500 ms) so the seed and the key stay two steps.
  cy.wait(700)
}
