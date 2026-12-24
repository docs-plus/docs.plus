import { HyperlinkBase } from '@docs.plus/extension-hyperlink'
import { Markdown } from '@tiptap/markdown'
import { Slice } from '@tiptap/pm/model'

import { Highlight } from './extensions/highlight'
import { MarkdownPaste } from './extensions/markdown-paste'
import { createSafeMarked } from './extensions/markdown-paste/createSafeMarked'
import {
  type Block,
  code,
  createPeer,
  destroyPeers,
  done,
  h,
  li,
  load,
  ol,
  olAt,
  p,
  show,
  stopCapturing,
  table,
  task,
  tl,
  tr,
  cell,
  type as typeText,
  ul
} from './testUtils/listHarness'

jest.mock('marked', () => {
  // Jest's CJS runtime rejects marked@17's ESM entry; load its UMD build instead.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require(
    path.join(path.dirname(require.resolve('marked/package.json')), 'lib/marked.umd.js')
  )
})

afterEach(destroyPeers)

const open = (...blocks: Block[]) => {
  const { editor } = createPeer(undefined, [
    Markdown.configure({ marked: createSafeMarked() }),
    // The pad's own marks, so their paste rules are live.
    HyperlinkBase.configure({ autolink: true }),
    Highlight,
    MarkdownPaste
  ])
  load(editor, ...blocks)
  return editor
}

const paste = (editor: ReturnType<typeof open>, text: string) => {
  const clipboardData = {
    types: ['text/plain'],
    getData: (kind: string) => (kind === 'text/plain' ? text : '')
  }
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: clipboardData })
  editor.view.someProp('handlePaste', (handle) =>
    handle(editor.view, event as ClipboardEvent, Slice.empty)
  )
  return event.defaultPrevented
}

const MARKDOWN = [
  '## Plan',
  '',
  '1. one',
  '   - [x] done',
  '   - [ ] open',
  '2. ',
  '   - under an empty item',
  '3. code',
  '   ```',
  '   a',
  '     b',
  '   ```',
  '   1. deep',
  '      - deeper',
  '        1. deepest',
  '',
  '   closing words',
  '4. &nbsp;',
  '',
  '- [ ] task',
  '  5. five',
  '',
  'after'
].join('\n')

const PASTED =
  'h2"Plan" ' +
  'ol(li("one" tl([x]("done") [ ]("open"))) ' +
  'li("" ul(li("under an empty item"))) ' +
  'li("code" code"a↵  b" ol(li("deep" ul(li("deeper" ol(li("deepest"))))))' +
  ' "closing words") li("")) ' +
  'tl([ ]("task" ol@5(li("five")))) ' +
  '"after|"'

describe('Markdown paste of nested lists', () => {
  it('keeps the tree, leaves the caret after the last line, and one Undo restores', () => {
    const editor = open(p('before'), p('|'), ol(li('kept')), table(tr(cell('x'))))
    const before = show(editor)

    expect(paste(editor, MARKDOWN)).toBe(true)
    // The caret is at the end of the last pasted line, and typed text lands there.
    expect(show(editor).replace(/\n/g, '↵')).toBe(
      `"before" ${PASTED} ol(li("kept")) table(tr(td("x")))`
    )
    stopCapturing(editor)
    typeText(editor, '!')
    expect(show(editor)).toContain('"after!|"')

    editor.commands.undo()
    editor.commands.undo()
    expect(show(editor)).toBe(before)
  })

  it('splits the line it lands in and keeps the blocks around it', () => {
    const editor = open(
      h(2, 'h'),
      tl(done('a', ul(li('b')))),
      p('left|right'),
      code('k'),
      olAt(3, li('c'))
    )
    const before = show(editor)

    expect(paste(editor, '```\nx\n```\n\n- a\n  1. b\n\n  more\n- c')).toBe(true)
    expect(show(editor)).toBe(
      'h2"h" tl([x]("a" ul(li("b")))) "left" code"x" ul(li("a" ol(li("b")) "more") li("c|")) "right" code"k" ol@3(li("c"))'
    )

    editor.commands.undo()
    expect(show(editor)).toBe(before)
  })

  it('leaves the caret right after the pasted blocks when a list is not at either end', () => {
    const editor = open(p('left|right'), ol(li('kept')))
    const before = show(editor)

    expect(paste(editor, 'intro\n\n- [ ] a\n\noutro')).toBe(true)
    expect(show(editor)).toContain('"left" "intro" tl([ ]("a")) "outro" "|right"')

    editor.commands.undo()
    expect(show(editor)).toBe(before)
  })

  it('adds a task list after a list without changing its items', () => {
    const editor = open(ul(li('a')), p('|'), tl(task('z')))
    const before = show(editor)

    expect(paste(editor, '- [ ] &nbsp;\n- [x] y\n  1. n')).toBe(true)
    expect(show(editor)).toBe('ul(li("a")) tl([ ]("") [x]("y" ol(li("n|")))) tl([ ]("z"))')

    editor.commands.undo()
    expect(show(editor)).toBe(before)
  })
})

const textblocks = (editor: ReturnType<typeof open>) => {
  const found: { text: string; json: unknown }[] = []
  editor.state.doc.descendants((node) => {
    if (node.isTextblock && node.textContent.length > 1) {
      found.push({ text: node.textContent, json: node.toJSON().content })
    }
  })
  return found
}

const pasted = (lines: string[]) => {
  const editor = open(p('|'))
  expect(paste(editor, lines.join('\n\n'))).toBe(true)
  return textblocks(editor).filter(({ text }) => text !== 'Title')
}

describe('Markdown paste keeps the parsed text', () => {
  it.each([
    ['a * b * c and d_e_f', 'a * b * c and d_e_f'],
    ['literal \\*\\*not bold\\*\\* and \\*not italic\\*', 'literal **not bold** and *not italic*'],
    ['literal \\_kept\\_ and \\_\\_kept\\_\\_', 'literal _kept_ and __kept__'],
    ['literal \\~\\~kept\\~\\~ here', 'literal ~~kept~~ here'],
    ['literal \\=\\=kept\\=\\= here', 'literal ==kept== here'],
    ['literal \\`kept\\` here', 'literal `kept` here'],
    ['code `a **b** _c_ ~~d~~ ==e==` here', 'code a **b** _c_ ~~d~~ ==e== here'],
    [
      'see https://example.com/a_b_c and [the docs](https://docs.plus)',
      'see https://example.com/a_b_c and the docs'
    ]
  ])('%s, with a list first, last, both or none', (body, text) => {
    const item = `- [ ] ${body}`
    const none = pasted(['## I', body, '## O'])
    expect(none).toEqual([{ text, json: expect.anything() }])

    expect(pasted([item, body, '## O'])).toEqual([...none, ...none])
    expect(pasted(['## I', body, item])).toEqual([...none, ...none])
    expect(pasted([item, body, item])).toEqual([...none, ...none, ...none])
  })

  it('keeps the links of a pasted list', () => {
    const [line] = pasted(['- [ ] https://example.com and [docs](https://docs.plus)'])
    const links = (line.json as { marks?: { attrs: { href: string } }[] }[]).flatMap(
      (node) => node.marks?.map((mark) => mark.attrs.href) ?? []
    )

    expect(links).toEqual(['https://example.com', 'https://docs.plus'])
  })
})
