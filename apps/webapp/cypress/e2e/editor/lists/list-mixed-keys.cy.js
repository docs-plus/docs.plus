import {
  EDITOR,
  p,
  h,
  li,
  task,
  done,
  ul,
  ol,
  tl,
  table,
  row,
  cell,
  expectDoc,
  seed
} from './list-shared'

const MOD = Cypress.platform === 'darwin' ? 'Meta' : 'Control'

describe('Keys in mixed and nested lists', () => {
  beforeEach(() => {
    cy.visitEditor({ persist: true, clearDoc: true, docName: 'list-mixed-keys' })
  })

  it('does nothing on Delete before a nested list, so typing stays at the caret', () => {
    seed([p('intro'), ul(li('one', ol(li('two'))), li('three')), p('after')], ['intro', 5])
    cy.realPress('Delete')
    cy.realType('Z')
    expectDoc('"introZ|" ul(li("one" ol(li("two"))) li("three")) "after"')
  })

  it('keeps a heading under the bullet shortcut', () => {
    seed([p('before'), h(2, 'Section'), ul(li('after'))], ['Section', 3])
    cy.realPress([MOD, 'Shift', '8'])
    cy.realType('Z')
    expectDoc('"before" h2"SecZ|tion" ul(li("after"))')
  })

  it('shows the marker of a bullet and a number under a checklist', () => {
    seed([tl(task('parent', ul(li('dot')), ol(li('number'))))], ['dot', 0])
    cy.get(`${EDITOR} ul[data-type="taskList"] ul > li, ${EDITOR} ul[data-type="taskList"] ol > li`)
      .should('have.length', 2)
      .each(($li) => {
        const style = window.getComputedStyle($li[0])
        expect(style.display).to.equal('list-item')
        expect(style.listStyleType).not.to.equal('none')
      })
  })

  it('keeps Tab in the editor on a first item, and lets Escape then Tab leave', () => {
    seed([ul(li('one'), li('two'))], ['one', 2])
    cy.realPress('Tab')
    cy.get(EDITOR).should('have.focus')
    expectDoc('ul(li("on|e") li("two"))')

    cy.realPress('Escape')
    cy.realPress('Tab')
    cy.get(EDITOR).should('not.have.focus')
    expectDoc('ul(li("on|e") li("two"))')
  })

  it('sinks and lifts a list item inside a table cell', () => {
    seed([table(row(cell(ul(li('one'), li('two'))), cell('other')))], ['two', 1])
    cy.realPress('Tab')
    expectDoc('table(tr(td(ul(li("one" ul(li("t|wo"))))) td("other")))')
    cy.realPress(['Shift', 'Tab'])
    expectDoc('table(tr(td(ul(li("one") li("t|wo"))) td("other")))')
  })

  it('outdents the selected nested items and leaves the unselected parent', () => {
    seed([ol(li('o1', tl(task('t1'), task('t2'), task('t3'))), li('o2'))], ['t2', 1], ['o2', 1])
    cy.realPress(['Shift', 'Tab'])
    expectDoc('ol(li("o1" tl([ ]("t1"))) li("t<2") li("t3") li("o>2"))')
  })

  it('gives a parent-list item on Enter in an empty nested item', () => {
    seed([tl(task('parent', ul(li('bullet'))), done('next'))], ['bullet', 6])
    cy.realPress('Enter')
    cy.realPress('Enter')
    cy.realType('Z')
    expectDoc('tl([ ]("parent" ul(li("bullet"))) [ ]("Z|") [x]("next"))')
  })

  it('lifts into the parent list on Backspace at the start of a mixed item', () => {
    seed([ul(li('bullet', tl(done('task'))))], ['task', 0])
    cy.realPress('Backspace')
    expectDoc('ul(li("bullet") li("|task"))')
  })

  it('changes only the caret item when its list holds another checked item', () => {
    seed(
      [tl(task('parent', ol(li('num', tl(done('deep'))))), done('two', ul(li('dot'))))],
      ['parent', 2]
    )
    cy.realPress([MOD, 'Shift', '8'])
    expectDoc('ul(li("pa|rent" ol(li("num" tl([x]("deep")))))) tl([x]("two" ul(li("dot"))))')
  })

  it('adds a checklist over two sub-lists without removing a level or a check', () => {
    seed([ul(li('a', tl(done('b')), ol(li('c'))), li('e'))], ['b', 0], ['c', 1])
    cy.realPress([MOD, 'Shift', '9'])
    expectDoc('ul(li("a" tl([x]("<b") [ ]("c>"))) li("e"))')
  })

  it('changes the selected sub-list and keeps the check of its unselected parent', () => {
    seed([tl(done('top', ol(li('x')))), p('z')], ['x', 0], ['z', 1])
    cy.realPress([MOD, 'Shift', '8'])
    expectDoc('tl([x]("top" ul(li("<x")))) ul(li("z>"))')
  })

  it('changes one item from a typed marker, and undo gives the marker back', () => {
    seed([ol(li('one'), li('two'), li('three'))], ['two', 0])
    cy.realType('[x] ')
    expectDoc('ol(li("one")) tl([x]("|two")) ol@3(li("three"))')
    cy.realPress([MOD, 'z'])
    expectDoc('ol(li("one") li("[x] |two") li("three"))')
  })

  it('gives the typed marker back on Backspace', () => {
    seed([tl(task('one'), task('two'))], ['two', 0])
    cy.realType('- ')
    expectDoc('tl([ ]("one")) ul(li("|two"))')
    cy.realPress('Backspace')
    expectDoc('tl([ ]("one") [ ]("- |two"))')
  })
})
