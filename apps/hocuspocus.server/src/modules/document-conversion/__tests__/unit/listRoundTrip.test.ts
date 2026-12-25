import { describe, expect, test } from 'bun:test'
import JSZip from 'jszip'
import numberingXml from 'mammoth/lib/docx/numbering-xml'
import xml, { type XmlElement } from 'mammoth/lib/xml'

import { exportDocx } from '../../domain/docxExport'
import { importDocx } from '../../domain/docxImport'
import { withListData } from '../../domain/docxListImport'
import { exportOdt } from '../../domain/odtExport'
import { getParseSchema } from '../../domain/conversionSchema'
import type { TiptapDocJson } from '../../types'
import { minimalDocx } from '../fixtures'

type Node = {
  type: string
  text?: string
  attrs?: Record<string, unknown>
  marks?: { type: string }[]
  content?: Node[]
}

const text = (value: string, mark?: string): Node => ({
  type: 'text',
  text: value,
  ...(mark ? { marks: [{ type: mark }] } : {})
})
const p = (value = ''): Node => ({ type: 'paragraph', content: value ? [text(value)] : [] })
const li = (...content: Node[]): Node => ({ type: 'listItem', content })
const task = (checked: boolean, ...content: Node[]): Node => ({
  type: 'taskItem',
  attrs: { checked },
  content
})
const ul = (...content: Node[]): Node => ({ type: 'bulletList', content })
const tasks = (...content: Node[]): Node => ({ type: 'taskList', content })
const ol = (start: number, ...content: Node[]): Node => ({
  type: 'orderedList',
  attrs: { start },
  content
})
const typed = (type: string, ...content: Node[]): Node => ({
  type: 'orderedList',
  attrs: { start: 1, type },
  content
})
const h = (level: number, value: string): Node => ({
  type: 'heading',
  attrs: { level },
  content: [text(value)]
})
const code = (value: string): Node => ({ type: 'codeBlock', content: [text(value)] })
const quote = (...content: Node[]): Node => ({ type: 'blockquote', content })
const table = (...cells: Node[][]): Node => ({
  type: 'table',
  content: [{ type: 'tableRow', content: cells.map((content) => ({ type: 'tableCell', content })) }]
})

/** The words of a node. Line breaks join blocks and hard breaks alike. */
const words = (node: Node): string => {
  if (node.type === 'text') return node.text ?? ''
  if (node.type === 'hardBreak') return '\n'
  const inline = node.type === 'paragraph' || node.type === 'heading' || node.type === 'codeBlock'
  return (node.content ?? []).map(words).join(inline ? '' : '\n')
}

const LISTS = new Set(['bulletList', 'orderedList', 'taskList'])

/** One line per block: order, level, kind, start number, check state and words. */
const outline = (nodes: Node[], depth = 0): string[] =>
  nodes.flatMap((node) => {
    const pad = '  '.repeat(depth)
    if (LISTS.has(node.type)) {
      const start = node.type === 'orderedList' ? ` from ${node.attrs?.start ?? 1}` : ''
      const type = node.attrs?.type ? ` as ${node.attrs.type}` : ''
      const items = (node.content ?? []).flatMap((item) => {
        const content = item.content ?? []
        const firstList = content.findIndex((child) => LISTS.has(child.type))
        const head = firstList < 0 ? content : content.slice(0, firstList)
        const box = item.type === 'taskItem' ? (item.attrs?.checked ? '[x] ' : '[ ] ') : ''
        const line = head
          .map(words)
          .join('\n')
          .replace(/\u00a0/g, ' ')
        return [
          `${pad}- ${box}${line}`,
          ...outline(firstList < 0 ? [] : content.slice(firstList), depth + 1)
        ]
      })
      return [`${pad}${node.type}${start}${type}`, ...items]
    }
    if (node.type === 'table') {
      return (node.content ?? []).flatMap((row) =>
        (row.content ?? []).flatMap((cell) => [
          `${pad}cell`,
          ...outline(cell.content ?? [], depth + 1)
        ])
      )
    }
    if (node.type === 'horizontalRule') return []
    return words(node) ? [`${pad}${words(node)}`] : []
  })

const upload = async () => 'https://media.test/image.png'
const importBuffer = (buffer: Buffer) =>
  importDocx(buffer, { fallbackTitle: 'Fallback', uploadImage: upload })

const roundTrip = async (content: Node[]) => {
  const doc = { type: 'doc', content: [h(1, 'Title'), ...content] } as TiptapDocJson
  const result = await importBuffer(await exportDocx(doc, 'T', null, null))
  const imported = result.content as unknown as Node
  getParseSchema().nodeFromJSON(imported).check()
  return { ...result, imported, lines: outline(imported.content ?? []) }
}

const expectSameOutline = async (content: Node[]) => {
  const result = await roundTrip(content)
  expect(result.lines).toEqual(outline([h(1, 'Title'), ...content]))
  expect(result.warnings).toEqual([])
  return result
}

describe('DOCX round trip of lists', () => {
  test('keeps mixed kinds, levels, start numbers and check state to depth 6', async () => {
    await expectSameOutline([
      p('before'),
      ol(
        5,
        li(
          p('five'),
          ul(
            li(
              p('bullet'),
              tasks(
                task(true, p('done'), ol(3, li(p('three'), tasks(task(false, p('open six')))))),
                task(false, p('open'), ul(li(p('under open'))))
              )
            )
          )
        ),
        li(p('six'))
      ),
      p('after')
    ])
  })

  test('keeps lists among other blocks, touching lists and empty items', async () => {
    await expectSameOutline([
      h(2, 'Two'),
      ul(li(p('a')), li(p()), li(p(), ul(li(p('only nested'))))),
      ol(9, li(p('nine'))),
      ol(2, li(p('two again'))),
      h(3, 'Three'),
      tasks(task(false, p()), task(true, p())),
      table([p('cell text')]),
      ol(1, li(p('after table'))),
      { type: 'horizontalRule' },
      ul(li(p('after rule'))),
      p('tail')
    ])
  })

  test('keeps an item with paragraphs, breaks, code, marks and a link as one item', async () => {
    const link: Node = {
      type: 'text',
      text: 'link',
      marks: [{ type: 'hyperlink', attrs: { href: 'https://example.test' } } as { type: string }]
    }
    const { imported } = await expectSameOutline([
      ol(
        4,
        li(
          {
            type: 'paragraph',
            content: [text('bold', 'bold'), text(' and '), link, { type: 'hardBreak' }, text('x')]
          },
          p('second paragraph'),
          code('if (a) {\n    b()\n}'),
          quote(p('quoted line')),
          ul(li(p('child')))
        ),
        li(p('next'))
      )
    ])
    const json = JSON.stringify(imported)
    expect(json).toContain('"type":"bold"')
    expect(json).toContain('https://example.test')
  })

  test('keeps lists inside quotes and table cells', async () => {
    const inQuote = ol(3, li(p('quoted three'), ul(li(p('quoted bullet')))))
    const cells = table(
      [p('cell'), ol(4, li(p('four'), tasks(task(true, p('cell task')))))],
      [tasks(task(false, p('other cell')))]
    )
    const { lines, warnings } = await roundTrip([quote(p('intro'), inQuote), cells])

    // The quote itself does not survive DOCX; its list must.
    expect(lines).toEqual(outline([h(1, 'Title'), p('intro'), inQuote, cells]))
    expect(warnings).toEqual([])
  })

  test('keeps a bullet that starts with a box as a bullet', async () => {
    await expectSameOutline([
      ul(li(p('☒ Not supported')), li(p('☑ Supported')), li(p('☐ Planned')))
    ])
  })

  test('keeps twelve levels', async () => {
    let list = ol(2, li(p('level 12')))
    for (let level = 11; level >= 1; level -= 1) list = ol(2, li(p(`level ${level}`), list))
    await expectSameOutline([list])
  })

  test('keeps letter and roman numbering and a start of zero', async () => {
    await expectSameOutline([
      typed('a', li(p('a'))),
      typed('A', li(p('A'))),
      typed('i', li(p('i'))),
      typed('I', li(p('I'))),
      ol(0, li(p('zero')), li(p('one')))
    ])
  })
})

const run = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`
const item = (value: string, numId: number, level: number | string = 0, inner = run(value)) =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${numId}"/></w:numPr></w:pPr>${inner}</w:p>`

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const levels = (format: string, start: number, glyph = '%1.') =>
  Array.from(
    { length: 9 },
    (_, level) =>
      `<w:lvl w:ilvl="${level}"><w:start w:val="${start}"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${glyph}"/></w:lvl>`
  ).join('')

/** numId 1 decimal from 5, 2 bullet, 3 restarts list 1 at 20, 4 bullet drawn as a ticked box. */
const NUMBERING = `<?xml version="1.0"?><w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="10">${levels('decimal', 5)}</w:abstractNum><w:abstractNum w:abstractNumId="11">${levels('bullet', 1, '•')}</w:abstractNum><w:abstractNum w:abstractNumId="12">${levels('bullet', 1, '☒')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="10"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="11"/></w:num><w:num w:numId="3"><w:abstractNumId w:val="10"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="20"/></w:lvlOverride></w:num><w:num w:numId="4"><w:abstractNumId w:val="12"/></w:num></w:numbering>`

const importWord = async (body: string, numbering = NUMBERING, styles = '') => {
  const result = await importBuffer(
    minimalDocx(body, [
      { name: 'word/numbering.xml', data: numbering },
      {
        name: 'word/styles.xml',
        data: `<?xml version="1.0"?><w:styles xmlns:w="${W}">${styles}</w:styles>`
      }
    ])
  )
  const imported = result.content as unknown as Node
  getParseSchema().nodeFromJSON(imported).check()
  // The synthesized title is not part of the file.
  return {
    lines: outline((imported.content ?? []).slice(1)),
    warnings: result.warnings.slice(0, -1)
  }
}

/** Paragraphs that take their level from a list style, and restart it by list id. */
const importStyled = () => {
  const styled = `<?xml version="1.0"?><w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="10"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:pStyle w:val="ListNumber"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="10"/></w:num><w:num w:numId="3"><w:abstractNumId w:val="10"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num></w:numbering>`
  const style =
    '<w:style w:type="paragraph" w:styleId="ListNumber"><w:name w:val="List Number"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style>'
  const paragraph = (value: string, numPr = '') =>
    `<w:p><w:pPr><w:pStyle w:val="ListNumber"/>${numPr}</w:pPr>${run(value)}</w:p>`
  const restart = '<w:numPr><w:numId w:val="3"/></w:numPr>'
  return importWord(
    paragraph('a') +
      paragraph('b') +
      `<w:p>${run('New section')}</w:p>` +
      paragraph('c', restart) +
      paragraph('d', restart),
    styled,
    style
  )
}

const checkbox = (checked: boolean) =>
  `<w:sdt><w:sdtPr><w14:checkbox xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w14:checked w14:val="${checked ? 1 : 0}"/></w14:checkbox></w:sdtPr><w:sdtContent>${run(checked ? '☒' : '☐')}</w:sdtContent></w:sdt>`

describe('DOCX import of Word numbering', () => {
  test('numbers on across a paragraph, and takes a restart', async () => {
    const { lines, warnings } = await importWord(
      item('five', 1) +
        item('six', 1) +
        `<w:p>${run('note')}</w:p>` +
        item('seven', 1) +
        item('twenty', 3)
    )
    expect(lines).toEqual([
      'orderedList from 5',
      '- five',
      '- six',
      'note',
      'orderedList from 7',
      '- seven',
      'orderedList from 20',
      '- twenty'
    ])
    expect(warnings).toEqual([])
  })

  test('keeps level 6 to 9', async () => {
    const { lines } = await importWord(
      Array.from({ length: 9 }, (_, level) => item(`L${level + 1}`, 2, level)).join('')
    )
    expect(lines.at(-1)).toBe(`${'  '.repeat(8)}- L9`)
    expect(lines).toHaveLength(18)
  })

  test('makes task items from Word checkboxes only', async () => {
    const { lines, warnings } = await importWord(
      item('', 2, 0, checkbox(true) + run(' done')) +
        item('', 2, 0, checkbox(false) + run(' open')) +
        item('☒ no', 2) +
        item('drawn', 4)
    )
    expect(lines).toEqual([
      'taskList',
      '- [x] done',
      '- [ ] open',
      'bulletList',
      '- ☒ no',
      '- drawn'
    ])
    expect(warnings).toEqual([])
  })

  test('keeps one list across num ids that count together or draw bullets', async () => {
    const shared = `<?xml version="1.0"?><w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="10">${levels('decimal', 1)}</w:abstractNum><w:abstractNum w:abstractNumId="11">${levels('bullet', 1, '•')}</w:abstractNum><w:abstractNum w:abstractNumId="12">${levels('bullet', 1, '-')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="10"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="11"/></w:num><w:num w:numId="3"><w:abstractNumId w:val="10"/></w:num><w:num w:numId="4"><w:abstractNumId w:val="12"/></w:num></w:numbering>`
    const { lines } = await importWord(
      item('one', 1) + item('two', 3) + item('three', 1) + item('a', 2) + item('b', 4),
      shared
    )
    expect(lines).toEqual([
      'orderedList from 1',
      '- one',
      '- two',
      '- three',
      'bulletList',
      '- a',
      '- b'
    ])
  })

  test('takes a restart from a paragraph that gets its level from a list style', async () => {
    const { lines } = await importStyled()
    expect(lines).toEqual([
      'orderedList from 1',
      '- a',
      '- b',
      'New section',
      'orderedList from 1',
      '- c',
      '- d'
    ])
  })

  test('restarts the numbers below a bullet of the same definition', async () => {
    const mixed = `<?xml version="1.0"?><w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="10"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="10"/></w:num></w:numbering>`
    const { lines } = await importWord(
      item('A', 1) + item('x', 1, 1) + item('y', 1, 1) + item('B', 1) + item('z', 1, 1),
      mixed
    )
    expect(lines).toEqual([
      'bulletList',
      '- A',
      '  orderedList from 1',
      '  - x',
      '  - y',
      '- B',
      '  orderedList from 1',
      '  - z'
    ])
  })

  test('keeps an empty numbered line as an item, so the list stays whole', async () => {
    const { lines } = await importWord(item('a', 1) + item('', 1, 0, '') + item('b', 1))
    expect(lines).toEqual(['orderedList from 5', '- a', '- ', '- b'])
  })

  // The exporter before this one wrote each task as an empty bullet and a plain paragraph.
  test('adds no item for an empty list paragraph', async () => {
    const { lines } = await importWord(
      `<w:p>${run('T')}</w:p>` +
        item('', 2, 0, '') +
        `<w:p>${run('a')}</w:p>` +
        item('', 2, 0, '') +
        `<w:p>${run('b')}</w:p>`
    )
    expect(lines).toEqual(['a', 'b'])
  })

  test('leaves footnote-styled paragraphs and marker-like text alone', async () => {
    const forged = '\ue0009;5;x\ue001hello'
    const { lines } = await importWord(
      `<w:p>${run('T')}</w:p>` +
        `<w:p><w:pPr><w:pStyle w:val="Footnote"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${run('note')}</w:p>` +
        `<w:p>${run(forged)}</w:p>`,
      NUMBERING,
      '<w:style w:type="paragraph" w:styleId="Footnote"><w:name w:val="Footnote"/></w:style>'
    )
    expect(lines).toEqual(['note', forged])
  })

  test('survives bad numbering definitions', async () => {
    const bad = `<?xml version="1.0"?><w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="1"><w:numStyleLink w:val="Gone"/>${levels('decimal', 1)}</w:abstractNum><w:abstractNum w:abstractNumId="2"><w:lvl w:ilvl="0"><w:start w:val="abc"/><w:numFmt w:val="toString"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num></w:numbering>`
    const { lines } = await importWord(item('a', 2) + item('b', 2), bad)
    expect(lines).toEqual(['orderedList from 1', '- a', '- b'])
  })

  // What a mammoth upgrade that moves the hooked internal looks like.
  test('still imports the lists, with a warning, when the hook is bypassed', async () => {
    await importWord(item('installs the hook', 2))
    const hooked = numberingXml.readNumberingXml
    const level = { isOrdered: false, level: '0' }
    numberingXml.readNumberingXml = () => ({
      findLevel: () => level,
      findLevelByParagraphStyleId: () => null
    })
    try {
      const { lines, warnings } = await importWord(item('a', 2) + item('b', 2))
      expect(lines).toEqual(['bulletList', '- a', '- b'])
      expect(warnings.map((warning) => warning.message).join()).toContain('start numbers')
    } finally {
      numberingXml.readNumberingXml = hooked
    }
  })

  test('still imports, with a warning, when the list id cannot be kept', async () => {
    await importStyled()
    const { Element } = xml
    Object.assign(xml, { Element: undefined })
    try {
      const { lines, warnings } = await importStyled()
      expect(lines).toContain('- d')
      expect(warnings.map((warning) => warning.message).join()).toContain('start numbers')
    } finally {
      Object.assign(xml, { Element })
    }
  })

  test('keeps a box in a numbered list as text, and says so', async () => {
    const { lines, warnings } = await importWord(item('', 1, 0, checkbox(true) + run(' done')))
    expect(lines).toEqual(['orderedList from 5', '- ☑ done'])
    expect(warnings.map((warning) => warning.message).join()).toContain('checkbox')
  })

  test.each(['-5', '-1', '1.5'])('reads a crafted level %s as a whole level', async (level) => {
    const crafted = `<?xml version="1.0"?><w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="${level}"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>`
    const { lines } = await importWord(
      `<w:p>${run('T')}</w:p>` + item('a', 1, level) + item('b', 1, level),
      crafted
    )
    expect(lines.join('\n')).not.toContain('\ue000')
    expect(lines.slice(-2).map((line) => line.trim())).toEqual(['- a', '- b'])
  })

  test('bounds a crafted level, and says so', async () => {
    const { lines, warnings } = await importWord(item('deep', 2, 1_000_000))
    expect(lines.length).toBeLessThan(80)
    expect(warnings.map((warning) => warning.message).join()).toContain('level')
  })
})

// Counts lookups, not time: each one costs mammoth the length of a link chain.
describe('the work to read Word numbering', () => {
  const el = (name: string, attributes: Record<string, string>, children: XmlElement[] = []) =>
    Object.assign(new xml.Element(name, attributes), { children })
  const level = (ilvl: string) => el('w:lvl', { 'w:ilvl': ilvl })
  const numOf = (numId: number, abstractId: number) =>
    el('w:num', { 'w:numId': `${numId}` }, [el('w:abstractNumId', { 'w:val': `${abstractId}` })])

  const lookups = (parts: XmlElement[]) => {
    let count = 0
    withListData(el('w:numbering', {}, parts), {
      findLevel: (_numId, ilvl) => {
        count += 1
        return { isOrdered: true, level: ilvl }
      },
      findLevelByParagraphStyleId: () => null
    })
    return count
  }
  const many = <T>(make: (index: number) => T) => Array.from({ length: 100 }, (_, i) => make(i))

  test('asks for the nine levels of a definition once, for all its lists', () => {
    const levelsOf = [
      ...Array.from({ length: 9 }, (_, i) => level(`${i}`)),
      ...many((i) => level(`0.${i + 1}`))
    ]
    const abstract = el('w:abstractNum', { 'w:abstractNumId': '1' }, levelsOf)
    expect(lookups([abstract, ...many((i) => numOf(i + 1, 1))])).toBe(9)
  })

  test('asks for no level of a definition that links to a list style', () => {
    const linked = many((i) =>
      el('w:abstractNum', { 'w:abstractNumId': `${i}` }, [
        el('w:numStyleLink', { 'w:val': `S${i + 1}` }),
        level('0')
      ])
    )
    expect(lookups([...linked, ...many((i) => numOf(i, i))])).toBe(0)
  })
})

describe('ODT export of lists', () => {
  const contentXml = async (content: Node[]) => {
    const zip = await JSZip.loadAsync(exportOdt({ type: 'doc', content } as TiptapDocJson, 'T'))
    return {
      body: await zip.file('content.xml')!.async('string'),
      styles: await zip.file('styles.xml')!.async('string')
    }
  }

  test('writes the start number of each numbered list, also a nested one', async () => {
    const { body } = await contentXml([
      ol(9, li(p('nine'), ol(3, li(p('three')))), li(p('ten'))),
      ol(1, li(p('one')))
    ])
    expect([...body.matchAll(/text:start-value="(\d+)"/g)].map((match) => match[1])).toEqual([
      '9',
      '3',
      '1'
    ])
  })

  test('gives letter and roman lists their own number format', async () => {
    const { body, styles } = await contentXml(['a', 'A', 'i', 'I'].map((t) => typed(t, li(p(t)))))
    const used = [...body.matchAll(/<text:list text:style-name="(\w+)"/g)].map((match) => match[1])
    const formatOf = (name: string) =>
      new RegExp(`style:name="${name}">.*?style:num-format="(\\w)"`).exec(styles)?.[1]
    expect(used.map(formatOf)).toEqual(['a', 'A', 'i', 'I'])
  })
})
