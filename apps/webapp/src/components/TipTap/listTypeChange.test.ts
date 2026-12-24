import * as H from './testUtils/listHarness'

const { h, li, olAt, p, quote, table, tr, cell, tl, task, done, ul, ol, hr } = H

afterEach(H.destroyPeers)

const around = (...lists: H.Block[]) => [h(2, 'Above'), p(''), ...lists, hr(), p('below')]
const wrapped = (lists: string) => `h2"Above" "" ${lists} hr "below"`

describe('a type change keeps nested lists of another kind (R3)', () => {
  /** A checklist with a number list, a bullet list and a deeper checklist under it. */
  const start = () =>
    tl(task('pa|rent', ol(li('num', tl(done('deep'))))), done('two', ul(li('dot'))))
  it('changes only the item at the caret when its list holds another checked item', () => {
    const editor = H.open(...around(start()))
    const before = H.show(editor)

    H.press(editor, 'Mod-Shift-8')
    const after = H.show(editor)

    expect(after).toBe(
      wrapped('ul(li("pa|rent" ol(li("num" tl([x]("deep")))))) tl([x]("two" ul(li("dot"))))')
    )
    H.expectUndoRedo(editor, before, after)
  })

  it('keeps a range over the changed items', () => {
    const editor = H.open(...around(tl(task('o<ne', ul(li('dot'))), done('tw>o'))))

    H.press(editor, 'Mod-Shift-7')

    expect(H.show(editor)).toBe(wrapped('ol(li("o<ne" ul(li("dot"))) li("tw>o"))'))
  })

  it('keeps a range that starts in a sub-list and ends in the parent list', () => {
    const editor = H.open(olAt(3, li('o1', tl(task('t<1'), done('t2'))), li('o>2')), p('end'))
    const before = H.show(editor)

    H.press(editor, 'Mod-Shift-7')
    const after = H.show(editor)

    expect(after).toBe('ol@3(li("o1" ol(li("t<1") li("t2"))) li("o>2")) "end"')
    H.expectUndoRedo(editor, before, after)
  })
})

describe('a typed marker changes the kind of its item, in place', () => {
  it.each([
    ['[ ] ', 'tl([ ]("|two" ul(li("sub"))))'],
    ['[x] ', 'tl([x]("|two" ul(li("sub"))))']
  ])('%j at the start of a number item', (marker, changed) => {
    const editor = H.open(...around(ol(li('one'), li('|two', ul(li('sub'))), li('three'))))
    const before = H.show(editor)

    H.type(editor, marker)
    const after = H.show(editor)
    expect(after).toBe(wrapped(`ol(li("one")) ${changed} ol@3(li("three"))`))

    // The first undo gives the typed characters back, the second removes them.
    editor.commands.undo()
    expect(H.show(editor)).toBe(before.replace('|two', `${marker}|two`))
    editor.commands.undo()
    expect(H.show(editor)).toBe(before)
    editor.commands.redo()
    editor.commands.redo()
    expect(H.show(editor)).toBe(after)
  })

  it.each([
    ['- ', 'ul(li("|"))'],
    ['* ', 'ul(li("|"))'],
    ['7. ', 'ol@7(li("|"))']
  ])('%j on a new item under a task', (marker, changed) => {
    const editor = H.open(...around(quote(tl(done('t', tl(task('a'), task('|')))))))

    H.type(editor, marker)
    H.type(editor, 'Z')

    expect(H.show(editor)).toBe(
      wrapped(`quote(tl([x]("t" tl([ ]("a")) ${changed.replace('|', 'Z|')})))`)
    )
  })

  it('1. on the first bullet of a table cell', () => {
    const editor = H.open(table(tr(cell(ul(li('|'), li('k'))), cell('y'))))

    H.type(editor, '1. ')

    expect(H.show(editor)).toBe('table(tr(td(ol(li("|")) ul(li("k"))) td("y")))')
  })

  it('joins the number list above and keeps its start', () => {
    const editor = H.open(olAt(4, li('four')), tl(task('|')), p('end'))

    H.type(editor, '5. ')

    expect(H.show(editor)).toBe('ol@4(li("four") li("|")) "end"')
  })

  it('gives the marker back on Backspace', () => {
    const editor = H.open(...around(ol(li('one'), li('|two'), li('three'))))

    H.type(editor, '- ')
    H.press(editor, 'Backspace')

    expect(H.show(editor)).toBe(wrapped('ol(li("one") li("- |two") li("three"))'))
  })

  it.each([
    ['in the middle of a line', ul(li('x|')), '- ', 'ul(li("x- |"))'],
    ['on an item of that kind', ul(li('|x')), '- ', 'ul(li("- |x"))'],
    ['in a heading', h(2, '|'), '- ', 'h2"- |"']
  ])('stays as text %s', (_name, block, marker, expected) => {
    const editor = H.open(block)

    H.type(editor, marker)

    expect(H.show(editor)).toBe(expected)
  })

  it('keeps the text a second user types in another item', () => {
    const a = H.createPeer()
    H.load(a.editor, olAt(3, li('one'), li('two', tl(task('sub'))), li('|')), p('end'))
    const b = H.createPeer(a.doc)

    H.append(b.editor, 'sub', ' peer')
    H.type(a.editor, '[ ] ')
    H.sync(a, b)

    expect(H.show(a.editor)).toBe(
      'ol@3(li("one") li("two" tl([ ]("sub peer")))) tl([ ]("|")) "end"'
    )
    expect(a.errors.concat(b.errors)).toEqual([])
  })
})
