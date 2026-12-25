import { AllSelection, NodeSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'

import * as H from './testUtils/listHarness'

const { h, hr, li, olAt, p, quote, table, tr, cell, tl, task, done, ul, ol } = H

afterEach(H.destroyPeers)

/** One press: the exact document and selection, then one undo and redo. */
const expectKey = (blocks: H.Block[], chord: string, expected: string) => {
  const editor = H.open(...blocks)
  const before = H.show(editor)
  H.press(editor, chord)
  expect(H.show(editor)).toBe(expected)
  H.expectUndoRedo(editor, before, expected)
  return editor
}

const expectNothing = (blocks: H.Block[], chord: string) => {
  const editor = H.open(...blocks)
  const before = H.show(editor)
  H.press(editor, chord)
  expect(H.show(editor)).toBe(before)
}

describe('a list button changes only the selected lines', () => {
  // A change inside an item moves the items after it, so each position must be read again.
  it.each([
    [
      'a sub-list',
      [tl(done('C', tl(done('A'), task('<B'))), task('D>'))],
      'tl([x]("C" tl([x]("A")) ul(li("<B")))) ul(li("D>"))'
    ],
    [
      'a quote',
      [tl(done('a', quote(p('<x'))), task('b>'))],
      'tl([x]("a" quote(ul(li("<x"))))) ul(li("b>"))'
    ]
  ])('changes the lines in %s and after it in one press', (_name, blocks, out) => {
    expectKey(blocks, 'Mod-Shift-8', out)
  })

  it.each([
    ['Mod-Shift-8', '"a" hr'],
    ['Mod-Shift-7', 'ol(li("a" hr))']
  ])('%s acts on the item that holds a selected block', (chord, expected) => {
    const editor = H.open(ul(li('a', hr())))
    let rule = 0
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'horizontalRule') rule = pos
    })
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, rule)))

    H.press(editor, chord)

    expect(H.show(editor).split(' {')[0]).toBe(expected)
    expect((editor.state.selection as NodeSelection).node?.type.name).toBe('horizontalRule')
  })

  it.each([
    [
      'bullet',
      'Mod-Shift-8',
      ul(li('<a', ol(li('b>'))), li('c')),
      'ul(li("<a" ul(li("b>"))) li("c"))'
    ],
    ['checklist', 'Mod-Shift-9', tl(done('<a', ol(li('b>')))), 'tl([x]("<a" tl([ ]("b>"))))'],
    ['numbered', 'Mod-Shift-7', ol(li('<a', ul(li('b>')))), 'ol(li("<a" ol(li("b>"))))']
  ])(
    'the %s button changes a selected sub-list and keeps its parent',
    (_name, chord, list, out) => {
      expectKey([list], chord, out)
    }
  )

  it('keeps both levels and the check for a range over two sub-lists', () => {
    expectKey(
      [ul(li('a', tl(done('<b')), ol(li('c>'))), li('e'))],
      'Mod-Shift-9',
      'ul(li("a" tl([x]("<b") [ ]("c>"))) li("e"))'
    )
  })

  it('does nothing for a range that runs from a sub-list into a later line of its parent', () => {
    expectNothing([ul(li('a', tl(done('<b')), 'd>'), li('e'))], 'Mod-Shift-9')
  })

  it('changes the selected sub-list, not the unselected parent list', () => {
    expectKey(
      [tl(done('top', ol(li('<x')))), p('z>')],
      'Mod-Shift-8',
      'tl([x]("top" ul(li("<x")))) ul(li("z>"))'
    )
  })

  it('keeps every list in a quote and in table cells', () => {
    expectKey(
      [quote(ol(li('<q'))), table(tr(cell(tl(done('k'))), cell(ul(li('m'))))), p('z>')],
      'Mod-Shift-9',
      'quote(tl([ ]("<q"))) table(tr(td(tl([x]("k"))) td(tl([ ]("m"))))) tl([ ]("z>"))'
    )
  })

  it('changes the lists of a cell selection one by one', () => {
    const editor = H.open(
      table(tr(cell(ol(li('a', tl(done('k'))))), cell(tl(done('m'))))),
      p('end')
    )
    const cells: number[] = []
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'tableCell') cells.push(pos)
    })
    editor.view.dispatch(
      editor.state.tr.setSelection(CellSelection.create(editor.state.doc, cells[0], cells[1]))
    )

    H.press(editor, 'Mod-Shift-8')

    expect(H.show(editor)).toContain(
      'table(tr(td(ul(li("a" tl([x]("k"))))) td(ul(li("m"))))) "end"'
    )
    expect(editor.state.selection).toBeInstanceOf(CellSelection)
  })

  it('leaves the other items of a checklist, so their checks stay', () => {
    expectKey(
      [tl(done('one'), task('t|wo', ul(li('dot'))), done('three'))],
      'Mod-Shift-8',
      'tl([x]("one")) ul(li("t|wo" ul(li("dot")))) tl([x]("three"))'
    )
  })

  it('changes the whole list when no unselected check can be lost (#679)', () => {
    expectKey([tl(task('o|ne'), task('two'))], 'Mod-Shift-8', 'ul(li("o|ne") li("two"))')
  })

  it('leaves a heading in the range and changes the other lines', () => {
    expectKey(
      [p('bef<ore'), h(2, 'Section'), ol(li('af>ter'))],
      'Mod-Shift-8',
      'ul(li("bef<ore")) h2"Section" ul(li("af>ter"))'
    )
  })

  it('turns both lists off when a rule splits them', () => {
    expectKey([ul(li('<a')), hr(), ul(li('b>'))], 'Mod-Shift-8', '"<a" hr "b>"')
  })

  it('converts then turns off under Select all, and keeps the Title', () => {
    const editor = H.open(tl(done('|a')), p('b'))

    editor.commands.selectAll()
    H.press(editor, 'Mod-Shift-9')
    expect(H.show(editor)).toBe('tl([x]("a") [ ]("b")) {AllSelection 0}')
    expect(editor.state.selection).toBeInstanceOf(AllSelection)

    H.press(editor, 'Mod-Shift-9')
    expect(H.show(editor)).toBe('"a" "b" {AllSelection 0}')
    expect(editor.state.doc.child(0).type.name).toBe('heading')
  })

  it('turns off the selected level and keeps the sub-list with its check', () => {
    expectKey([ul(li('<a', tl(done('b>'))))], 'Mod-Shift-8', '"<a" tl([x]("b>"))')
  })

  it('wraps a line in a quote inside an item, and keeps the check of the item', () => {
    expectKey(
      [tl(done('z', quote(p('in|-q'))))],
      'Mod-Shift-9',
      'tl([x]("z" quote(tl([ ]("in|-q")))))'
    )
  })
})

describe('Shift-Tab over a range', () => {
  it('lifts the selected nested item and keeps the unselected parent', () => {
    expectKey(
      [ul(li('a', ul(li('<b')), 'd>'), li('e'))],
      'Shift-Tab',
      // ProseMirror gives the later line of the parent its own item.
      'ul(li("a") li("<b") li("d>") li("e"))'
    )
  })
})

describe('typed markers', () => {
  it('stays as text after inline code', () => {
    const codeItem = li({
      type: 'paragraph',
      content: [{ type: 'text', text: '1.|', marks: [{ type: 'code' }] }]
    })
    const editor = H.open(ul(li('a'), codeItem))

    H.type(editor, ' ')

    expect(H.show(editor)).toBe('ul(li("a") li("1. |"))')
  })

  it.each([
    [1, 'ol(li("a")) ul(li("|b")) ol@3(li("c"))'],
    [5, 'ol@5(li("a")) ul(li("|b")) ol@7(li("c"))']
  ])('keeps the numbers of a list that starts at %i', (start, expected) => {
    const editor = H.open(olAt(start, li('a'), li('|b'), li('c')))

    H.type(editor, '- ')

    expect(H.show(editor)).toBe(expected)
  })

  it('converts when an IME composition ends', () => {
    jest.useFakeTimers()
    const editor = H.open(ul(li('1.|')))
    const view = editor.view as unknown as { input: { composing: boolean } }

    view.input.composing = true
    H.type(editor, ' ')
    view.input.composing = false
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    jest.runAllTimers()
    jest.useRealTimers()

    expect(H.show(editor)).toBe('ol(li("|"))')
  })
})
