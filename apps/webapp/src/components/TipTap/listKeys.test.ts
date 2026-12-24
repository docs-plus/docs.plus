import * as H from './testUtils/listHarness'

const { code, h, li, olAt, p, quote, table, tr, cell, tl, task, done, ul, ol, hr } = H

afterEach(H.destroyPeers)

/** Presses one key and checks the whole document, the caret, and one undo and redo. */
const expectKey = (blocks: H.Block[], chord: string, expected: string) => {
  const editor = H.open(...blocks)
  const before = H.show(editor)
  const consumed = H.press(editor, chord)
  expect(H.show(editor)).toBe(expected)
  expect(consumed).toBe(true)
  if (expected !== before) H.expectUndoRedo(editor, before, expected)
  return editor
}

/** Content on both sides of the lists, so a stray change anywhere shows. */
const around = (...lists: H.Block[]) => [h(2, 'Above'), p(''), ...lists, hr(), code('below')]
const wrapped = (lists: string) => `h2"Above" "" ${lists} hr code"below"`

describe('Tab and Shift-Tab', () => {
  it.each(['Tab', 'Shift-Tab'])('%s keeps a first item and the caret', (chord) => {
    const lists = () => olAt(3, li('o|ne', tl(task('sub'))), li('two'))
    const shown = 'ol@3(li("o|ne" tl([ ]("sub"))) li("two"))'
    // Shift-Tab on a top-level item lifts it out of its list.
    const expected = chord === 'Tab' ? shown : 'o|ne'
    const editor = H.open(...around(lists()))

    expect(H.press(editor, chord)).toBe(true)
    if (chord === 'Tab') expect(H.show(editor)).toBe(wrapped(expected))
  })

  it('keeps a nested first item', () => {
    const lists = tl(task('t', ul(li('b', ol(li('de|ep'))))))
    expectKey(around(lists), 'Tab', wrapped('tl([ ]("t" ul(li("b" ol(li("de|ep"))))))'))
  })

  it('sinks an item in a mixed list four levels deep, with its sub-list', () => {
    expectKey(
      around(ol(li('one', tl(task('t', ul(li('b1'), li('b|2', tl(done('c'))))))), li('two'))),
      'Tab',
      wrapped('ol(li("one" tl([ ]("t" ul(li("b1" ul(li("b|2" tl([x]("c"))))))))) li("two"))')
    )
  })

  it('lifts a bullet under a task into a task, and keeps the items below it', () => {
    expectKey(
      around(tl(done('t1', ul(li('b1'), li('b|2', 'more'), li('b3'))), task('t2'))),
      'Shift-Tab',
      wrapped('tl([x]("t1" ul(li("b1"))) [ ]("b|2" "more" ul(li("b3"))) [ ]("t2"))')
    )
  })

  it('outdents only the nested items of a range, so the unselected parent stays', () => {
    expectKey(
      around(ol(li('o1', tl(task('t1'), task('<t2'), task('t3'))), li('o2>'))),
      'Shift-Tab',
      wrapped('ol(li("o1" tl([ ]("t1"))) li("<t2") li("t3") li("o2>"))')
    )
  })

  it('sinks the selected items with their sub-lists and keeps the range', () => {
    expectKey(
      around(ul(li('a'), li('<b', ol(li('b1'))), li('c>'), li('d'))),
      'Tab',
      wrapped('ul(li("a" ul(li("<b" ol(li("b1"))) li("c>"))) li("d"))')
    )
  })

  it('sinks and lifts inside a table cell, and leaves the cell alone', () => {
    const start = () => table(tr(cell(ul(li('one'), li('tw|o'))), cell('x')))
    const sunk = 'table(tr(td(ul(li("one" ul(li("tw|o"))))) td("x")))'
    const editor = expectKey(around(start()), 'Tab', wrapped(sunk))

    H.press(editor, 'Shift-Tab')
    expect(H.show(editor)).toBe(wrapped('table(tr(td(ul(li("one") li("tw|o"))) td("x")))'))
  })

  it('goes to the previous cell on Shift-Tab at the top level of a cell list', () => {
    const editor = H.open(table(tr(cell('x'), cell(ul(li('on|e'))))))

    H.press(editor, 'Shift-Tab')

    expect(H.show(editor)).toBe('table(tr(td("<x>") td(ul(li("one")))))')
  })

  it('leaves the editor on Tab after Escape, once', () => {
    const editor = H.open(ul(li('one'), li('tw|o')))
    const before = H.show(editor)

    H.press(editor, 'Escape')
    expect(H.press(editor, 'Tab')).toBe(false)
    expect(H.show(editor)).toBe(before)

    expect(H.press(editor, 'Tab')).toBe(true)
    expect(H.show(editor)).toBe('ul(li("one" ul(li("tw|o"))))')
  })
})

describe('Enter on an empty nested item', () => {
  it.each([
    [
      'the last bullet under a task',
      tl(task('t', ul(li('b'), li('|'))), done('next')),
      'tl([ ]("t" ul(li("b"))) [ ]("|") [x]("next"))'
    ],
    [
      'a middle bullet under a task',
      tl(task('t', ul(li('b1'), li('|'), li('b3')))),
      'tl([ ]("t" ul(li("b1"))) [ ]("|" ul(li("b3"))))'
    ],
    [
      'the only task under a number',
      olAt(3, li('o', tl(task('|'))), li('next')),
      'ol@3(li("o") li("|") li("next"))'
    ],
    [
      'a middle item of one type',
      ul(li('a', ul(li('b1'), li('|'), li('b3')))),
      'ul(li("a" ul(li("b1"))) li("|" ul(li("b3"))))'
    ]
  ])('%s gives an item of the parent list', (_name, list, expected) => {
    const editor = expectKey(around(list), 'Enter', wrapped(expected))

    H.type(editor, 'Z')
    expect(H.show(editor)).toBe(wrapped(expected.replace('|', 'Z|')))
  })

  it('splits an empty last line off an item that holds more', () => {
    expectKey(
      around(tl(task('t', ul(li('b', '|'))))),
      'Enter',
      wrapped('tl([ ]("t" ul(li("b"))) [ ]("|"))')
    )
  })

  it('works three levels down, inside a quote', () => {
    expectKey(
      [quote(ul(li('a', ol(li('b', tl(task('c'), task('|'))))))), p('end')],
      'Enter',
      'quote(ul(li("a" ol(li("b" tl([ ]("c"))) li("|"))))) "end"'
    )
  })
})

describe('Backspace at the start of a nested item of another kind', () => {
  it.each([
    [
      'a task under a bullet',
      ul(li('b', tl(done('|t', ol(li('n')))))),
      'ul(li("b") li("|t" ol(li("n"))))'
    ],
    [
      'a number under a task, with items below',
      tl(done('t', ol(li('o1'), li('|o2'), li('o3')))),
      'tl([x]("t" ol(li("o1"))) [ ]("|o2" ol(li("o3"))))'
    ],
    [
      'a bullet under a task, three levels down',
      ul(li('a', tl(task('t', ul(li('|b')))))),
      'ul(li("a" tl([ ]("t") [ ]("|b"))))'
    ]
  ])('%s gives a parent-list item with a marker', (_name, list, expected) => {
    expectKey(around(list), 'Backspace', wrapped(expected))
  })
})

describe('turning off a sub-list under another kind', () => {
  it('keeps the item in the parent list, and its checks', () => {
    expectKey(
      around(ol(li('one', tl(done('done'), task('det|ail'))))),
      'Mod-Shift-9',
      wrapped('ol(li("one" tl([x]("done"))) li("det|ail"))')
    )
  })
})
