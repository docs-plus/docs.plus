/**
 * Where the caret is, and where typed text lands, around mixed lists. Real keys and real clicks.
 */
import {
  block,
  cell,
  done,
  EDITOR,
  expectDoc,
  h,
  li,
  ol,
  p,
  row,
  seed,
  table,
  task,
  tl,
  ul
} from './list-shared'

const MOD = Cypress.platform === 'darwin' ? 'Meta' : 'Control'

const code = (text) => block('codeBlock', [{ type: 'text', text }])
const quote = (...content) => block('blockquote', content)

const MIXED = [
  p('before'),
  ul(li('one', 'more'), li('two', ol(li('three', tl(done('four'), task('five', ul(li('six')))))))),
  h(2, 'Head'),
  block('orderedList', [li('seven')], { start: 3 }),
  tl(task('eight')),
  code('code'),
  table(row(cell(ul(li('cell'))), cell('other'))),
  quote(ul(li('quoted'))),
  p('after')
]

const LINES = ['before', 'one', 'more', 'two', 'three', 'four', 'five', 'six', 'Head'].concat([
  'seven',
  'eight',
  'code',
  'cell',
  'other',
  'quoted',
  'after'
])

/** The line that holds the caret, and the offset in it. The DOM caret must agree. */
const caret = (win) => {
  const { view, state } = win._editor
  const { $head, head } = state.selection
  const dom = win.getSelection()
  expect(view.posAtDOM(dom.focusNode, dom.focusOffset), 'DOM caret').to.equal(head)
  return [$head.parent.textContent, $head.parentOffset]
}
const expectCaret = (line, offset) =>
  cy.window().should((win) => expect(caret(win)).to.deep.equal([line, offset]))

const snapshot = () =>
  cy.window().then((win) => ({
    doc: win._editor.getJSON(),
    selection: win._editor.state.selection.toJSON()
  }))

const expectSnapshot = (saved) =>
  cy.window().should((win) => {
    expect(win._editor.getJSON()).to.deep.equal(saved.doc)
    expect(win._editor.state.selection.toJSON()).to.deep.equal(saved.selection)
  })

/** Undo gives the exact document and selection back, and redo repeats them. */
const expectUndoRedo = (before) => {
  snapshot().then((after) => {
    cy.realPress([MOD, 'z'])
    expectSnapshot(before)
    cy.realPress([MOD, 'Shift', 'z'])
    expectSnapshot(after)
  })
}

// A heading also holds its action widgets, so it is matched by part of its text.
const clickLine = (text) =>
  (text === 'Head'
    ? cy.contains(`${EDITOR} h2`, text)
    : cy.contains(`${EDITOR} p, ${EDITOR} code`, new RegExp(`^${text}$`))
  ).realClick()

const walkBack = (lines) =>
  lines.forEach((line) => {
    cy.realPress('ArrowLeft')
    expectCaret(line, line.length)
    cy.realPress('Home')
    expectCaret(line, 0)
  })

describe('Caret around mixed lists', () => {
  beforeEach(() => {
    // The toolbar folds tools into More on a narrow window.
    cy.viewport(1280, 800)
    cy.visitEditor({ persist: true, clearDoc: true, docName: 'list-caret' })
  })

  it('walks every line with the arrow keys, forward and back', () => {
    seed(MIXED, ['before', 0])
    LINES.slice(1).forEach((line, index) => {
      cy.realPress('End')
      expectCaret(LINES[index], LINES[index].length)
      cy.realPress('ArrowRight')
      expectCaret(line, 0)
    })
    // ArrowLeft after a table skips it, with or without lists, so the walk back starts before it.
    seed(MIXED, ['code', 0])
    walkBack(LINES.slice(0, LINES.indexOf('code')).reverse())
  })

  it('puts the caret on the clicked line, and typed text lands there', () => {
    seed(MIXED, ['before', 0])
    LINES.forEach((line) => {
      clickLine(line)
      cy.window().should((win) => expect(caret(win)[0]).to.equal(line))
    })
    clickLine('five')
    cy.realPress('End')
    cy.realType('Q')
    expectCaret('fiveQ', 5)
  })

  it('keeps a Shift-arrow range on the same text through Tab, Shift-Tab and a type change', () => {
    seed([ul(li('one'), li('two'), li('three'))], ['two', 1])
    const selected = () =>
      cy.window().then((win) => {
        const { from, to } = win._editor.state.selection
        return win._editor.state.doc.textBetween(from, to, '/')
      })
    cy.realPress(['Shift', 'ArrowDown'])
    selected().then((text) => {
      expect(text).to.match(/^wo\/t/)
      for (const chord of ['Tab', ['Shift', 'Tab'], [MOD, 'Shift', '7'], [MOD, 'Shift', '9']]) {
        cy.realPress(chord)
        selected().should('equal', text)
      }
    })
    cy.realType('Q')
    cy.window().should((win) => expect(caret(win)[0]).to.match(/^tQ/))
  })

  it('returns from an empty deep item one level for each Enter', () => {
    seed(MIXED, ['six', 3])
    cy.realPress('Enter')
    expectCaret('', 0)
    cy.realPress('Enter')
    cy.wait(700)
    cy.realType('Q')
    expectDoc(
      '"before" ul(li("one" "more") li("two" ol(li("three" tl([x]("four") [ ]("five" ul(li("six"))) [ ]("Q|"))))))' +
        ' h2"Head" ol@3(li("seven")) tl([ ]("eight")) "code" table(tr(td(ul(li("cell"))) td("other")))' +
        ' blockquote(ul(li("quoted"))) "after"'
    )
  })

  it('splits, joins and moves an item, and Undo gives the caret back', () => {
    seed([p('a'), ul(li('one', ol(li('two', tl(done('three')))))), p('z')], ['two', 1])
    for (const chord of ['Enter', 'Backspace', 'Delete', ['Shift', 'Tab'], [MOD, 'Shift', '8']]) {
      snapshot().then((before) => {
        cy.realPress(chord)
        cy.window().should((win) => expect(win._editor.getJSON()).not.to.deep.equal(before.doc))
        expectUndoRedo(before)
        cy.realPress([MOD, 'z'])
        expectSnapshot(before)
        cy.wait(600)
      })
    }
  })

  it('puts the caret back at the split of a heading after Undo', () => {
    seed([ul(li('one')), h(2, 'Head'), p('z')], ['Head', 2])
    snapshot().then((before) => {
      cy.realPress('Enter')
      expectCaret('ad', 0)
      expectUndoRedo(before)
    })
  })

  it('changes a list from the toolbar and keeps the caret in its line', () => {
    seed(MIXED, ['eight', 3])
    cy.get('[data-testid="toolbar-lists"]').click()
    cy.get('[data-testid="toolbar-ordered-list"]').click()
    cy.get(EDITOR).should('have.focus')
    expectCaret('eight', 3)
    cy.realType('Q')
    expectCaret('eigQht', 4)
  })

  it('changes a list from a slash row and keeps typing at the same place', () => {
    seed([p('a'), ul(li('one'), li('two')), p('z')], ['two', 3])
    cy.realType(' /numbered')
    cy.get('[data-testid="slash-menu-option"]').should('be.visible')
    cy.realPress('Enter')
    cy.get('[data-testid="slash-menu"]').should('not.exist')
    cy.wait(700)
    cy.realType('Q')
    expectDoc('"a" ol(li("one") li("twoQ|")) "z"')
  })

  it('makes a selected numbered sub-line a bullet and keeps the parent a bullet', () => {
    seed([ul(li('one', ol(li('two'))), li('three'))], ['one', 0], ['two', 3])
    cy.realPress([MOD, 'Shift', '8'])
    expectDoc('ul(li("<one" ul(li("two>"))) li("three"))')
  })

  it('changes one nested item for a typed marker, and Undo gives the typed text back', () => {
    seed(MIXED, ['six', 0])
    cy.realType('1. ')
    expectCaret('six', 0)
    cy.get(`${EDITOR} ul[data-type="taskList"] ol > li`).should('have.text', 'six')
    cy.realPress([MOD, 'z'])
    expectCaret('1. six', 3)
  })

  it('pastes a list in a nested item and leaves the caret after the pasted text', () => {
    seed(MIXED, ['three', 5])
    snapshot().then((before) => {
      cy.pasteWithMimeTypes({
        'text/html': '<ul><li>P1<ul><li>P2</li></ul></li></ul>',
        'text/plain': 'P1\nP2'
      })
      cy.window().should((win) => expect(caret(win)).to.deep.equal(['P2', 2]))
      expectUndoRedo(before)
      cy.realType('Q')
      expectCaret('P2Q', 3)
    })
  })
})
