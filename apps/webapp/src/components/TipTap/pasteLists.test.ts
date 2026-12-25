import { Node, type Editor } from '@tiptap/core'
import { AllSelection } from '@tiptap/pm/state'

import { normalizePastedListHtml } from './extensions/paste-lists/pasteListHtml'
import {
  GITHUB,
  GITHUB_LOOSE,
  GITHUB_NUMBERED,
  NOTION,
  NOTION_MARKERS,
  GDOCS,
  GDOCS_PLAIN,
  WORD,
  WORD_LETTERS,
  WORD_ONLINE,
  word,
  wordItem,
  MIXED
} from './testUtils/clipboardShapes'
import {
  type Block,
  code,
  createPeer,
  destroyPeers,
  done,
  li,
  load,
  ol,
  olAt,
  p,
  show,
  table,
  task,
  tl,
  tr,
  cell,
  ul
} from './testUtils/listHarness'

/** Enough of the pad's image node to show that a checkbox picture would land in the document. */
const Image = Node.create({
  name: 'image',
  group: 'inline',
  inline: true,
  addAttributes: () => ({ src: { default: null } }),
  parseHTML: () => [{ tag: 'img[src]' }],
  renderHTML: ({ HTMLAttributes }) => ['img', HTMLAttributes]
})

afterEach(destroyPeers)

const open = (...blocks: Block[]): Editor => {
  const { editor } = createPeer(undefined, [Image])
  load(editor, ...blocks)
  return editor
}

const paste = (editor: Editor, html: string) =>
  editor.view.pasteHTML(html, new Event('paste') as ClipboardEvent)

/** The exact document and caret, then one Undo gives back what was there. */
const expectPaste = (blocks: Block[], html: string, expected: string) => {
  const editor = open(...blocks)
  const before = show(editor)
  paste(editor, html)
  expect(show(editor)).toBe(expected)
  editor.state.doc.check()
  editor.commands.undo()
  expect(show(editor)).toBe(before)
}

const AROUND = [p('A'), p('|'), p('B')]
const around = (pasted: string) => `"A" ${pasted} "B"`

describe('pasted checklists keep their boxes and state', () => {
  test.each([
    ['GitHub, nested', GITHUB, 'tl([x]("done" tl([ ]("child open"))) [ ]("open|"))'],
    ['GitHub, loose', GITHUB_LOOSE, 'tl([x]("done") [ ]("open|"))'],
    [
      'GitHub, numbered with plain items',
      GITHUB_NUMBERED,
      'tl([x]("four") [ ]("five")) ol@6(li("six|"))'
    ],
    [
      'Notion, mixed nesting',
      NOTION,
      'ul(li("one" ol(li("two" tl([x]("three done") [ ]("three open"))))) li("four|"))'
    ],
    ['Notion, text markers', NOTION_MARKERS, 'tl([ ]("open") [x]("done|"))'],
    ['Google Docs', GDOCS, 'tl([x]("done" tl([ ]("child" ul(li("bullet"))))) [ ]("open|"))']
  ])('%s', (_name, html, pasted) => {
    expectPaste(AROUND, html, around(pasted))
  })

  test('Google Docs adds no checkbox picture and no strike-through', () => {
    const editor = open(...AROUND)
    paste(editor, GDOCS)
    const json = JSON.stringify(editor.getJSON())
    expect(json).not.toContain('"image"')
    expect(json).not.toContain('"strike"')
  })

  test('a list item that only mentions brackets stays a bullet', () => {
    expectPaste(
      AROUND,
      '<ul><li>[x] marks</li><li>plain</li></ul>',
      around('ul(li("[x] marks") li("plain|"))')
    )
  })
})

describe('pasted Word lists become real lists', () => {
  test('desktop Word: levels, bullets, numbers, letters and the start number', () => {
    expectPaste(
      AROUND,
      WORD,
      around(
        'ul(li("one" ul(li("two bold" ul(li("three"))))) li("four")) ' +
          'ol@3(li("num three" ol(li("sub a") li("sub b"))) li("num four|"))'
      )
    )
    const editor = open(...AROUND)
    paste(editor, WORD)
    expect(editor.getHTML()).toContain('<strong>bold</strong>')
    expect(editor.getHTML()).toContain('type="a"')
  })

  test('desktop Word: lists between paragraphs', () => {
    expectPaste(
      AROUND,
      WORD_LETTERS,
      around('"intro" ol@3(li("see" ol(li("roman") li("roman two")))) "outro|"')
    )
  })

  test('Word for the web: flat levels nest again', () => {
    expectPaste(
      AROUND,
      WORD_ONLINE,
      around('ol(li("one" ul(li("sub bullet" ol(li("deep"))))) li("two|"))')
    )
  })
})

const PASTED = '[x]("x" tl([ ]("y"))) [ ]("z|")'
const TL = `tl(${PASTED})`

describe('where a list lands', () => {
  test.each<[string, Block[], string]>([
    ['the middle of a line', [p('A'), p('he|llo'), p('B')], `"A" "he" ${TL} "llo" "B"`],
    ['the end of a line', [p('A'), p('hello|'), p('B')], `"A" "hello" ${TL} "B"`],
    ['the start of a line', [p('A'), p('|hello'), p('B')], `"A" ${TL} "hello" "B"`],
    ['a selection', [p('A'), p('h<ell>o'), p('B')], `"A" "h" ${TL} "o" "B"`],
    [
      'the middle of a bullet',
      [p('A'), ul(li('on|e'), li('two')), p('B')],
      `"A" ul(li("on")) ${TL} ul(li("e") li("two")) "B"`
    ],
    [
      'the end of a bullet',
      [p('A'), ul(li('one|'), li('two')), p('B')],
      `"A" ul(li("one")) ${TL} ul(li("two")) "B"`
    ],
    [
      'an empty bullet',
      [p('A'), ul(li('one'), li('|'), li('two')), p('B')],
      `"A" ul(li("one")) ${TL} ul(li("two")) "B"`
    ],
    ['the only, empty bullet', [p('A'), ul(li('|')), p('B')], `"A" ${TL} "B"`],
    [
      'the end of the last number',
      [p('A'), ol(li('one'), li('two|')), p('B')],
      `"A" ol(li("one") li("two")) ${TL} "B"`
    ],
    [
      'a number before others, which count on',
      [p('A'), olAt(5, li('five|'), li('six')), p('B')],
      `"A" ol@5(li("five")) ${TL} ol@6(li("six")) "B"`
    ],
    [
      'the middle of a task',
      [p('A'), tl(done('on|e'), task('two')), p('B')],
      `"A" tl([x]("on") ${PASTED} [ ]("e") [ ]("two")) "B"`
    ],
    ['the start of a task', [p('A'), tl(done('|one')), p('B')], `"A" tl(${PASTED} [x]("one")) "B"`],
    [
      'the end of a task',
      [p('A'), tl(done('one|'), task('two')), p('B')],
      `"A" tl([x]("one") ${PASTED} [ ]("two")) "B"`
    ],
    [
      'an empty task',
      [p('A'), tl(task('one'), task('|'), task('two')), p('B')],
      `"A" tl([ ]("one") ${PASTED} [ ]("two")) "B"`
    ],
    [
      'a nested bullet',
      [ul(li('top', ul(li('in|'))), li('last'))],
      `ul(li("top" ul(li("in")) ${TL}) li("last"))`
    ],
    [
      'an empty table cell',
      [p('A'), table(tr(cell('|'), cell('c'))), p('B')],
      `"A" table(tr(td(${TL}) td("c"))) "B"`
    ],
    [
      'the middle of a table cell',
      [p('A'), table(tr(cell('he|llo'), cell('c'))), p('B')],
      `"A" table(tr(td("he" ${TL} "llo") td("c"))) "B"`
    ]
  ])('%s', (_name, blocks, expected) => {
    expectPaste(blocks, MIXED, expected)
  })

  test('plain bullets in the middle of a line leave no empty bullet', () => {
    expectPaste([p('he|llo')], GDOCS_PLAIN, '"he" ul(li("x" ul(li("y"))) li("z|")) "llo"')
  })

  test('one plain item is a copied line, so it joins the line', () => {
    expectPaste([p('he|llo')], '<ul><li>word</li></ul>', '"heword|llo"')
  })

  test('text in a code block stays text', () => {
    const editor = open(code('a|b'))
    editor.view.pasteText('- [x] x', new Event('paste') as ClipboardEvent)
    expect(show(editor)).toBe('code"a- [x] x|b"')
  })
})

describe('what must not change', () => {
  test('select all, then paste a checklist copied in the pad, keeps every box', () => {
    const editor = open(tl(done('<a'), task('b>')), p('end'))
    const { dom } = editor.view.serializeForClipboard(editor.state.selection.content())
    editor.view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)))
    paste(editor, dom.innerHTML)

    expect(editor.state.doc.firstChild!.textContent).toBe('')
    expect(show(editor)).toBe('tl([x]("a") [ ]("b|"))')
    editor.state.doc.check()
  })

  test('a copy inside the pad pastes as before', () => {
    const editor = open(ul(li('<a', ul(li('b>')))), p(''), p('end'))
    const { dom } = editor.view.serializeForClipboard(editor.state.selection.content())
    editor.commands.setTextSelection(editor.state.doc.content.size - 1)
    paste(editor, dom.innerHTML)
    expect(show(editor)).toBe('ul(li("a" ul(li("b")))) "" "enda" ul(li("b|"))')
  })

  test.each<[string, string, string]>([
    ['a checklist', GITHUB_LOOSE, 'tl([x]("done") [ ]("open|"))'],
    [
      'a quoted checklist',
      '<blockquote><ul><li><input type="checkbox" checked> q</li></ul></blockquote>',
      'quote(tl([x]("q|")))'
    ]
  ])('select all, then paste %s, keeps every box under an empty Title', (_name, html, body) => {
    const editor = open(p('A'))
    editor.view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)))
    const before = show(editor)
    paste(editor, html)

    const title = editor.state.doc.firstChild!
    expect([title.type.name, title.attrs.level, title.textContent]).toEqual(['heading', 1, ''])
    expect(show(editor)).toBe(body)
    editor.state.doc.check()
    editor.commands.undo()
    expect(show(editor)).toBe(before)
  })
})

// Web pages put a sub-list, a block or loose text directly in a list.
describe('a checklist keeps each child that is not an item', () => {
  const box = (text: string) => `<li><input type="checkbox"> ${text}</li>`

  test.each<[string, string, string]>([
    [
      'a sub-list at the start',
      `<ul><ul><li>deep</li></ul>${box('a')}</ul>`,
      'ul(li("deep")) tl([ ]("a|"))'
    ],
    [
      'a block between two items',
      `<ul>${box('a')}<div>KEEPME</div>${box('b')}</ul>`,
      'tl([ ]("a")) "KEEPME" tl([ ]("b|"))'
    ],
    [
      'loose text between two items',
      `<ul>${box('a')}KEEPME${box('b')}</ul>`,
      'tl([ ]("a")) "KEEPME" tl([ ]("b|"))'
    ],
    [
      'a sub-list after a line break',
      `<ul>${box('a')}<br><ul><li>sub</li></ul>${box('b')}</ul>`,
      'tl([ ]("a" ul(li("sub"))) [ ]("b|"))'
    ],
    [
      'a block in a numbered list, which counts on',
      `<ol>${box('a')}<li>two</li><div>mid</div><li>three</li></ol>`,
      'tl([ ]("a")) ol@2(li("two")) "mid" ol@3(li("three|"))'
    ]
  ])('%s', (_name, html, pasted) => {
    expectPaste(AROUND, html, around(pasted))
  })
})

// Partial selections on web pages often end in an empty item.
describe('a pasted list never leaves an invalid document', () => {
  test.each<[string, string]>([
    ['<ul><li>a</li><li></li></ul>', 'ul(li("a") li("|"))'],
    ['<ul><li></li><li>b</li></ul>', 'ul(li("") li("b|"))'],
    ['<ol><li>a</li><li></li></ol>', 'ol(li("a") li("|"))'],
    [
      '<ul><li><input type="checkbox"> a</li><li><input type="checkbox"> </li></ul>',
      'tl([ ]("a") [ ]("|"))'
    ],
    ['<ul><li>a<ul><li></li></ul></li><li>b</li></ul>', 'ul(li("a" ul(li(""))) li("b|"))'],
    ['<ul><li>a</li></ul><blockquote></blockquote>', 'ul(li("a")) quote("|")']
  ])('%s', (html, pasted) => {
    expectPaste(AROUND, html, around(pasted))
  })
})

describe('Word markers', () => {
  test.each(['Article 1.', 'Step 1:', '§ 1', '1-', 'A.1', '۱.', '①'])(
    'a marker with no list form stays as text: %s',
    (marker) => {
      const editor = open(p('|'))
      paste(editor, word(wordItem('l0', 1, marker, 'one') + wordItem('l0', 1, marker, 'two')))

      const body = editor.state.doc.content.content.slice(1)
      expect(body.map((node) => node.type.name)).toEqual(['paragraph', 'paragraph'])
      expect(body.every((node) => node.textContent.startsWith(marker))).toBe(true)
    }
  )

  test.each(['·', 'o', '§', 'Ø', 'v', '-'])('a bullet glyph makes a bullet: %s', (marker) => {
    expectPaste(
      AROUND,
      word(wordItem('l0', 1, marker, 'one') + wordItem('l0', 1, marker, 'two')),
      around('ul(li("one") li("two|"))')
    )
  })

  test('i. before j. is a letter, not a roman number', () => {
    const html = word(wordItem('l0', 1, 'i.', 'one') + wordItem('l0', 1, 'j.', 'two'))
    expectPaste(AROUND, html, around('ol@9(li("one") li("two|"))'))
  })

  test('one numbered paragraph keeps its number in the middle of a line', () => {
    expectPaste([p('he|llo')], word(wordItem('l0', 1, '3.', 'num')), '"he" ol@3(li("num|")) "llo"')
  })
})

describe('the edges of a pasted list', () => {
  const TWO = '<ul><li>one</li><li>two</li></ul>'

  test.each<[string, Block[], string, string]>([
    [
      'an empty parent item gives its sub-list to the last pasted item',
      [ul(li('|', ul(li('child'))), li('end'))],
      TWO,
      'ul(li("one") li("two|" ul(li("child"))) li("end"))'
    ],
    [
      'the same for a checklist on an empty bullet',
      [ul(li('|', ul(li('child'))))],
      GITHUB_LOOSE,
      'tl([x]("done") [ ]("open|" ul(li("child"))))'
    ],
    [
      'another kind of list takes the sub-list and splits the old list',
      [ul(li('|', ul(li('child'))), li('end'))],
      GITHUB_LOOSE,
      'tl([x]("done") [ ]("open|" ul(li("child")))) ul(li("end"))'
    ],
    [
      'the caret stays before the adopted sub-list, after the pasted one',
      [ul(li('|', ul(li('child'))))],
      '<ul><li>one<ul><li>own</li></ul></li></ul>',
      'ul(li("one" ul(li("own|")) ul(li("child"))))'
    ],
    [
      'the caret goes after a rule that ends the paste',
      [p('he|llo')],
      '<ul><li>a</li></ul><hr>',
      '"he" ul(li("a")) hr "|llo"'
    ],
    [
      'a rule that ends the document gets a line after it for the caret',
      [p('he|')],
      '<ul><li>a</li></ul><hr>',
      '"he" ul(li("a")) hr "|"'
    ],
    [
      'a paragraph before the list joins the line',
      [p('he|llo')],
      `<p>pre</p>${TWO}`,
      '"hepre" ul(li("one") li("two|")) "llo"'
    ],
    [
      'a paragraph after the list joins the rest of the line',
      [p('he|llo')],
      `${TWO}<p>post</p>`,
      '"he" ul(li("one") li("two")) "post|llo"'
    ],
    [
      'a paragraph before the list joins a bullet',
      [ul(li('he|llo'))],
      `<p>pre</p>${TWO}`,
      'ul(li("hepre") li("one") li("two|") li("llo"))'
    ]
  ])('%s', (_name, blocks, html, expected) => {
    expectPaste(blocks, html, expected)
  })
})

// Loose bounds: they catch a walk that never ends or goes quadratic, not a slow machine.
describe('a very long paste finishes in bounded time', () => {
  const many = (item: string) => item.repeat(8000)

  // jsdom removes a node in linear time, so Word gets more room than a browser needs.
  test.each<[string, string, number]>([
    ['a checklist', `<ul>${many('<li><input type="checkbox"> a</li>')}</ul>`, 1800],
    ['desktop Word', word(many(wordItem('l0', 1, '1.', 'a'))), 8000]
  ])(
    '%s',
    (_name, html, bound) => {
      const start = performance.now()
      normalizePastedListHtml(html)
      expect(performance.now() - start).toBeLessThan(bound)
    },
    30_000
  )
})

// Markdown paste turns paste rules off for its own blocks. HTML keeps them, as the default paste does.
it('runs the paste rules on an HTML list, as on an HTML paragraph', () => {
  const bold = (html: string) => {
    const editor = open(p('|'))
    paste(editor, html)
    return JSON.stringify(editor.getJSON()).includes('"type":"bold"')
  }

  expect(bold('<p>a **b** c</p>')).toBe(true)
  expect(bold('<ul><li>a **b** c</li><li>d</li></ul>')).toBe(true)
})
