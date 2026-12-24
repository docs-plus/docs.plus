import * as H from './testUtils/listHarness'

const { code, h, li, olAt, p, quote, table, tr, cell, tl, task, done, ul, ol } = H

afterEach(H.destroyPeers)

/** A nested mixed list, the shape that Delete used to node-select. */
const nested = () => ul(li('one', ol(li('two', tl(done('three'))))), li('four'))
const NESTED = 'ul(li("one" ol(li("two" tl([x]("three"))))) li("four"))'

describe('Delete beside a list never selects the list', () => {
  it.each([
    ['a paragraph', p('intro|'), '"intro|"', '"introZ|"'],
    ['an empty paragraph after text', p('x|'), '"x|"', '"xZ|"'],
    ['an H2', h(2, 'Head|'), 'h2"Head|"', 'h2"HeadZ|"'],
    ['a code block', code('a = 1|'), 'code"a = 1|"', 'code"a = 1Z|"']
  ])('after %s', (_name, block, kept, typed) => {
    const editor = H.open(p('top'), block, nested(), p('bottom'))

    H.press(editor, 'Delete')
    expect(H.show(editor)).toBe(`"top" ${kept} ${NESTED} "bottom"`)

    H.type(editor, 'Z')
    expect(H.show(editor)).toBe(`"top" ${typed} ${NESTED} "bottom"`)
  })

  it('does not select a quote that holds a list', () => {
    const editor = H.open(h(3, 'Head|'), quote(nested()), p('bottom'))

    H.press(editor, 'Delete')
    H.type(editor, 'Z')

    expect(H.show(editor)).toBe(`h3"HeadZ|" quote(${NESTED}) "bottom"`)
  })

  it('keeps the text a second user types in the list', () => {
    const a = H.createPeer()
    H.load(a.editor, p('intro|'), nested(), p('bottom'))
    const b = H.createPeer(a.doc)

    H.append(b.editor, 'four', ' peer')
    H.press(a.editor, 'Delete')
    H.type(a.editor, 'Z')
    H.sync(a, b)

    const merged = NESTED.replace('"four"', '"four peer"')
    expect(H.show(a.editor)).toBe(`"introZ|" ${merged} "bottom"`)
    expect(a.errors.concat(b.errors)).toEqual([])
  })
})

describe('a list command over a heading keeps the heading', () => {
  it.each(['Mod-Shift-7', 'Mod-Shift-8', 'Mod-Shift-9'])('%s with the caret in it', (chord) => {
    const editor = H.open(p('before'), h(2, 'Se|ction'), ul(li('after')))
    const before = H.show(editor)

    H.press(editor, chord)

    expect(H.show(editor)).toBe(before)
  })

  it('still turns a list off', () => {
    const editor = H.open(h(2, 'Section'), ul(li('o|ne'), li('two')), h(3, 'Next'))
    const before = H.show(editor)

    H.press(editor, 'Mod-Shift-8')
    const after = H.show(editor)

    expect(after).toBe('h2"Section" "o|ne" ul(li("two")) h3"Next"')
    H.expectUndoRedo(editor, before, after)
  })
})

describe('a list command over lists and paragraphs keeps levels and checks', () => {
  it('wraps the paragraph and leaves the list of that type as it is', () => {
    const editor = H.open(
      p('in<tro'),
      ul(li('one', tl(done('done'))), li('two', ol(li('n')))),
      p('ou>tro'),
      code('x')
    )
    const before = H.show(editor)

    H.press(editor, 'Mod-Shift-8')
    const after = H.show(editor)

    expect(after).toBe(
      'ul(li("in<tro") li("one" tl([x]("done"))) li("two" ol(li("n"))) li("ou>tro")) code"x"'
    )
    H.expectUndoRedo(editor, before, after)
  })

  it('changes a list of another type and keeps a code block between', () => {
    const editor = H.open(
      olAt(3, li('a<a', tl(done('kept')))),
      code('mid'),
      tl(task('b>b', ul(li('deep'))))
    )
    const before = H.show(editor)

    H.press(editor, 'Mod-Shift-8')
    const after = H.show(editor)

    expect(after).toBe('ul(li("a<a" tl([x]("kept")))) code"mid" ul(li("b>b" ul(li("deep"))))')
    H.expectUndoRedo(editor, before, after)
  })

  it('works inside a table cell', () => {
    const editor = H.open(
      table(tr(cell(p('fi<rst'), ul(li('se>cond', tl(done('c'))))), cell('other'))),
      p('after')
    )
    const before = H.show(editor)

    H.press(editor, 'Mod-Shift-7')
    const after = H.show(editor)

    expect(after).toBe(
      'table(tr(td(ol(li("fi<rst") li("se>cond" tl([x]("c"))))) td("other"))) "after"'
    )
    H.expectUndoRedo(editor, before, after)
  })
})
