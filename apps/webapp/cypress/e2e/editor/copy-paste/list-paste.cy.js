import {
  GDOCS,
  GDOCS_PLAIN,
  GITHUB,
  GITHUB_LOOSE,
  MIXED,
  NOTION,
  WORD,
  WORD_LETTERS,
  WORD_ONLINE,
  word,
  wordItem
} from '../../../../src/components/TipTap/testUtils/clipboardShapes'
import {
  cell,
  done,
  EDITOR,
  expectDoc,
  li,
  p,
  row,
  seed,
  table,
  task,
  tl,
  ul
} from '../lists/list-shared'

const MOD = Cypress.platform === 'darwin' ? 'Meta' : 'Control'

const AROUND = [p('A'), p(), p('B')]
const PASTED = '[x]("x" tl([ ]("y"))) [ ]("z|")'

/** Seeds, pastes, checks document and caret, then one Undo gives the seed back. */
const expectPaste = (blocks, at, html, expected) => {
  seed(blocks, at)
  let before
  cy.window().then((win) => {
    before = win._editor.getJSON()
  })
  cy.pasteWithMimeTypes({ 'text/html': html, 'text/plain': 'plain' })
  expectDoc(expected)
  cy.get(`${EDITOR} img[aria-roledescription="checkbox"]`).should('not.exist')
  cy.realPress([MOD, 'z'])
  cy.window().should((win) => expect(win._editor.getJSON()).to.deep.equal(before))
}

describe('Pasted lists from other apps', () => {
  beforeEach(() => {
    cy.visitEditor({ persist: true, clearDoc: true, docName: 'list-paste' })
  })

  const around = (pasted) => `"A" ${pasted} "B"`

  it('keeps GitHub boxes, state and nesting', () => {
    expectPaste(
      AROUND,
      ['', 0],
      GITHUB,
      around('tl([x]("done" tl([ ]("child open"))) [ ]("open|"))')
    )
  })

  it('keeps GitHub boxes of a loose list', () => {
    expectPaste(AROUND, ['', 0], GITHUB_LOOSE, around('tl([x]("done") [ ]("open|"))'))
  })

  it('keeps Notion boxes under bullets and numbers', () => {
    expectPaste(
      AROUND,
      ['', 0],
      NOTION,
      around('ul(li("one" ol(li("two" tl([x]("three done") [ ]("three open"))))) li("four|"))')
    )
  })

  it('keeps Google Docs boxes without a picture', () => {
    expectPaste(
      AROUND,
      ['', 0],
      GDOCS,
      around('tl([x]("done" tl([ ]("child" ul(li("bullet"))))) [ ]("open|"))')
    )
  })

  it('makes real lists from desktop Word, with levels and the start number', () => {
    expectPaste(
      AROUND,
      ['', 0],
      WORD,
      around(
        'ul(li("one" ul(li("two bold" ul(li("three"))))) li("four")) ' +
          'ol@3(li("num three" ol(li("sub a") li("sub b"))) li("num four|"))'
      )
    )
  })

  it('keeps the paragraphs around a Word list', () => {
    expectPaste(
      AROUND,
      ['', 0],
      WORD_LETTERS,
      around('"intro" ol@3(li("see" ol(li("roman") li("roman two")))) "outro|"')
    )
  })

  it('nests the flat levels of Word for the web', () => {
    expectPaste(
      AROUND,
      ['', 0],
      WORD_ONLINE,
      around('ol(li("one" ul(li("sub bullet" ol(li("deep"))))) li("two|"))')
    )
  })

  it('splits a line when a list lands in its middle', () => {
    expectPaste(
      [p('hello')],
      ['hello', 2],
      GDOCS_PLAIN,
      '"he" ul(li("x" ul(li("y"))) li("z|")) "llo"'
    )
  })

  it('splits a bullet when a checklist lands in its middle', () => {
    expectPaste(
      [ul(li('one'), li('two'))],
      ['one', 2],
      MIXED,
      `ul(li("on")) tl(${PASTED}) ul(li("e") li("two"))`
    )
  })

  it('joins a checklist at the start of a task', () => {
    expectPaste(
      [tl(done('one'), task('two'))],
      ['one', 0],
      MIXED,
      `tl(${PASTED} [x]("one") [ ]("two"))`
    )
  })

  it('leaves a valid document when the list ends in an empty item', () => {
    expectPaste(AROUND, ['', 0], '<ul><li>a</li><li></li></ul>', around('ul(li("a") li("|"))'))
    cy.window().should((win) => win._editor.state.doc.check())
  })

  it('keeps every box when a checklist replaces the whole document', () => {
    seed([p('A')], ['A', 0])
    cy.realPress([MOD, 'a'])
    cy.pasteWithMimeTypes({ 'text/html': GITHUB_LOOSE, 'text/plain': 'plain' })
    expectDoc('tl([x]("done") [ ]("open|"))')
    cy.window().should((win) => {
      const { doc } = win._editor.state
      expect(doc.firstChild.type.name).to.equal('heading')
      expect(doc.firstChild.textContent).to.equal('')
      doc.check()
    })
  })

  it('pastes into a table cell', () => {
    expectPaste(
      [table(row(cell(''), cell('other'))), p('end')],
      ['', 0],
      MIXED,
      `table(tr(td(tl(${PASTED})) td("other"))) "end"`
    )
  })

  // jsdom is slow on these DOM calls, so the real bound is checked here.
  it('pastes very long lists in bounded time', () => {
    const many = (item) => item.repeat(4000)
    const long = [
      `<ul>${many('<li><input type="checkbox"> a</li>')}</ul>`,
      word(many(wordItem('l0', 1, '1.', 'a')))
    ]
    long.forEach((html) => {
      seed(AROUND, ['', 0])
      cy.window().then((win) => {
        const start = win.performance.now()
        win._editor.view.pasteHTML(html)
        expect(win.performance.now() - start).to.be.lessThan(3000)
        win._editor.state.doc.check()
        expect(win._editor.state.doc.childCount).to.equal(4)
      })
    })
  })
})
