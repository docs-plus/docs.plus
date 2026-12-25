/* eslint-disable no-undef */

const PM = '.docy_editor .tiptap.ProseMirror'

const DOC = [
  '<h1>Spacing title</h1>',
  '<h2>Section</h2>',
  '<p>After heading</p>',
  '<p>Second plain</p>',
  '<p data-paragraph-style="subtitle">Subtitle line</p>',
  '<p>After subtitle</p>',
  '<ul><li><p>List item</p></li></ul>',
  '<pre><code>code line</code></pre>',
  '<blockquote><p>Quoted</p></blockquote>',
  '<table><tbody><tr><td><p>Cell one</p></td><td><p>Cell two</p></td></tr></tbody></table>'
].join('')

// The rule is in em, so measure against each element's own font size. A type change then
// keeps the spec true, while equal or swapped gaps still fail.
const PLAIN_GAP_EM = 0.25
const BLOCK_GAP_EM = 0.75

const expectMarginTop = (selector, em) =>
  cy.get(selector).should(($el) => {
    const { marginTop, fontSize } = getComputedStyle($el[0])
    expect(parseFloat(marginTop)).to.be.closeTo(em * parseFloat(fontSize), 0.05)
  })

describe('Paragraph spacing', () => {
  beforeEach(() => {
    cy.visitEditor({ persist: false, clearDoc: true, docName: 'paragraph-spacing' })
    cy.window().then((win) => win._editor.commands.setContent(DOC))
    cy.get(`${PM} > .tableWrapper`).should('exist')
  })

  it('puts a small gap between two plain paragraphs', () => {
    expectMarginTop(`${PM} > p:contains("Second plain")`, PLAIN_GAP_EM)
  })

  it('keeps the block gap after a heading', () => {
    expectMarginTop(`${PM} > p:contains("After heading")`, BLOCK_GAP_EM)
  })

  it('keeps the block gap after a subtitle', () => {
    expectMarginTop(`${PM} > p:contains("After subtitle")`, BLOCK_GAP_EM)
  })

  it('keeps the block gap before a list', () => {
    expectMarginTop(`${PM} > ul`, BLOCK_GAP_EM)
  })

  it('keeps the block gap on a code block, a blockquote and a table', () => {
    expectMarginTop(`${PM} > pre`, BLOCK_GAP_EM)
    expectMarginTop(`${PM} > blockquote`, BLOCK_GAP_EM)
    expectMarginTop(`${PM} > .tableWrapper`, BLOCK_GAP_EM)
    expectMarginTop(`${PM} td p:contains("Cell one")`, 0)
  })
})
