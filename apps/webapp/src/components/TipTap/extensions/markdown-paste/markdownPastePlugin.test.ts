import { SEMANTIC_HIGHLIGHT_HEX, SEMANTIC_TEXT_COLOR_HEX } from '@docs.plus/doc-diff/semanticColors'
import { HyperlinkBase } from '@docs.plus/extension-hyperlink'
import { HyperMultimediaKit } from '@docs.plus/extension-hypermultimedia'
import { InlineCode } from '@docs.plus/extension-inline-code'
import { Editor } from '@tiptap/core'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import { Markdown } from '@tiptap/markdown'
import { Slice } from '@tiptap/pm/model'
import StarterKit from '@tiptap/starter-kit'
import { sanitizeJsonContent } from '@utils/sanitizeContent'

import { LegacyLink } from '../../legacyLink'
import { Highlight } from '../highlight'
import { Subscript } from '../subscript'
import { Superscript } from '../superscript'
import { TextColor } from '../text-color'
import { TitleDocument } from '../title-document'
import { createSafeMarked } from './createSafeMarked'
import { MarkdownPaste } from './index'
import {
  looksLikeMarkdown,
  normalizeForTitleDocument,
  normalizeMarkdownJson
} from './markdownPastePlugin'

jest.mock('marked', () => {
  // Jest's CJS runtime rejects marked@17's ESM entry; load its UMD build instead.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require(
    path.join(path.dirname(require.resolve('marked/package.json')), 'lib/marked.umd.js')
  )
})

const createTestEditor = (options?: { content?: string | object; onContentError?: jest.Mock }) => {
  return new Editor({
    enableContentCheck: true,
    onContentError: options?.onContentError,
    content: options?.content ?? '<h1>Title</h1><p>Body</p>',
    extensions: [
      StarterKit.configure({ document: false, link: false }),
      LegacyLink,
      HyperlinkBase.configure({ linkOnPaste: false, autolink: false }),
      HyperMultimediaKit.configure({ Image: { inline: true } }),
      Table,
      TableRow,
      TableHeader,
      TableCell,
      TaskList,
      TaskItem.configure({ nested: true }),
      InlineCode.extend({ excludes: 'inlineCode code' }),
      Superscript,
      Subscript,
      TextColor,
      Highlight,
      TitleDocument,
      Markdown.configure({ marked: createSafeMarked() }),
      MarkdownPaste
    ]
  })
}

const dispatchPlainPaste = (editor: Editor, text: string) => {
  const clipboardData = {
    types: ['text/plain'],
    getData: (type: string) => (type === 'text/plain' ? text : '')
  } as unknown as DataTransfer

  const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent
  Object.defineProperty(event, 'clipboardData', { value: clipboardData })

  editor.view.someProp('handlePaste', (fn) => fn(editor.view, event, Slice.empty))
  return event
}

describe('looksLikeMarkdown', () => {
  it('detects GFM tables including indented, pipe-less outer borders, and CRLF', () => {
    expect(looksLikeMarkdown('| A | B |\n| --- | --- |\n| 1 | 2 |').matches).toContain('gfmTable')
    expect(looksLikeMarkdown('  | A | B |\n  | --- | --- |\n  | 1 | 2 |').matches).toContain(
      'gfmTable'
    )
    expect(looksLikeMarkdown('A | B\n--- | ---\n1 | 2').matches).toContain('gfmTable')
    expect(looksLikeMarkdown('  A | B\n  --- | ---\n  1 | 2').matches).toContain('gfmTable')
    expect(looksLikeMarkdown('| A |\n| --- |\n| 1 |').matches).toContain('gfmTable')
    expect(
      looksLikeMarkdown('| A | B |\r\n| :--- | ---: |\r\n| a | b |').score
    ).toBeGreaterThanOrEqual(6)
  })

  it('rejects non-table pipe lines and setext headings', () => {
    expect(looksLikeMarkdown('foo | bar\n   |   ').score).toBeLessThan(6)
    expect(looksLikeMarkdown('A | B\n---').matches).not.toContain('gfmTable')
    expect(looksLikeMarkdown('foo | bar\n=== | ===').matches).not.toContain('gfmTable')
  })

  it('rejects large whitespace, indented pipe-less lines, and unclosed brackets in linear time', () => {
    const samples = [
      ' '.repeat(100_000),
      (' '.repeat(25_000) + 'hello\n').repeat(4),
      'a|\n|---' + ' '.repeat(100_000) + 'x',
      '[a'.repeat(50_000),
      '![a'.repeat(50_000),
      '![a](b'.repeat(83_000),
      '![](b'.repeat(99_000),
      '[a](https://x'.repeat(38_000),
      '[a](https://en.wikipedia.org/wiki/Foo_('.repeat(10_000),
      '==' + 'a'.repeat(100_000),
      '==a\n'.repeat(30_000),
      '<mark data-color="unknown">'.repeat(2_500)
    ]

    for (const sample of samples) {
      const start = performance.now()
      const result = looksLikeMarkdown(sample)
      const elapsedMs = performance.now() - start

      expect(result.score).toBe(0)
      expect(result.matches).toEqual([])
      expect(elapsedMs).toBeLessThan(50)
    }
  })

  it('detects Wikipedia parenthesized URLs and badge-in-link Markdown', () => {
    expect(looksLikeMarkdown('[Foo](https://en.wikipedia.org/wiki/Foo_(bar))').matches).toContain(
      'inlineLink'
    )
    expect(looksLikeMarkdown('[![badge](badge.png)](https://example.com)').matches).toContain(
      'image'
    )
  })

  it('detects task lists and rejects blank task brackets', () => {
    expect(looksLikeMarkdown('- [ ] todo').matches).toContain('taskList')
    expect(looksLikeMarkdown('* [X] done').score).toBeGreaterThanOrEqual(6)
    expect(looksLikeMarkdown('  + [x] nested').matches).toContain('taskList')
    expect(looksLikeMarkdown('- [ ]   \nnext').matches).not.toContain('taskList')
  })

  it('detects multi-heading pastes while keeping lone heading and YAML below threshold', () => {
    const multi = looksLikeMarkdown('# Title\n\n## Section')
    expect(multi.matches).toContain('multiHeading')
    expect(multi.score).toBeGreaterThanOrEqual(6)

    expect(looksLikeMarkdown('## Not enough signal').score).toBeLessThan(6)
    expect(looksLikeMarkdown('#1\n#2').score).toBe(0)
    expect(looksLikeMarkdown('- name: web\n- name: db\n\n---\n\n- name: cache').score).toBeLessThan(
      6
    )
  })

  it('detects allowlisted semantic color tags immediately and ==highlight== at weight 2 without tripping on ===', () => {
    const tag = looksLikeMarkdown('<mark data-color="red">Blocked</mark>')
    expect(tag.matches).toContain('semanticColorTag')
    expect(tag.score).toBeGreaterThanOrEqual(6)

    const textTag = looksLikeMarkdown('<span data-text-color="blue">Info</span>')
    expect(textTag.matches).toContain('semanticColorTag')
    expect(textTag.score).toBeGreaterThanOrEqual(6)

    expect(looksLikeMarkdown('<span style="color:red">bad</span>').matches).not.toContain(
      'semanticColorTag'
    )
    expect(looksLikeMarkdown('<mark data-color="bad">x</mark>').matches).not.toContain(
      'semanticColorTag'
    )
    expect(looksLikeMarkdown('<mark data-color="red\'>x</mark>').matches).not.toContain(
      'semanticColorTag'
    )

    expect(looksLikeMarkdown('==important==').matches).toContain('highlight')
    expect(looksLikeMarkdown('==important==').score).toBe(2)
    expect(looksLikeMarkdown('a === b').matches).not.toContain('highlight')
    expect(looksLikeMarkdown('a == b').matches).not.toContain('highlight')
  })
})

describe('normalizeMarkdownJson and normalizeForTitleDocument', () => {
  let editor: Editor

  beforeEach(() => {
    editor = createTestEditor()
  })

  afterEach(() => {
    editor.destroy()
  })

  it('wraps stray inline images into paragraphs so schema check passes', () => {
    const raw = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
        { type: 'image', attrs: { src: 'https://example.com/a.png', alt: 'Alt' } }
      ]
    }

    const normalized = normalizeMarkdownJson(raw, editor.schema, { fullDoc: true })
    expect(normalized.content?.[1].type).toBe('paragraph')
    expect(() => editor.schema.nodeFromJSON(normalized).check()).not.toThrow()
  })

  it('unwraps block media out of paragraphs and keeps listItem paragraph-first invariant', () => {
    const raw = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'youtube', attrs: { src: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } }
          ]
        },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [
                    {
                      type: 'youtube',
                      attrs: { src: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }
                    }
                  ]
                }
              ]
            }
          ]
        }
      ]
    }

    const normalized = normalizeMarkdownJson(raw, editor.schema, { fullDoc: true })
    expect(normalized.content?.[1].type).toBe('youtube')
    const listItem = normalized.content?.[2].content?.[0]
    expect(listItem?.content?.[0].type).toBe('paragraph')
    expect(listItem?.content?.[1].type).toBe('youtube')
    expect(() => editor.schema.nodeFromJSON(normalized).check()).not.toThrow()
  })

  it('normalizes TitleDocument headings, paragraphs, block-first docs, image-only docs, and empty docs', () => {
    const h2First = normalizeForTitleDocument({
      type: 'doc',
      content: [
        { type: 'paragraph' },
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Sub' }] }
      ]
    })
    expect(h2First.content?.[0]).toMatchObject({ type: 'heading', attrs: { level: 1 } })

    const paraFirst = normalizeForTitleDocument({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Intro' }] }]
    })
    expect(paraFirst.content?.[0]).toMatchObject({
      type: 'heading',
      attrs: { level: 1 },
      content: [{ type: 'text', text: 'Intro' }]
    })

    const codeFirst = normalizeForTitleDocument({
      type: 'doc',
      content: [{ type: 'codeBlock', content: [{ type: 'text', text: 'const x = 1' }] }]
    })
    expect(codeFirst.content?.[0]).toEqual({ type: 'heading', attrs: { level: 1 } })
    expect(codeFirst.content?.[1].type).toBe('codeBlock')

    const imageOnly = normalizeForTitleDocument({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'image', attrs: { src: 'https://example.com/a.png' } }]
        }
      ]
    })
    expect(imageOnly.content?.[0]).toEqual({ type: 'heading', attrs: { level: 1 } })
    expect(imageOnly.content?.[1].type).toBe('paragraph')

    const empty = normalizeForTitleDocument({ type: 'doc', content: [] })
    expect(empty.content).toEqual([{ type: 'heading', attrs: { level: 1 } }])
  })

  it('strips unsafe hyperlink marks and preserves safe data:image media src', () => {
    const cleaned = sanitizeJsonContent({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'xss',
              marks: [{ type: 'hyperlink', attrs: { href: 'javascript:alert(1)' } }]
            },
            {
              type: 'image',
              attrs: { src: 'data:image/png;base64,abc123' }
            },
            {
              type: 'image',
              attrs: { src: 'data:image/svg+xml;base64,PHN2Zy8+' }
            }
          ]
        }
      ]
    })
    const paragraphContent = cleaned.content?.[0].content
    expect(paragraphContent?.[0].marks).toBeUndefined()
    expect(paragraphContent?.[1].attrs?.src).toBe('data:image/png;base64,abc123')
    expect(paragraphContent?.[2].attrs?.src).toBeUndefined()
  })
})

describe('MarkdownPaste integration with enableContentCheck and LegacyLink', () => {
  it('parses Markdown links to hyperlink marks and keeps legacy link marks valid without content errors', () => {
    const onContentError = jest.fn()
    const editor = createTestEditor({
      onContentError,
      content: {
        type: 'doc',
        content: [
          { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'Stored',
                marks: [{ type: 'link', attrs: { href: 'https://legacy.example.com' } }]
              }
            ]
          }
        ]
      }
    })

    expect(onContentError).not.toHaveBeenCalled()
    expect(editor.getMarkdown()).toContain('[Stored](https://legacy.example.com)')

    editor.commands.selectAll()
    dispatchPlainPaste(
      editor,
      '# New Title\n\nVisit [Example](https://example.com).\n\n![Img](https://example.com/a.png)'
    )

    expect(onContentError).not.toHaveBeenCalled()
    const markNames: string[] = []
    editor.state.doc.descendants((node) => {
      node.marks.forEach((mark) => markNames.push(mark.type.name))
    })
    expect(markNames).toContain('hyperlink')
    expect(markNames).not.toContain('link')
    expect(() => editor.state.doc.check()).not.toThrow()

    editor.commands.selectAll()
    dispatchPlainPaste(editor, '```js\nconst a = 1\n```')
    expect(onContentError).not.toHaveBeenCalled()
    expect(editor.state.doc.firstChild?.type.name).toBe('heading')
    expect(() => editor.state.doc.check()).not.toThrow()

    editor.destroy()
  })

  it('parses semantic colors, highlights, sup/sub, nested combos, and standalone colored tags while failing closed on hostile HTML', () => {
    const onContentError = jest.fn()
    const editor = createTestEditor({ onContentError })

    const collectTextMarks = () => {
      const spans: Array<{ text: string; marks: Array<{ type: string; color?: unknown }> }> = []
      editor.state.doc.descendants((node) => {
        if (node.isText) {
          spans.push({
            text: node.text ?? '',
            marks: node.marks.map((m) =>
              m.attrs?.color !== undefined
                ? { type: m.type.name, color: m.attrs.color }
                : { type: m.type.name }
            )
          })
        }
      })
      return spans
    }

    try {
      // 1. Rich Markdown block with ==default==, <mark data-color>, <span data-text-color>, <sub>, <sup>, and nested combo
      editor.commands.selectAll()
      dispatchPlainPaste(
        editor,
        [
          '# Status',
          '',
          '==default== <mark data-color="red">red</mark> <span data-text-color="blue">blue</span> H<sub>2</sub>O x<sup>2</sup> <sup>`x`</sup> <sub>`y`</sub> <https://docs.plus> <span data-text-color="purple"><mark data-color="yellow">**combo**</mark></span>'
        ].join('\n')
      )

      expect(onContentError).not.toHaveBeenCalled()
      expect(() => editor.state.doc.check()).not.toThrow()

      const spans = collectTextMarks()
      expect(spans).toContainEqual({
        text: 'default',
        marks: [{ type: 'highlight', color: null }]
      })
      expect(spans).toContainEqual({
        text: 'red',
        marks: [{ type: 'highlight', color: 'red' }]
      })
      expect(spans).toContainEqual({
        text: 'blue',
        marks: [{ type: 'textStyle', color: 'blue' }]
      })
      expect(spans).toContainEqual({
        text: '2',
        marks: [{ type: 'subscript' }]
      })
      expect(spans).toContainEqual({
        text: '2',
        marks: [{ type: 'superscript' }]
      })
      expect(spans.find((s) => s.text === 'https://docs.plus')?.marks).toContainEqual({
        type: 'hyperlink'
      })

      const comboSpan = spans.find((s) => s.text === 'combo')
      expect(comboSpan?.marks).toEqual(
        expect.arrayContaining([
          { type: 'textStyle', color: 'purple' },
          { type: 'highlight', color: 'yellow' },
          { type: 'bold' }
        ])
      )

      // Client `getMarkdown()` round-trips in lockstep with server `markdownExport.ts`
      // including `sup`/`sub` strictly nesting outside `InlineCode`.
      const exported = editor.getMarkdown()
      expect(exported).toContain('==default==')
      expect(exported).toContain('<mark data-color="red">red</mark>')
      expect(exported).toContain('<span data-text-color="blue">blue</span>')
      expect(exported).toContain('H<sub>2</sub>O')
      expect(exported).toContain('x<sup>2</sup>')
      expect(exported).toContain('<sup>`x`</sup>')
      expect(exported).toContain('<sub>`y`</sub>')
      expect(exported).toContain(
        '<span data-text-color="purple"><mark data-color="yellow">**combo**</mark></span>'
      )

      // 2. Single standalone semantic color line pastes directly into real highlight mark
      editor.commands.setContent('<h1>Title</h1><p></p>')
      const paraPos = editor.state.doc.child(0).nodeSize + 1
      editor.commands.setTextSelection(paraPos)
      const standaloneEvent = dispatchPlainPaste(editor, '<mark data-color="red">Blocked</mark>')
      expect(standaloneEvent.defaultPrevented).toBe(true)
      expect(onContentError).not.toHaveBeenCalled()
      expect(collectTextMarks()).toContainEqual({
        text: 'Blocked',
        marks: [{ type: 'highlight', color: 'red' }]
      })

      // 3. Adversarial inline HTML and CommonMark Type 6 & 7 HTML blocks fail closed with zero marks
      //    (including real semantic palette hexes, uppercase tags, quoted `<`, and extra attributes).
      editor.commands.selectAll()
      const unsafeEvent = dispatchPlainPaste(
        editor,
        [
          '# Safe',
          '',
          '## Details',
          '',
          `<span style="color:red">bad</span> <span style="color:${SEMANTIC_TEXT_COLOR_HEX.red}">hex</span> <mark data-color="bad">x</mark> <MARK data-color="red">upper</MARK> <mark data-color="red" onclick="alert(1)">y</mark> <mark data-color="red" title="a<b">q</mark> <sup onclick="alert(1)">z</sup>`,
          '',
          `<span style="color:${SEMANTIC_TEXT_COLOR_HEX.red}">\ninjected\n</span>`,
          '',
          `<div><mark style="background-color:${SEMANTIC_HIGHLIGHT_HEX.red}">x</mark></div>`,
          '',
          '<mark data-color="red" onclick="alert(1)">\ninjected\n</mark>',
          '',
          '<sup onclick="alert(1)">\nx\n</sup>'
        ].join('\n')
      )
      expect(unsafeEvent.defaultPrevented).toBe(true)
      expect(onContentError).not.toHaveBeenCalled()
      expect(() => editor.state.doc.check()).not.toThrow()
      expect(editor.state.doc.firstChild?.textContent).toBe('Safe')

      const unsafeMarks = collectTextMarks().flatMap((s) => s.marks.map((m) => m.type))
      expect(unsafeMarks).not.toContain('textStyle')
      expect(unsafeMarks).not.toContain('highlight')
      expect(unsafeMarks).not.toContain('superscript')
      expect(unsafeMarks).not.toContain('subscript')

      // 4. Unclosed tails, 12,000-tag floods, and deep alternating <sup><sub> stay fast & linear
      const t0 = performance.now()
      const tailMark = editor.markdown?.parse(`# T\n\n## S\n\n<mark ${'a'.repeat(60)}`)
      const tailSpan = editor.markdown?.parse(`# T\n\n## S\n\n<span ${'a'.repeat(60)}`)
      const supFlood = editor.markdown?.parse('<sup>'.repeat(12_000))
      const deepJson = editor.markdown?.parse(
        `${'<sup><sub>'.repeat(200)}deep${'</sub></sup>'.repeat(200)}`
      )
      // A CI runner is several times slower than a laptop. A quadratic parse takes over 30 s.
      expect(performance.now() - t0).toBeLessThan(1000)
      expect(tailMark).toBeDefined()
      expect(tailSpan).toBeDefined()
      expect(supFlood).toBeDefined()
      expect(deepJson).toBeDefined()
    } finally {
      editor.destroy()
    }
  })
})
