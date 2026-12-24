import { Extension } from '@tiptap/core'

import { headingFoldPluginKey, toggleFold } from './extensions/heading-fold/fold-state'
import { createHeadingFoldPlugin } from './extensions/heading-fold/heading-fold-plugin'
import { PadUniqueID } from './extensions/pad-unique-id'
import * as H from './testUtils/listHarness'

const { code, done, h, hr, li, ol, p, quote, table, task, cell, tl, tr, ul } = H

afterEach(H.destroyPeers)

const title = (editor: ReturnType<typeof H.open>) => editor.state.doc.child(0).textContent

describe('Backspace at the start of a heading', () => {
  // The line above would set the block type, so a join removes the section and its chat.
  it.each([
    ['a paragraph', [p('prev')], '"prev|"'],
    ['a bullet item', [ul(li('a'), li('prev'))], 'ul(li("a") li("prev|"))'],
    ['a nested item', [ol(li('a', ul(li('prev'))))], 'ol(li("a" ul(li("prev|"))))'],
    ['a checked task', [tl(done('prev'))], 'tl([x]("prev|"))'],
    ['another heading', [h(3, 'prev')], 'h3"prev|"'],
    ['a code block', [code('prev')], 'code"prev|"'],
    ['a quote', [quote(p('prev'))], 'quote("prev|")']
  ])('keeps the heading below %s and moves the caret up', (_name, above, shown) => {
    const editor = H.open(...above, h(2, '|Sec'), p('body'))

    expect(H.press(editor, 'Backspace')).toBe(true)

    expect(H.show(editor)).toBe(`${shown} h2"Sec" "body"`)
  })

  // jsdom deletes no characters; an unclaimed key is what the browser then deletes with.
  it('leaves the next press to the browser', () => {
    const editor = H.open(ul(li('prev')), h(2, '|Sec'))
    H.press(editor, 'Backspace')

    expect(H.press(editor, 'Backspace')).toBe(false)
  })

  it.each(['Mod-Backspace', 'Shift-Backspace'])('treats %s the same way', (key) => {
    const editor = H.open(p('prev'), h(2, '|Sec'))

    H.press(editor, key)

    expect(H.show(editor)).toBe('"prev|" h2"Sec"')
  })

  it('moves to the Title and keeps its text', () => {
    const editor = H.open(h(2, '|Sec'), p('body'))

    H.press(editor, 'Backspace')

    expect(title(editor)).toBe('Title')
    expect(H.show(editor)).toBe('h2"Sec" "body"')
    expect(editor.state.selection.$from.index(0)).toBe(0)
  })

  it.each([
    ['an empty line', [p('prev'), p('')], '"prev"'],
    ['an empty item', [ul(li('a'), li(''))], 'ul(li("a"))'],
    ['an only empty item', [ul(li(''))], ''],
    ['an empty task', [tl(task('a'), task(''))], 'tl([ ]("a"))'],
    ['an empty line in a quote', [quote(p('q'), p(''))], 'quote("q")'],
    ['an empty code block', [code('')], '']
  ])('removes %s above and keeps the heading', (_name, above, shown) => {
    const editor = H.open(...above, h(2, '|Sec'), p('body'))

    H.press(editor, 'Backspace')

    expect(H.show(editor)).toBe([shown, 'h2"|Sec"', '"body"'].filter(Boolean).join(' '))
  })

  it('still removes a divider above', () => {
    const editor = H.open(p('x'), hr(), h(2, '|Sec'))

    H.press(editor, 'Backspace')

    expect(H.show(editor)).toBe('"x" h2"|Sec"')
  })

  it('keeps the heading below a table', () => {
    const editor = H.open(table(tr(cell('c'))), h(2, '|Sec'))

    H.press(editor, 'Backspace')

    expect(H.show(editor)).toContain('table(tr(td("c')
    expect(H.show(editor)).toContain('h2"')
  })

  it('still deletes an empty heading', () => {
    const editor = H.open(ul(li('prev')), h(2, '|'), p('body'))

    H.press(editor, 'Backspace')

    expect(H.show(editor)).not.toContain('h2')
  })

  it('still undoes the heading input rule', () => {
    const editor = H.open(p('prev'), p('|hello'))
    H.type(editor, '## ')
    expect(H.show(editor)).toBe('"prev" h2"|hello"')

    H.press(editor, 'Backspace')

    expect(H.show(editor)).toBe('"prev" "## |hello"')
  })

  it('still deletes a selection that crosses the heading', () => {
    const editor = H.open(p('pr<ev'), h(2, 'Se>c'))

    H.press(editor, 'Backspace')

    expect(H.show(editor)).toBe('"pr|c"')
  })
})

describe('a heading inside a quote or a list item', () => {
  it('still lifts out of a quote that it starts', () => {
    const editor = H.open(p('prev'), quote(h(2, '|Sec')))

    H.press(editor, 'Backspace')

    expect(H.show(editor)).toBe('"prev" h2"|Sec"')
  })

  it('keeps the heading below a line in the same list item', () => {
    const editor = H.open(ul(li('a', h(2, '|Sec'))))

    H.press(editor, 'Backspace')

    expect(H.show(editor)).toBe('ul(li("a|" h2"Sec"))')
  })
})

describe('Delete at the end of the line above a heading', () => {
  it.each([
    ['a paragraph', [p('prev|')], '"prev|"'],
    ['a list item', [ul(li('prev|'))], 'ul(li("prev|"))'],
    ['a heading', [h(3, 'prev|')], 'h3"prev|"'],
    ['a code block', [code('prev|')], 'code"prev|"']
  ])('does nothing after %s', (_name, above, shown) => {
    const editor = H.open(...above, h(2, 'Sec'))

    expect(H.press(editor, 'Delete')).toBe(true)

    expect(H.show(editor)).toBe(`${shown} h2"Sec"`)
  })

  it('does nothing at the end of the Title', () => {
    const editor = H.open(h(2, 'Sec'))
    editor.commands.setTextSelection(1 + 'Title'.length)

    H.press(editor, 'Delete')

    expect(title(editor)).toBe('Title')
    expect(H.show(editor)).toBe('h2"Sec"')
  })

  it.each([
    ['an empty line', [p('x'), p('|')], '"x"'],
    ['an empty item', [ul(li('a'), li('|'))], 'ul(li("a"))']
  ])('removes %s and keeps the heading', (_name, above, shown) => {
    const editor = H.open(...above, h(2, 'Sec'))

    H.press(editor, 'Delete')

    expect(H.show(editor)).toBe(`${shown} h2"|Sec"`)
  })

  it('still joins a paragraph into a heading above it', () => {
    const editor = H.open(h(2, 'Sec|'), p('body'))

    H.press(editor, 'Delete')

    expect(H.show(editor)).toBe('h2"Sec|body"')
  })
})

describe('a folded section', () => {
  const openFolded = (...blocks: Parameters<typeof H.open>) => {
    let count = 0
    const ids = PadUniqueID.configure({
      attributeName: 'toc-id',
      types: ['heading'],
      generateID: () => `id-${count++}`,
      padId: 'join-guard',
      updateDocument: true
    })
    const fold = Extension.create({
      name: 'foldForTest',
      addProseMirrorPlugins: () => [
        createHeadingFoldPlugin({ documentId: 'join-guard', initialFoldedIds: new Set() })
      ]
    })
    const { editor } = H.createPeer(undefined, [ids, fold])
    H.load(editor, ...blocks)
    const foldedId = editor.state.doc.child(1).attrs['toc-id']
    editor.view.dispatch(toggleFold(editor.state.tr, foldedId, { instant: true }))
    expect(headingFoldPluginKey.getState(editor.state)!.foldedIds.has(foldedId)).toBe(true)
    return editor
  }

  it.each(['Backspace', 'Mod-Backspace'])('keeps the caret out of it on %s', (key) => {
    const editor = openFolded(h(2, 'Folded'), p('hidden'), h(2, '|Sec'))

    H.press(editor, key)

    expect(H.show(editor)).toBe('h2"Folded" "hidden" h2"|Sec"')
  })

  it('keeps an empty folded heading on Delete', () => {
    const editor = openFolded(h(2, '|'), h(3, 'Hidden'))

    H.press(editor, 'Delete')

    expect(H.show(editor)).toBe('h2"|" h3"Hidden"')
  })
})
