import { describe, expect, test } from 'bun:test'
import fc from 'fast-check'

import { getParseSchema } from '../../domain/conversionSchema'
import { exportMarkdown } from '../../domain/markdownExport'
import { importMarkdown, parseMarkdown } from '../../domain/markdownImport'
import type { TiptapDocJson } from '../../types'

type Node = {
  type: string
  text?: string
  attrs?: Record<string, unknown>
  marks?: { type: string; attrs?: Record<string, unknown> }[]
  content?: Node[]
}

const text = (value: string, mark?: string): Node => ({
  type: 'text',
  text: value,
  ...(mark ? { marks: [{ type: mark }] } : {})
})
const p = (...content: (string | Node)[]): Node => ({
  type: 'paragraph',
  content: content.map((child) => (typeof child === 'string' ? text(child) : child))
})
const blocks = (content: (string | Node)[]): Node[] =>
  content.map((child) => (typeof child === 'string' ? p(child) : child))
const empty = (): Node => ({ type: 'paragraph' })
const li = (...content: (string | Node)[]): Node => ({
  type: 'listItem',
  content: blocks(content)
})
const task = (checked: boolean, ...content: (string | Node)[]): Node => ({
  type: 'taskItem',
  attrs: { checked },
  content: blocks(content)
})
const ul = (...content: Node[]): Node => ({ type: 'bulletList', content })
const tl = (...content: Node[]): Node => ({ type: 'taskList', content })
const olAt = (start: number, ...content: Node[]): Node => ({
  type: 'orderedList',
  attrs: { start },
  content
})
const ol = (...content: Node[]): Node => olAt(1, ...content)
const code = (value: string): Node => ({ type: 'codeBlock', content: [text(value)] })
const quote = (...content: Node[]): Node => ({ type: 'blockquote', content })
const heading = (level: number, value: string): Node => ({
  type: 'heading',
  attrs: { level },
  content: [text(value)]
})
const table = (...rows: string[][]): Node => ({
  type: 'table',
  content: rows.map((cells, index) => ({
    type: 'tableRow',
    content: cells.map((cell) => ({
      type: index === 0 ? 'tableHeader' : 'tableCell',
      content: [p(cell)]
    }))
  }))
})
const doc = (...content: Node[]): TiptapDocJson => ({ type: 'doc', content }) as TiptapDocJson

/** The document as the schema holds it, so defaults and mark order do not count. */
const canon = (json: unknown): unknown => {
  const walk = (node: Node): Node => ({
    type: node.type,
    ...(node.text !== undefined ? { text: node.text } : {}),
    attrs: Object.fromEntries(
      Object.entries(node.attrs ?? {}).filter(([key, value]) => value !== null && key !== 'toc-id')
    ),
    ...(node.marks
      ? { marks: node.marks.map((mark) => walk(mark)).sort((a, b) => a.type.localeCompare(b.type)) }
      : {}),
    ...(node.content ? { content: node.content.map(walk) } : {})
  })
  const node = getParseSchema().nodeFromJSON(json)
  node.check()
  return walk(node.toJSON() as Node)
}

/** Export, then import, three times. Each result must equal the source. */
const expectExact = (source: TiptapDocJson) => {
  let current = source
  for (let cycle = 0; cycle < 3; cycle++) {
    const markdown = exportMarkdown(current)
    current = parseMarkdown(markdown)
    expect({ markdown, doc: canon(current) }).toEqual({ markdown, doc: canon(source) })
  }
}

const CODE = 'x = 1\n  y = 2\n\n- not a list\n1. nor this'
const row = (...cells: Node[]): Node => ({
  type: 'tableRow',
  content: cells.map((cell) => ({ type: 'tableCell', content: [cell] }))
})
const rows = <T>(length: number, value: T): T[] => Array.from({ length }, () => value)
const nested = (depth: number): Node =>
  row(depth ? { type: 'table', content: [nested(depth - 1)] } : p('x'))
const grid = () => table(['H', 'I'], ['1', '2'])

const CASES: [string, Node[]][] = [
  ['tasks under a number', [ol(li('p', tl(task(true, 'a'), task(false, 'b'))), li('q'))]],
  ['numbers under a task', [tl(task(false, 'p', ol(li('a'), li('b'))), task(true, 'q'))]],
  ['four levels', [ul(li('1', ol(li('2', ul(li('3', ol(li('4'))))))))]],
  [
    'six mixed levels',
    [ol(li('1', ul(li('2', olAt(3, li('3', tl(task(false, '4', ul(li('5', ol(li('6'))))))))))))]
  ],
  ['code in a numbered item', [ol(li('a', code(CODE)), li('b'))]],
  ['code under a two digit number', [olAt(10, li('a', code('  indented\nx')), li('b'))]],
  ['code in a deep item', [ol(li('a', ul(li('b', ol(li('c', code(CODE)))))))]],
  ['paragraphs in a numbered item', [ol(li('a', 'second', 'third'), li('b')), p('after')]],
  ['a block after a sub-list', [ol(li('a', ul(li('b')), 'c'), li('d'))]],
  [
    'a block after a task sub-list',
    [tl(task(false, 'a', tl(task(true, 'b')), 'c'), task(true, 'd'))]
  ],
  ['table and quote in items', [ol(li('a', grid()), li('b', quote(p('q'))))]],
  ['table in a task before another', [tl(task(false, 'a', grid()), task(true, 'b'))]],
  ['two kinds of sub-list', [ol(li('p', tl(task(false, 'b')), ul(li('a'))))]],
  ['empty numbered item with a sub-list', [ol(li(empty(), ul(li('one'), li('two'))), li('next'))]],
  ['empty numbered items', [ol(li('a'), li(empty())), p('after'), olAt(2, li(empty()))]],
  ['empty bullets', [ul(li(empty()), li('next', ul(li(empty()), li('c'))))]],
  ['empty bullet with a sub-list', [ul(li(empty(), ul(li('c'))), li('next'))]],
  ['empty item with a second paragraph', [ol(li(empty(), 'x'), li('y'))]],
  ['empty task after a bullet list', [ul(li('a')), tl(task(true, empty()))]],
  ['empty tasks', [ol(li('a', tl(task(false, empty()), task(true, 'b', ul(li(empty()))))))]],
  ['a list that starts at 0', [olAt(0, li('a', olAt(0, li('b'))))]],
  ['a start number inside a bullet', [ul(li('a', olAt(3, li('b'))))]],
  ['a start number inside a task', [tl(task(false, 'a', olAt(3, li('b'))))]],
  [
    'marks in a later paragraph of a nested item',
    [
      ul(
        li(
          'a',
          ol(li('b', p(text('c', 'bold'))), li('d', tl(task(false, 'e', p(text('f', 'italic'))))))
        )
      )
    ]
  ],
  [
    'a hard break in a task after a bullet list',
    [ul(li('a')), tl(task(false, p('b', { type: 'hardBreak' }, 'c'))), p('after')]
  ],
  ['empty lines around a task list', [p('x'), empty(), tl(task(false, 'a')), empty(), p('y')]],
  ['a table at the end of an item', [ul(li('a', grid())), tl(task(false, 'b'))]],
  [
    'text that looks like a marker',
    [ul(li('- x'), li('1. y'), li('# z'), li('[x] t')), p('- q'), p('2. r'), p('No. 5'), p('---')]
  ],
  [
    'blocks around every list',
    [
      heading(2, 'two'),
      ul(li('a')),
      heading(3, 'three'),
      olAt(5, li(p(text('b', 'bold'), ' ', text('i', 'italic'), ' ', text('c', 'inlineCode')))),
      empty(),
      tl(task(false, 'c')),
      code('k'),
      ul(li('g')),
      grid(),
      ol(li('h')),
      quote(olAt(3, li('a', tl(task(true, 'b'))))),
      tl(task(true, 'i')),
      { type: 'horizontalRule' },
      ul(li('j'))
    ]
  ]
]

// Markdown joins two lists or two quotes that touch, and an empty line alone does not part two lists.
// The generator keeps a paragraph between them.
const { block, list } = fc.letrec<{ block: Node; list: Node }>((tie) => {
  const word = fc.constantFrom('alpha', 'x = 1', 'end.', '- x', '1. w', '# z', '> q', 'a. b')
  const line = word.map((value) => p(value))
  const extra = fc.oneof(
    line,
    fc.constantFrom(CODE, '  k\n    l', 'one').map(code),
    fc.constant(grid()),
    line.map((paragraph) => quote(paragraph))
  )
  const content = fc.tuple(
    fc.oneof({ weight: 8, arbitrary: line }, { weight: 1, arbitrary: fc.constant(empty()) }),
    fc.array(extra, { maxLength: 2 }),
    fc.option(tie('list'), { depthSize: 'small', freq: 1 }),
    fc.option(line, { freq: 4 })
  )
  const itemContent = content.map(([first, extras, sub, last]) => [
    first,
    ...extras.filter(
      (node, index) => !(index && node.type === 'blockquote' && extras[0].type === 'blockquote')
    ),
    ...(sub ? [sub, ...(last ? [last] : [])] : [])
  ])
  const items = <T>(item: fc.Arbitrary<T>) => fc.array(item, { minLength: 1, maxLength: 3 })
  const plain = itemContent.map((value) => li(...value))
  return {
    block: fc.oneof(
      extra,
      fc.constant(empty()),
      fc.constant({ type: 'horizontalRule' }),
      line.map(() => heading(3, 'three'))
    ),
    list: fc.oneof(
      { depthSize: 'small', withCrossShrink: true },
      items(plain).map((value) => ul(...value)),
      fc
        .tuple(fc.constantFrom(1, 1, 0, 7, 10), items(plain))
        .map(([start, value]) => olAt(start, ...value)),
      items(
        fc.tuple(fc.boolean(), itemContent).map(([checked, value]) => task(checked, ...value))
      ).map((value) => tl(...value))
    )
  }
})

const randomDoc = fc
  .array(fc.tuple(fc.option(block, { freq: 1 }), list), { minLength: 1, maxLength: 3 })
  .map((pairs) =>
    doc(
      ...pairs.flatMap(([before, next], index) => {
        const parted = before && !(index && before.type === 'paragraph' && !before.content)
        if (parted) return [before, next]
        return index ? [p('between'), ...(before ? [before] : []), next] : [next]
      }),
      p('after')
    )
  )

// Hand-written files indent as they like. Each word below is one text or code line, and none may be
// lost. No quote lines: `marked` 17 throws on some quote and list mixes, with or without our patch.
const handWritten = fc
  .array(
    fc.record({
      kind: fc.constantFrom('item', 'item', 'item', 'text', 'fence'),
      marker: fc.constantFrom('1. ', '2. ', '10. ', 'a) ', '- ', '- [ ] '),
      fence: fc.constantFrom('```', '~~~'),
      indent: fc.nat(9),
      lines: fc.integer({ min: 1, max: 2 }),
      blank: fc.boolean()
    }),
    { minLength: 2, maxLength: 8 }
  )
  .map((specs) => {
    const words: string[] = []
    const word = () => words[words.push(`w${words.length}w`) - 1]
    const markdown = specs.flatMap(({ kind, marker, fence, indent, lines, blank }) => {
      const pad = ' '.repeat(indent)
      const body =
        kind === 'fence'
          ? [fence, ...Array.from({ length: lines }, word), fence]
          : [`${kind === 'item' ? marker : ''}${word()}`]
      return [...(blank ? [''] : []), ...body.map((line) => pad + line)]
    })
    return { markdown: markdown.join('\n'), words }
  })

describe('Markdown lists', () => {
  test('random hand-written indents lose no text or code line over two cycles', () => {
    fc.assert(
      fc.property(handWritten, ({ markdown, words }) => {
        const first = parseMarkdown(markdown)
        for (const json of [first, parseMarkdown(exportMarkdown(first))]) {
          const text = JSON.stringify(json)
          expect({ markdown, lost: words.filter((word) => !text.includes(word)) }).toEqual({
            markdown,
            lost: []
          })
        }
      }),
      { numRuns: Number(process.env.FUZZ_RUNS ?? 600), seed: 9004 }
    )
  }, 60_000)

  test.each(CASES)('%s keep their tree over three cycles', (_name, content) => {
    expectExact(doc(...content))
  })

  test('random nested documents keep their tree over three cycles', () => {
    fc.assert(fc.property(randomDoc, expectExact), {
      numRuns: Number(process.env.FUZZ_RUNS ?? 300),
      seed: 9004
    })
  }, 60_000)

  // Hand-written Markdown does not align as our export does.
  test.each([4, 5, 6])('sub-items indented %d spaces stay siblings', (pad) => {
    const indent = ' '.repeat(pad)
    expect(canon(parseMarkdown(`1. a\n${indent}1. b\n${indent}2. c\n2. d`))).toEqual(
      canon(doc(ol(li('a', ol(li('b'), li('c'))), li('d'))))
    )
  })

  test('uneven indents keep every item', () => {
    expect(canon(parseMarkdown('1. Setup\n    1. Install\n     2. Configure\n    3. Run'))).toEqual(
      canon(doc(ol(li('Setup', ol(li('Install', olAt(2, li('Configure'))), li('Run'))))))
    )
    expect(canon(parseMarkdown('  1. a\n1. b'))).toEqual(canon(doc(ol(li('a'), li('b')))))
  })

  // A mark with no Markdown syntax leaves the text bare at the start of the line.
  test('a marked paragraph that looks like a list stays a paragraph', () => {
    const legacy = { type: 'textStyle', attrs: { color: '#ff0000' } }
    const source = doc(p({ type: 'text', text: '- a', marks: [legacy] }))
    expect(canon(parseMarkdown(exportMarkdown(source)))).toEqual(canon(doc(p('- a'))))
  })

  test.each([
    ['bold', { type: 'bold' }],
    ['italic', { type: 'italic' }],
    ['strike', { type: 'strike' }],
    ['underline', { type: 'underline' }],
    ['superscript', { type: 'superscript' }],
    ['subscript', { type: 'subscript' }],
    ['highlight', { type: 'highlight' }],
    ['a highlight color', { type: 'highlight', attrs: { color: 'red' } }],
    ['a text color', { type: 'textStyle', attrs: { color: 'red' } }],
    ['a link', { type: 'hyperlink', attrs: { href: 'https://example.test' } }]
  ])('marker text under %s keeps its tree', (_name, mark) => {
    for (const value of ['- a', '1. w', '# z', '---']) {
      expectExact(doc(p({ type: 'text', text: value, marks: [mark] })))
    }
  })

  test.each(['code', 'inlineCode'])('%s text gets no escape', (type) => {
    expect(exportMarkdown(doc(p(text('- a', type))))).toBe('`- a`')
  })

  test('text that holds U+E000 keeps it', () => {
    const source = doc(p('- a \uE000'), code('i="\uE000"'), p('1. \uE001'))
    expectExact(source)
  })

  test('an item before the least indented one of its group is kept', () => {
    const json = JSON.stringify(parseMarkdown('10. w0\n   1. w1\n\n 1. w2'))
    for (const word of ['w0', 'w1', 'w2']) expect(json).toContain(word)
  })

  // `codeBlock.parseMarkdown` drops a token whose raw starts with a space.
  test.each([
    [
      'in a numbered item, past its text column',
      '1. Step\n\n    ```bash\n    make run\n    ```\n\n   Then wait.\n2. Done'
    ],
    ['at the top level', 'a\n\n ```\n make run\n ```'],
    ['under a bullet', '- a\n\n   ```\n   make run\n   ```'],
    ['under a task', '- [ ] a\n\n   ~~~\n   make run\n   ~~~'],
    ['in a quote', '>  ```\n>  make run\n>  ```']
  ])('an indented code block %s is kept', (_name, markdown) => {
    const json = JSON.stringify(parseMarkdown(markdown))
    expect(json).toContain('"codeBlock"')
    expect(json).toContain('make run')
  })

  const spaces = `a${' '.repeat(64_000)}b`
  const manyMarks = Array.from({ length: 256 }, (_, i) =>
    text(' '.repeat(250), i % 2 ? 'bold' : undefined)
  )
  const boldImage: Node = {
    type: 'image',
    attrs: { src: 'https://example.test/a.png' },
    marks: [{ type: 'bold' }]
  }
  const link: Node = {
    ...text('link'),
    marks: [{ type: 'hyperlink', attrs: { href: 'https://example.test' } }]
  }

  // Export has no size cap and import allows 64 KiB, so both must stay linear.
  test.each([
    ['a paragraph of dashes', () => exportMarkdown(doc(p(`${'-'.repeat(64_000)}x`)))],
    ['a task item of spaces', () => parseMarkdown(`- [ ] a${' '.repeat(65_500)}b`)],
    ['a numbered item of spaces', () => parseMarkdown(`1. ${' '.repeat(65_500)}x\u2028y`)],
    ['a bold run of spaces', () => exportMarkdown(doc(p(text(spaces, 'bold'))))],
    [
      'spaces after a bold image',
      () => exportMarkdown(doc(p(text('a', 'bold'), boldImage, spaces)))
    ],
    ['backslashes before a link', () => exportMarkdown(doc(p(`${'\\'.repeat(64_000)}x`, link)))],
    ['a table cell of spaces', () => exportMarkdown(doc(table([spaces])))],
    [
      'a table cell of spaces under changing marks',
      () => exportMarkdown(doc({ ...grid(), content: [row(p('a', ...manyMarks, 'b'))] }))
    ],
    [
      'thirteen tables, one inside the other',
      () => exportMarkdown(doc({ type: 'table', content: [nested(12)] }))
    ]
  ])('%s takes no quadratic time', (_name, run) => {
    const start = performance.now()
    run()
    expect(performance.now() - start).toBeLessThan(500)
  })

  test.each([
    [
      'one long cell above many short rows',
      [row(p('x'.repeat(50_000))), ...rows(2_000, row(p('y')))]
    ],
    [
      'one wide row above many short rows',
      [row(...rows(2_000, p('x'))), ...rows(2_000, row(p('y')))]
    ]
  ])('%s export without filler', (_name, content) => {
    const source = doc({ type: 'table', content })
    expect(exportMarkdown(source).length).toBeLessThan(500_000)
  })

  test('ordinary spaces and backslashes keep their count', () => {
    const value = 'two  spaces, three   spaces and a \\\\ path'
    const [first] = parseMarkdown(exportMarkdown(doc(p(value)))).content as unknown as Node[]
    expect(first.content?.[0].text).toBe(value)
    expect(exportMarkdown(doc(code(`a${' '.repeat(300)}b`)))).toContain(`a${' '.repeat(300)}b`)
  })

  test('a lettered list with a start of 0 exports from its first letter', () => {
    const list = { ...olAt(0, li('a')), attrs: { start: 0, type: 'a' } }
    expect(exportMarkdown(doc(list))).toBe('a. a')
  })

  test('a foreign file with empty items and narrow indents imports as a valid document', () => {
    const { content } = importMarkdown('# T\n\n1. \n  - child\n2. next\n3. \n', 'slug')
    expect(canon(content)).toEqual(
      canon(doc(heading(1, 'T'), ol(li(empty(), ul(li('child'))), li('next'), li(empty()))))
    )
  })
})

describe('a quote line after a lettered or far indented list', () => {
  const words = (node: Node): string[] => [
    ...(node.text?.split(/\s+/) ?? []),
    ...(node.content ?? []).flatMap(words)
  ]

  // marked lexes such a list again with its own tokenizer, which does not know these markers.
  test.each([
    '> q\n  a) x\n> y\nz',
    '> q\n     1) x\n> y\nz',
    '1. q\n   > x\n        a) y\n      > z\n      w'
  ])('imports %j and keeps every word', (markdown) => {
    const doc = parseMarkdown(markdown) as unknown as Node

    getParseSchema().nodeFromJSON(doc).check()
    for (const word of markdown.match(/\b[qwxyz]\b/g)!) expect(words(doc)).toContain(word)
  })
})
