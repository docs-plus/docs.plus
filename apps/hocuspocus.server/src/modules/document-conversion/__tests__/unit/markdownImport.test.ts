import { describe, expect, test } from 'bun:test'
import { parseIndentedBlocks } from '@tiptap/core'

import { exportMarkdown } from '../../domain/markdownExport'
import {
  importMarkdown,
  MarkdownTooDeepError,
  MAX_MARKDOWN_NESTING,
  parseMarkdown,
  wrapStrayInlineNodes
} from '../../domain/markdownImport'

const types = (content: Record<string, unknown>[]) => content.map((node) => node.type)

const firstBlock = (markdown: string) => parseMarkdown(markdown).content[0] as Record<string, any>

const firstText = (markdown: string) => firstBlock(markdown).content[0] as Record<string, any>

// #335: StarterKit's `link` claimed the token while it came first, and the pad
// cannot preview or edit a `link` mark.
// Deeper than the limit by indentation, with one marker.
const DEEP_CODE_LINE = `${' '.repeat(80)}> hi`

describe('parseMarkdown', () => {
  test('puts a Markdown link on the hyperlink mark', () => {
    const text = firstText('[Budget](https://example.test/p?id=a)')

    expect(text.marks).toHaveLength(1)
    expect(text.marks[0].type).toBe('hyperlink')
    expect(text.marks[0].attrs.href).toBe('https://example.test/p?id=a')
  })

  test('keeps bold next to the hyperlink mark', () => {
    const text = firstText('**[bold](https://a.test)**')

    expect(text.marks.map((mark: Record<string, unknown>) => mark.type).sort()).toEqual([
      'bold',
      'hyperlink'
    ])
  })

  // #721: at its editor priority the code mark nests outside bold, so export
  // wrote `**` inside the backticks and the next import read literal asterisks.
  test('round-trips bold, italic and stored `code` marks on inline code', () => {
    const markdown = '- **`hovercard`** takes *`x`* and ~~`y`~~'

    expect(exportMarkdown(parseMarkdown(markdown))).toBe(markdown)
    expect(
      exportMarkdown({
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'old', marks: [{ type: 'code' }] }] }
        ]
      })
    ).toBe('`old`')
  })

  test('still turns a bare media URL on its own line into media', () => {
    const paragraph = firstBlock('https://example.test/pic.png')

    expect(paragraph.content[0].type).toBe('image')
    expect(paragraph.content[0].attrs.src).toBe('https://example.test/pic.png')
  })

  test('parses and round-trips semantic mark/span tags, ==highlight==, sup/sub, code spans, and links', () => {
    const md =
      '<span data-text-color="red">alert</span> ==plain== <mark data-color="green">ok</mark> E=mc<sup>2</sup> H<sub>2</sub>O <mark data-color="blue">code `</mark>`</mark> [<mark data-color="yellow">link</mark>](https://a.test)'
    const doc = parseMarkdown(md)
    expect(exportMarkdown(doc)).toBe(md)

    const reversedLink = '<mark data-color="yellow">[link](https://a.test)</mark>'
    const reversedNode = firstText(reversedLink)
    expect(reversedNode.marks.map((m: Record<string, unknown>) => m.type).sort()).toEqual([
      'highlight',
      'hyperlink'
    ])
    expect(exportMarkdown(parseMarkdown(reversedLink))).toBe(
      '[<mark data-color="yellow">link</mark>](https://a.test)'
    )
  })

  test('fails closed on disallowed inline HTML and bounds 64 KiB unclosed floods and deep sup/sub nesting', () => {
    const unsafe = firstBlock(
      '<span style="color:red">a</span> <mark data-color="bad">b</mark> <mark data-color="red" onclick="alert(1)">c</mark> <script>x</script>'
    )
    for (const child of unsafe.content as Array<Record<string, unknown>>) {
      expect(child.marks ?? []).toEqual([])
    }

    const flood = '<mark data-color="red">'.repeat(2800)
    const t0 = performance.now()
    const floodDoc = parseMarkdown(flood)
    expect(performance.now() - t0).toBeLessThan(500)
    expect(floodDoc.content.length).toBeGreaterThan(0)

    const alternating = `${'<sup><sub>'.repeat(200)}deep${'</sub></sup>'.repeat(200)}`
    const t1 = performance.now()
    const altDoc = parseMarkdown(alternating)
    expect(performance.now() - t1).toBeLessThan(250)
    expect(altDoc.content.length).toBeGreaterThan(0)

    // 20 alternating pairs = 40 nested tags (same-tag depth 20 <= 32, so only cross-tag
    // `withInlineTagDepth` stops recursion at 32 and leaves inner 8 tags as literal text).
    const crossTag40 = `${'<sup><sub>'.repeat(20)}deep${'</sub></sup>'.repeat(20)}`
    const crossTagPara = firstBlock(crossTag40)
    const crossTagText = (crossTagPara.content as Array<{ text?: string }>)
      .map((n) => n.text ?? '')
      .join('')
    expect(crossTagText).toContain('<sup><sub>')
    expect(crossTagText).toContain('deep')
    expect(crossTagText).toContain('</sub></sup>')
  })

  test('parses 60 KB unclosed short-tag floods linearly, keeps multi-line/mixed allowlisted marks, and preserves autolinks', () => {
    // 60 KB unclosed <sup> and <a> floods stay strictly linear (no O(N^2) HTML lookahead)
    for (const payload of ['<sup>'.repeat(12_000), '<a>'.repeat(20_000)]) {
      const t0 = performance.now()
      const doc = parseMarkdown(payload)
      expect(performance.now() - t0).toBeLessThan(500)
      const para = doc.content[0] as { content?: Array<{ marks?: unknown[] }> }
      for (const child of para.content ?? []) {
        expect(child.marks ?? []).toEqual([])
      }
    }

    // Multi-line allowlisted tag parses into a real highlight mark (client/server parity)
    const multiLine = firstBlock('<mark data-color="red">\nline1\nline2\n</mark>')
    const multiLineMarks = (
      multiLine.content as Array<{ marks?: Array<Record<string, unknown>> }>
    ).flatMap((n) => n.marks ?? [])
    expect(multiLineMarks).toContainEqual({ type: 'highlight', attrs: { color: 'red' } })

    // Allowlisted mark + Markdown inside disallowed tag survive while disallowed tags stay literal
    const mixed = firstBlock(
      '<span style="color:red">bad <mark data-color="yellow">good</mark> **bold**</span>'
    )
    const mixedChildren = mixed.content as Array<{
      text?: string
      marks?: Array<{ type: string; attrs?: Record<string, unknown> }>
    }>
    const combinedText = mixedChildren.map((n) => n.text ?? '').join('')
    expect(combinedText).toContain('<span style="color:red">')
    expect(combinedText).toContain('</span>')
    expect(
      mixedChildren.some(
        (n) =>
          n.text === 'good' &&
          n.marks?.some((m) => m.type === 'highlight' && m.attrs?.color === 'yellow')
      )
    ).toBe(true)
    expect(
      mixedChildren.some((n) => n.text === 'bold' && n.marks?.some((m) => m.type === 'bold'))
    ).toBe(true)
    expect(mixedChildren.some((n) => n.marks?.some((m) => m.type === 'textStyle'))).toBe(false)

    // Autolinks stay intact via marked's `autolink` tokenizer
    const autoLink = firstText('<https://docs.plus>')
    expect(autoLink.marks).toEqual([
      expect.objectContaining({
        type: 'hyperlink',
        attrs: expect.objectContaining({ href: 'https://docs.plus' })
      })
    ])
  })

  test('keeps allowlisted inline-tag lines in fence-parity lockstep with nesting guard', () => {
    const allowlistedPrefixes = [
      '<sup>',
      '<sub>',
      '<mark data-color="red">',
      '<span data-text-color="blue">'
    ]

    for (const tag of allowlistedPrefixes) {
      // Bypass attempt: allowlisted line does not open a Type 7 HTML block, so the first
      // fence opens, the second closes, and deep blockquotes after it must throw.
      expect(() => parseMarkdown(`${tag}\n\`\`\`\n\n\`\`\`\n${'> '.repeat(40)}hi`)).toThrow(
        MarkdownTooDeepError
      )
      expect(() => parseMarkdown(`${tag}\n\`\`\`\n\n\`\`\`\n${'> '.repeat(5000)}hi`)).toThrow(
        MarkdownTooDeepError
      )

      // Inverse valid fenced code: deep markers inside the fence after an allowlisted line
      // stay inside a codeBlock and must not throw.
      const valid = parseMarkdown(`${tag}\n\`\`\`\n\n${DEEP_CODE_LINE}\n\`\`\``)
      expect(types(valid.content)).toEqual(['paragraph', 'codeBlock'])
    }
  })
})

describe('importMarkdown', () => {
  // `marked` emits a lone image as a root node. `image` is inline, so the result
  // used to fail `PATCH /content` with "Invalid content for node doc", and the
  // two documented routes did not compose.
  test('wraps a root-level image so the content PATCH accepts the result', () => {
    const { content } = importMarkdown(
      '# Probe\n\nA paragraph.\n\n![alt text](https://example.test/pic.png)\n',
      'Fallback'
    )

    expect(types(content.content)).toEqual(['heading', 'paragraph', 'paragraph'])

    const wrapper = content.content[2] as Record<string, any>
    expect(wrapper.content[0].type).toBe('image')
    expect(wrapper.content[0].attrs.src).toBe('https://example.test/pic.png')
  })

  test('leaves block nodes at the root untouched', () => {
    const { content } = importMarkdown('# Probe\n\nOne.\n\n> Quoted.\n\n- item\n', 'Fallback')

    expect(types(content.content)).toEqual(['heading', 'paragraph', 'blockquote', 'bulletList'])
  })

  // `blockquote` takes blocks, so a quoted lone image hit the same 422 one level
  // down: "Invalid content for node blockquote: <image>".
  test('wraps an inline node inside a block container, not only at the root', () => {
    const { content } = importMarkdown(
      '# Probe\n\n> ![alt text](https://example.test/pic.png)\n',
      'Fallback'
    )

    const quote = content.content[1] as Record<string, any>
    expect(quote.type).toBe('blockquote')
    expect(types(quote.content)).toEqual(['paragraph'])
    expect(quote.content[0].content[0].type).toBe('image')
  })

  test('leaves a paragraph’s own inline children alone', () => {
    const { content } = importMarkdown(
      '# Probe\n\nText ![alt](https://example.test/p.png) more\n',
      'Fallback'
    )

    const para = content.content[1] as Record<string, any>
    expect(para.type).toBe('paragraph')
    expect(types(para.content)).toEqual(['text', 'image', 'text'])
  })
})

describe('parseMarkdown — nesting guard', () => {
  test('rejects deep blockquotes and lists past MAX_MARKDOWN_NESTING without RangeError', () => {
    const over = MAX_MARKDOWN_NESTING + 1
    const cases = [
      `${'> '.repeat(over)}hi`,
      `${'> '.repeat(5000)}hi`,
      `${'>'.repeat(over)}hi`,
      `${'- '.repeat(over)}hi`,
      `${'* '.repeat(over)}hi`,
      `${'+ '.repeat(over)}hi`,
      `${'123. '.repeat(over)}hi`,
      `${'42) '.repeat(over)}hi`,
      `${'  '.repeat(over)}- hi`,
      `${'\t'.repeat(17)}- hi`,
      `${'\t'.repeat(17)}hi`,
      Array.from({ length: over }, (_, i) => `${'  '.repeat(i)}- item`).join('\n'),
      Array.from({ length: over }, (_, i) => `${'  '.repeat(i)}-`).join('\n'),
      `${'> - '.repeat(17)}hi`,
      Array.from({ length: over }, (_, i) => `${'> '.repeat(i)}- a`).join('\n')
    ]
    for (const markdown of cases) {
      expect(() => parseMarkdown(markdown)).toThrow(MarkdownTooDeepError)
    }
  })

  test('accepts nesting up to MAX_MARKDOWN_NESTING including deep inline images', () => {
    const atLimit = [
      `${'> '.repeat(MAX_MARKDOWN_NESTING)}hi`,
      `${'- '.repeat(MAX_MARKDOWN_NESTING)}hi`,
      `${'-\t'.repeat(MAX_MARKDOWN_NESTING)}hi`,
      `${'100. '.repeat(MAX_MARKDOWN_NESTING)}hi`,
      Array.from({ length: MAX_MARKDOWN_NESTING }, (_, i) => `${'  '.repeat(i)}- item`).join('\n'),
      `${'> '.repeat(MAX_MARKDOWN_NESTING)}![alt](https://example.test/p.png)`
    ]
    for (const markdown of atLimit) {
      expect(() => parseMarkdown(markdown)).not.toThrow()
    }
  })

  test('exempts deep indentation inside backtick and tilde fenced code blocks', () => {
    const deep = DEEP_CODE_LINE
    const fenced = [
      `\`\`\`mermaid\n${deep}\n\`\`\``,
      `~~~\n${'- '.repeat(200)}hi\n~~~`,
      `\`\`\`\`\n\`\`\`\n${deep}\n\`\`\`\`\n`,
      `\`\`\`\n${deep}`,
      `  \`\`\`\n${deep}\n  \`\`\``,
      `\`\`\`\n\`\`\`js\n${deep}\n\`\`\``,
      `- a\n  \`\`\`\n  ${deep}\n  \`\`\``,
      `- a\n  \`\`\`\n      \`\`\`\n  ${deep}\n  \`\`\``,
      `- a\n  \`\`\`\n  \t\`\`\`\n  ${deep}\n  \`\`\``,
      `\`\`\`\r${deep}\r\`\`\``,
      `\`\`\`\r\n${deep}\r\n\`\`\``,
      `1. **Step**\n\n   \`\`\`bash\n   ${deep}\n   \`\`\``,
      `<pre>ok</pre>\n\`\`\`\n${deep}\n\`\`\``,
      `<div>ok</div>\n\n\`\`\`\n${deep}\n\`\`\``,
      `<https://example.test>\n\`\`\`\n${deep}\n\`\`\``,
      `[ref]: https://example.test "title"\n\`\`\`\n${deep}\n\`\`\``,
      `[NOTE]\n\`\`\`\n${deep}\n\`\`\``,
      `- a\n  \`\`\`\n0-indent\n  \`\`\`\n\n\`\`\`\necho ok\n\`\`\``,
      `- [ ] a\n\n  \`\`\`\n  ${deep}\n  \`\`\``,
      `para\n<custom-tag>\n\`\`\`\n${deep}\n\`\`\``,
      `para\n[ref]: https://example.test\n\`\`\`\n${deep}\n\`\`\``,
      `[a]: https://example.test "title" extra\n\`\`\`\n${deep}\n\`\`\``,
      `> quote\n\`\`\`\n${deep}\n\`\`\``,
      `> 1. a\n\n\`\`\`sql\n${deep}\n\`\`\``,
      `<?xml version="1.0"?> text\n\`\`\`\n${deep}\n\`\`\``,
      `<precustom>\n\`\`\`\n${deep}\n\`\`\``,
      `1. a\n\n x\n\`\`\`\n${deep}\n\`\`\``,
      `| a | b |\n| --- | --- |\n\t \n\`\`\`\n${deep}\n\`\`\``,
      `> - a\n>\t\tcode\n\`\`\`\n${deep}\n\`\`\``,
      `| \`a|b\` | c |\n| --- | --- |\n| 1 | 2 |\n\n\`\`\`\n${deep}\n\`\`\``,
      `| \`a|b\` | c |\n| --- | --- |\n| 1 | 2 |\n\`\`\`\n${'> '.repeat(10)}hi\n\`\`\``,
      `  x\n2. a\n--- | ---\n  \`\`\`\n  ${deep}\n  \`\`\``,
      `| \` \`\` \`\`\` \`\`\`\` \`\`\`\`\` \`\`\`\`\`\` \`a|b\` \`c|d\` \`e|f\` | x |\n| --- | --- |\n\n\`\`\`\n${deep}\n\`\`\``,
      `x- [ ] a\n\n\`\`\`\n${deep}\n\`\`\``,
      `    - a\n\n\`\`\`\n${deep}\n\`\`\``,
      `- a\n<precustom>\n\n\`\`\`\n${deep}\n\`\`\``
    ]
    for (const markdown of fenced) {
      expect(() => parseMarkdown(markdown)).not.toThrow()
    }
  })

  test('refuses a long chain of quote markers wherever it sits on a line', () => {
    const over = MAX_MARKDOWN_NESTING + 1
    const chains = ['> '.repeat(over), '>'.repeat(over), '> - '.repeat(over), '> a. '.repeat(over)]
    for (const chain of chains) {
      for (const markdown of [`a. ${chain}hi`, `**${chain}hi`, `\`\`\`\n${chain}hi\n\`\`\``]) {
        expect(() => parseMarkdown(markdown)).toThrow(MarkdownTooDeepError)
      }
    }
    const atLimit = `\`\`\`\n${'> '.repeat(MAX_MARKDOWN_NESTING)}hi\n\`\`\``
    expect(() => parseMarkdown(atLimit)).not.toThrow()
  })

  test('rejects fence bypasses (4-space indent, backtick info string, > fence, list breakout)', () => {
    const bypasses = [
      `    \`\`\`\n${'> '.repeat(500)}hi`,
      `\`\`\`a\`b\n${'> '.repeat(500)}hi`,
      `> \`\`\`\n${'- '.repeat(500)}hi`,
      `- a\n  \`\`\`\n${'> '.repeat(5000)}hi`,
      `- a\n  \`\`\`\n\n${'> '.repeat(5000)}hi`
    ]
    for (const markdown of bypasses) {
      expect(() => parseMarkdown(markdown)).toThrow(MarkdownTooDeepError)
    }
  })

  test('rejects bare CR (\\r) line-break bypasses without RangeError', () => {
    const deep = `${'> '.repeat(5000)}hi`
    const cases = [
      `hi\r${deep}`,
      `\`\`\`\r\`\`\`\r${deep}`,
      `~~~\r~~~\r${deep}`,
      `- a\r  \`\`\`\r    \`\`\`\r  ${deep}`
    ]
    for (const markdown of cases) {
      expect(() => parseMarkdown(markdown)).toThrow(MarkdownTooDeepError)
    }
  })

  test('rejects list-indented closing fence bypasses (4-space, 5-space, tab, and lower-indent close)', () => {
    const deep = `${'> '.repeat(5000)}hi`
    const cases = [
      `- a\n  \`\`\`\n    \`\`\`\n  ${deep}`,
      `- a\n  \`\`\`\n     \`\`\`\n  ${deep}`,
      `- a\n  \`\`\`\n\t\`\`\`\n  ${deep}`,
      `- a\n  \`\`\`\n \t\`\`\`\n  ${deep}`,
      `- a\n  ~~~\n    ~~~\n  ${deep}`,
      `- a\n  ~~~\n     ~~~\n  ${deep}`,
      `- a\n  ~~~\n\t~~~\n  ${deep}`,
      `1. a\n   \`\`\`\n     \`\`\`\n   ${deep}`,
      `1. a\n   \`\`\`\n\t\`\`\`\n   ${deep}`,
      `1. a\n   \`\`\`\n  \`\`\`\n   ${deep}`,
      `- a\n   \`\`\`\n  \`\`\`\n  ${deep}`
    ]
    for (const markdown of cases) {
      expect(() => parseMarkdown(markdown)).toThrow(MarkdownTooDeepError)
    }
  })

  test('rejects lazy-continuation and empty EOL list-marker fence bypasses without RangeError', () => {
    const deep = `${'> '.repeat(5000)}hi`
    const cases = [
      `- a\nlazy\n  \`\`\`\n    \`\`\`\n  ${deep}`,
      `- a\nlazy\n  \`\`\`\n     \`\`\`\n  ${deep}`,
      `- a\nlazy\n  \`\`\`\n\t\`\`\`\n  ${deep}`,
      `1. a\nlazy\n   \`\`\`\n     \`\`\`\n   ${deep}`,
      `* a\n  b\nlazy\n  \`\`\`\n    \`\`\`\n  ${deep}`,
      `- a\nlazy\n  ~~~\n    ~~~\n  ${deep}`,
      `- a\r\nlazy\r\n  \`\`\`\r\n    \`\`\`\r\n  ${deep}`,
      `-\n  \`\`\`\n    \`\`\`\n  ${deep}`,
      `*\n  \`\`\`\n    \`\`\`\n  ${deep}`,
      `+\n  \`\`\`\n    \`\`\`\n  ${deep}`,
      `-\n  \`\`\`\n\t\`\`\`\n  ${deep}`,
      `1.\n   \`\`\`\n     \`\`\`\n   ${deep}`,
      `1)\n   \`\`\`\n     \`\`\`\n   ${deep}`,
      ` -\n   \`\`\`\n     \`\`\`\n   ${deep}`,
      `-\r  \`\`\`\r    \`\`\`\r  ${deep}`
    ]
    for (const markdown of cases) {
      expect(() => parseMarkdown(markdown)).toThrow(MarkdownTooDeepError)
    }
  })

  test('rejects parity-flip, mixed-char, trailing-tab, and list-exit fence bypasses without RangeError', () => {
    const deep = `${'> '.repeat(5000)}hi`
    const cases = [
      `- a\n  \`\`\`\n\`\`\`\n  \`\`\`\n${deep}`,
      `- a\n  \`\`\`\n \`\`\`\n  \`\`\`\n${deep}`,
      `- a\n  ~~~\n ~~~\n  ~~~\n${deep}`,
      `1. a\n   \`\`\`\n  \`\`\`\n   \`\`\`\n     \`\`\`\n   ${deep}`,
      `1. a\n   \`\`\`\n  \`\`\`js\n     \`\`\`\n   ${deep}`,
      `1. a\n   \`\`\`\n  foo\n  \`\`\`\n  ${deep}`,
      `- a\n\n  \`\`\`\n    \`\`\`\n  ${deep}`,
      `\`\`\`\nhello\n\`\`\`~~~\n${deep}`,
      `~~~\nhello\n~~~\`\`\`\n${deep}`,
      `\`\`\`\nhello\n\`\`\`\t\n\`\`\`\n${deep}`,
      `  - a\n   \`\`\`\n      \`\`\`\n   \`\`\`\n   ${deep}`,
      `-   a\n   \`\`\`\n      \`\`\`\n   \`\`\`\n   ${deep}`,
      `- a\n  \`\`\`\n\`\`\`\n  \`\`\`\n  ${deep}`,
      `- a\n  \`\`\`\n \`\`\`\n  \`\`\`\n  ${deep}`,
      `1. a\n   \`\`\`\n\`\`\`\n   \`\`\`\n   ${deep}`,
      `- [ ] a\n  \`\`\`\n\`\`\`\n  \`\`\`\n  ${deep}`,
      `- a\n\n\tx\n  \`\`\`\n    \`\`\`\n  ${deep}`
    ]
    for (const markdown of cases) {
      expect(() => parseMarkdown(markdown)).toThrow(MarkdownTooDeepError)
    }
  })

  test('rejects bullet-list inline HTML and link-definition fence bypasses without RangeError', () => {
    const deep = `${'> '.repeat(5000)}hi`
    const cases = [
      `- <div>\n  \`\`\`\n\n  ${deep}`,
      `* <pre>\n  \`\`\`\n  </pre>\n  ${deep}`,
      `+ <!--\n  \`\`\`\n  -->\n  ${deep}`,
      `- [a]: https://example.test "\n  \`\`\`\n  "\n  ${deep}`,
      `- [a\n  \`\`\`\n  ]: https://example.test\n  ${deep}`,
      `- [a]:\n  \`\`\`\n\n  ${deep}`
    ]
    for (const markdown of cases) {
      expect(() => parseMarkdown(markdown)).toThrow(MarkdownTooDeepError)
    }
  })

  test('rejects HTML block and multiline link-definition fence bypasses without RangeError', () => {
    const deep = `${'> '.repeat(5000)}hi`
    const cases = [
      `<pre>\n\`\`\`\n</pre>\n${deep}`,
      `<script>\n\`\`\`\n</script>\n${deep}`,
      `<!--\n\`\`\`\n-->\n${deep}`,
      `<?\n\`\`\`\n?>\n${deep}`,
      `<!DOCTYPE\n\`\`\`\n>\n${deep}`,
      `<!doctype\n\`\`\`\n>\n${deep}`,
      `<![CDATA[\n\`\`\`\n]]>\n${deep}`,
      `<![cdata[\n\`\`\`\n]]>\n${deep}`,
      `<div>hello</div>\n\`\`\`\n\n${deep}`,
      `<custom-widget a="1">\n\`\`\`\n\n${deep}`,
      `</custom-widget>\n\`\`\`\n\n${deep}`,
      `[a\n\`\`\`\n]: https://example.test\n${deep}`,
      `[a\\\n\`\`\`\n]: https://example.test\n${deep}`,
      `[a]:\n  \`\`\`\n\n${deep}`,
      `[a]: https://example.test "\n\`\`\`\n"\n${deep}`,
      `[a]: https://example.test '\n\`\`\`\n'\n${deep}`,
      `[a]: https://example.test (\n\`\`\`\n)\n${deep}`,
      `para\n<custom-tag>\n\`\`\`\n\n\`\`\`\n${deep}`,
      `para\n</custom-tag>\n\`\`\`\n\n\`\`\`\n${deep}`,
      `para\n<?\n\`\`\`\n?>\n\`\`\`\n${deep}`,
      `para\n<!DOCTYPE\n\`\`\`\n>\n\`\`\`\n${deep}`,
      `para\n<![CDATA[\n\`\`\`\n]]>\n\`\`\`\n${deep}`,
      `para\n <div>\n\`\`\`\n\n\`\`\`\n${deep}`,
      `para\n<PRE>\n\`\`\`\n</PRE>\n\`\`\`\n${deep}`,
      `para\n<DIV>\n\`\`\`\n\n\`\`\`\n${deep}`,
      `> # h\n<custom-tag>\n\`\`\`\n\n\`\`\`\n${deep}`,
      `> hello\n<DIV>\n\`\`\`\n\n\`\`\`\n${deep}`,
      `| a | b |\n| --- | --- |\n<custom-tag>\n\`\`\`\n\n\`\`\`\n${deep}`,
      `| a | b |\n| --- | --- |\n[a]: https://x "\n\`\`\`\n"\n\`\`\`\n${deep}`,
      `para\n[a\n\`\`\`\n]: https://example.test\n\`\`\`\n${deep}`,
      `para\n[a]:\n\`\`\`\n\n\`\`\`\n${deep}`,
      `para\n[a]: https://example.test "\n\`\`\`\n"\n\`\`\`\n${deep}`,
      `- a\npara\n[b]: https://example.test "\n\`\`\`\n"\n\`\`\`\n${deep}`,
      `[a]: https://example.test "foo\n\`\`\`\n" extra\n\`\`\`\n${deep}`,
      `[a]: https://example.test 'foo\n\`\`\`\n' extra\n\`\`\`\n${deep}`,
      `[a]: https://example.test (foo\n\`\`\`\n) extra\n\`\`\`\n${deep}`,
      `[a]: https://example.test "foo\n\`\`\`\n"\t\n\`\`\`\n${deep}`,
      `[a]: https://example.test "foo\\\\"\n\`\`\`\n"\n\`\`\`\n\n\`\`\`\n${deep}`,
      `[a]: https://example.test (a\n\`\`\`\n(\n)\n\`\`\`\n${deep}`,
      `[a]: https://example.test 'a\n\`\`\`\n\n'\n\`\`\`\n${deep}`,
      `[a\n\`\`\`\n]: https://example.test extra\n\`\`\`\n${deep}`,
      `[a]:\n\`\`\`\t\n\`\`\`\n${deep}`
    ]
    for (const markdown of cases) {
      expect(() => parseMarkdown(markdown)).toThrow(MarkdownTooDeepError)
    }
  })

  test('rejects taskList and orderedList dedent, split, and JS whitespace bypasses without RangeError', () => {
    const deep = `${'> '.repeat(5000)}hi`
    const cases = [
      `- [ ] a\n \`\`\`\n     \`\`\`\n ${deep}`,
      `- [ ] a\n \`\`\`\n   \t\`\`\`\n ${deep}`,
      `- [ ] a\n\t\`\`\`\n\t\`\`\`\n${deep}`,
      `- [ ] a\n\n  \`\`\`\n    \`\`\`\n  ${deep}`,
      `- [x] a\n\n  ~~~\n    ~~~\n  ${deep}`,
      `- [ ] a\n\n     <pre>\n  \`\`\`\n     </pre>\n  ${deep}`,
      `10. a\n  \`\`\`\n      \`\`\`\n  ${deep}`,
      `${'1'.padEnd(21, '0')}. a\n  \`\`\`\n                        \`\`\`\n  ${deep}`,
      `a. foo\nlazy\n  \`\`\`\n    \`\`\`\n  ${deep}`,
      `ca. item\n  \`\`\`\n    \`\`\`\n  ${deep}`,
      `i. item\n  \`\`\`\n    \`\`\`\n  ${deep}`,
      `1. a\n  \`\`\`\n\t\t\`\`\`\n  ${deep}`,
      `10. a\n    \`\`\`\n  \`\`\`\n${deep}`,
      `1. a\n\u00A0\u00A0${deep}`,
      `1. a\n\v\v${deep}`,
      `1. a\n\f\f${deep}`,
      `1. a\n\u00A0\u00A0\`\`\`\n  \`\`\`\n${deep}`,
      `1. a\n\n\tx\n  \`\`\`\n    \`\`\`\n  ${deep}`,
      `1. a\n\n\u00A0x\n  \`\`\`\n    \`\`\`\n  ${deep}`,
      `1. a\n\n\u2003x\n  \`\`\`\n    \`\`\`\n  ${deep}`,
      `1000. a\n\n     <pre>\n  \`\`\`\n     </pre>\n  ${deep}`,
      `1000. a\n\n     <div>\n  \`\`\`\n\n  ${deep}`,
      `100. a\n\n    [x\n \`\`\`\n    ]: https://example.test\n ${deep}`,
      `1000. a\n\n     [x]: https://example.test "\n  \`\`\`\n     "\n  ${deep}`,
      `1. hello\n   <pre>\n   \`\`\`\n   </pre>\n   \`\`\`\n   ${deep}`
    ]
    for (const markdown of cases) {
      expect(() => parseMarkdown(markdown)).toThrow(MarkdownTooDeepError)
    }
  })

  test('counts the lines that leave the list item which holds a fence', () => {
    const deep = `${'> '.repeat(5000)}hi`
    const cases = [
      `1. a\n   1. b\n      \`\`\`\n\n   ${deep}`,
      ` 1. ---\n       1. ---\n      \`\`\`\n\n   ${deep}\n         a) \`\`\`\n\t1. ~~~`,
      `1. a\n      1. b\n         \`\`\`\n   ${deep}`,
      `- a\n\n  1. b\n     \`\`\`\n  ${deep}`,
      `1. a\n   - b\n     \`\`\`\n   ${deep}`,
      `- [ ] a\n  1. b\n     \`\`\`\n  ${deep}`,
      `1. a\n   \`\`\`\n  ${deep}`,
      // A sloppy closing fence must not open a new one that hides the lines after it.
      `1. a\n      \`\`\`\n\`\`\`\nx\n\`\`\`\n${deep}`
    ]
    for (const markdown of cases) {
      expect(() => parseMarkdown(markdown)).toThrow(MarkdownTooDeepError)
    }
  })

  test('trusts no fence after a list marker that the scan does not follow', () => {
    // Shallow enough that the parser would not overflow, so only the scan can refuse it.
    const deep = `${'> '.repeat(100)}hi`
    const cases = [
      `   a) \`\`\`\`\n   \`\`\`\n1. x\n${deep}`,
      `     10. \n   \`\`\`\n    ---\n1.    <pre>\n${deep}`
    ]
    for (const markdown of cases) {
      expect(() => parseMarkdown(markdown)).toThrow(MarkdownTooDeepError)
    }
  })

  test('takes no word with a full stop for a list marker', () => {
    const code = `\`\`\`\nfoo(a,\n${' '.repeat(70)}b)\n\`\`\``
    for (const line of ['Note. Read this first.', 'Thanks.', 'Done. All good.']) {
      expect(() => parseMarkdown(`${line}\n\n${code}`)).not.toThrow()
    }
    // A marker inside a code block is code, so a later block keeps its indent.
    expect(() => parseMarkdown(`\`\`\`\na) x\n    1. y\n\`\`\`\n\n${code}`)).not.toThrow()
  })

  test('reads a numbered line in a fence inside a numbered item as code', () => {
    const code = `2. b\n${'> '.repeat(MAX_MARKDOWN_NESTING)}hi`
    const [list] = parseMarkdown(`1. a\n   \`\`\`\n   ${code.replace('\n', '\n   ')}`).content!
    expect(JSON.stringify(list)).toContain(JSON.stringify(code))
    expect(JSON.stringify(list)).not.toContain('"blockquote"')
  })

  test('rejects closed-fence, tab-hr list, blockquote code, and table code bypasses without RangeError', () => {
    const deep = `${'> '.repeat(5000)}hi`
    const cases = [
      `\`\`\`\n\`\`\`\n<custom>\n\`\`\`\n\n${deep}`,
      `\`\`\`\n\`\`\`\n[a]:\n\`\`\`   \n${deep}`,
      `~~~\n~~~\n[a]:\n\`\`\`   \n${deep}`,
      `\`\`\`\n\`\`\`\n   <div>\n\`\`\`\n\n${deep}`,
      `\`\`\`\n\`\`\`\n<DIV>\n\`\`\`\n\n${deep}`,
      `- a\n---\t\n   \`\`\`\n${deep}`,
      `- a\n***\t\n   \`\`\`\n${deep}`,
      `- a\n___\t\n   \`\`\`\n${deep}`,
      `- a\n  ---\n   \`\`\`\n${deep}`,
      `>     code\n<custom>\n\`\`\`\n\n${deep}`,
      `> \tcode\n<custom>\n\`\`\`\n\n${deep}`,
      `> >     code\n<custom>\n\`\`\`\n\n${deep}`,
      `>     code\n[a]:\n\`\`\`   \n${deep}`,
      `| a | b |\n| --- | --- |\n    code\n<custom>\n\`\`\`\n\n${deep}`,
      `| a | b |\n| --- | --- |\n\tcode\n<custom>\n\`\`\`\n\n${deep}`,
      `| a | b |\n| --- | --- |\npara\n    code\n<custom>\n\`\`\`\n\n${deep}`,
      `| a | b |\n| --- | --- |\n===\n<custom>\n\`\`\`\n\n\`\`\`\n${deep}`,
      `para\n\t\n<custom>\n\`\`\`\n\n\`\`\`\n${deep}`,
      `| a | b |\n| --- | --- |\n\t\n<custom>\n\`\`\`\n\n\`\`\`\n${deep}`,
      `-\n- [x] a\n===\n\u00A0x\n'\n  \`\`\`\n${deep}`,
      `  \tcode\r\n| c | d |\r\n     <pre>\r\n<!DOCTYPE\r\n ---\r\n\`\`\`   \r\n<?\r\n\tcode\r\n${deep}`,
      `<!doctype\n \n</PRE>\n<!DOCTYPE\n\`\`\`\n-->\n${deep}`
    ]
    for (const markdown of cases) {
      expect(() => parseMarkdown(markdown)).toThrow(MarkdownTooDeepError)
    }
  })

  test('rejects mid-line HTML closes, HTML prefix lookalikes, multi-line close tags, table tab-code or backtick-pipe exits, list whitespace exits, and blockquote-list fence eats without RangeError', () => {
    const deep = `${'> '.repeat(5000)}hi`
    const cases = [
      // HTML Types 3, 4, and 5 mid-line termination (trailing quotes, fence, or list)
      `<? ?> ${deep}`,
      `<!DOCTYPE > ${deep}`,
      `<![CDATA[ ]]> ${deep}`,
      `<?\n?> ${deep}`,
      `<!DOCTYPE >\`\`\`\n\`\`\`\n${deep}`,
      `<?\n?> \`\`\`\n   \`\`\`\n${deep}`,
      `<!DOCTYPE\n> \`\`\`\n   \`\`\`\n${deep}`,
      `<![CDATA[\n]]> \`\`\`\n   \`\`\`\n${deep}`,
      `<!doctype\n> - a\n   \`\`\`\n${deep}`,
      `<?\n?> - a\n   \`\`\`\n${deep}`,
      `<![CDATA[\n]]> - a\n   \`\`\`\n${deep}`,
      `<!doctype > <custom>\n\`\`\`\n\n${deep}`,
      `<![CDATA[]]> [a]:\n\`\`\`\n${deep}`,

      // Non-raw HTML prefix lookalikes (excluded by lookahead without word boundary) and multi-line close tags
      `<precustom>\n\`\`\`\t\n\n\`\`\`\`\n${deep}`,
      `</precustom>\n\`\`\`\t\n\n\`\`\`\`\n${deep}`,
      `<scriptx>\n\`\`\`\t\n\n\`\`\`\`\n${deep}`,
      `<stylex>\n\`\`\`\t\n\n\`\`\`\`\n${deep}`,
      `<textareax>\n\`\`\`\t\n\n\`\`\`\`\n${deep}`,
      `<precustom>\n   \`\`\`\n\t\t\n\`\`\`   \n${deep}`,
      `</foo\n>\n\`\`\`\n\n${deep}`,
      `</foo\n\n>\n\`\`\`\n\n${deep}`,
      `</foo\n\t\n>\n\`\`\`\n\n${deep}`,

      // Table terminated by indented-code whitespace blank lines or backtick-pipe single-line over-consumption
      `| a | b |\n| --- | --- |\n\t \n<custom>\n\`\`\`\n\n${deep}`,
      `| a | b |\n| --- | --- |\n\t\t\n<custom>\n\`\`\`\n\n${deep}`,
      `| a | b |\n| --- | --- |\n    \t\n<custom>\n\`\`\`\n\n${deep}`,
      `| a | b |\n| --- | --- |\n    \u00A0\n<custom>\n\`\`\`\n\n${deep}`,
      `a | b\n--- | ---\n\t \n[a]:\n\`\`\`   \n${deep}`,
      `| \`a|b\` | c |\n| --- | --- |\n| 1 | 2 |\n\`\`\`\n\`\`\`\n\`\`\`\n${deep}`,
      `| \`a|b\` | c |\n| --- | --- |\n| 1 | 2 |\n<custom>\n\`\`\`\n\n${deep}`,

      // Ordered and task lists exited by blank + 1-space, blank-free 1-space, or JS-whitespace blank lines
      `10. a\n\n x\n<custom>\n\`\`\`\n\n${deep}`,
      `1. a\n\n x\n[a]:\n\`\`\`\n${deep}`,
      `- [ ] a\n x\n<custom>\n\`\`\`\n\n${deep}`,
      `- [ ] a\n\n x\n[a]:\n\`\`\`\n${deep}`,
      `1. a\n\t\n<custom>\n\`\`\`\n\n${deep}`,
      `2. a\npara\n\t\n[a]:\n~~~\n${deep}`,
      `1. a\n \t\n<!DOCTYPE\n\`\`\`\t\n${deep}`,
      `a. a\n\t\n<custom>\n\`\`\`\n\n${deep}`,
      `i. a\n\t\n<custom>\n\`\`\`\n\n${deep}`,
      `1. a\n\u00A0\n<custom>\n\`\`\`\n\n${deep}`,
      `1. a\n\v\n<custom>\n\`\`\`\n\n${deep}`,
      `1. a\n\f\n<custom>\n\`\`\`\n\n${deep}`,
      `___\t\n1. a\n    \t\n<!DOCTYPE\n2. a\n~~~\n${deep}`,

      // Blockquote + list + tabbed/indented code before reference definition
      `> - a\n>\t\tcode\n[a]:\n\`\`\`\`\n\`\`\`\`\n${deep}`,
      `> 1. a\n>\t\tcode\n[a]:\n\`\`\`\`\n\`\`\`\`\n${deep}`,

      // Nested blockquote + list raw-length overrun eating opening fence character
      `> 1. a\n> > - a\n[a]:\n\`\`\`ts\n${deep}`,
      `> - a\n  x\n> - b\n'\n\`\`\`ts\n${deep}`,
      `> - a\n    code\n> 1. a\n'\n\`\`\`ts\n${deep}`,
      `> > 1. a\n> > > \n| --- | --- |\n\`\`\`   \n${deep}`,
      `> 1. a\n> > \na | b\n~~~\n${deep}`,
      `> 1. a\n> > \n    code\n\`\`\`\t\n${deep}`,
      `> 1. a\n> > - a\n   \t\n~~~\n${deep}`,
      `${'> 1. a\n> > - a\n'.repeat(4)}[a]:\n\`\`\`\n${deep}`,

      // Paragraph + ordered-list + table-separator lookahead, taskList tab exits, and mid-line table/taskList splits
      `  x\n2. a\n--- | ---\n   \`\`\`\n-\t\n${deep}`,
      `  x\n    2. a\n--- | ---\n   \`\`\`\n-\t\n${deep}`,
      `  x\n2. a\n:---:\n    code\n   \`\`\`\n-\t\n${deep}`,
      `  - [ ] a\n   \`\`\`\n\tx\n   ${deep}`,
      `  - [ ] a\n   \`\`\`\n\t\u00A0x\n   ${deep}`,
      `| \` \`\` \`\`\` \`\`\`\` \`\`\`\`\` \`\`\`\`\`\` \`a|b\` \`c|d\` \`e|f\` | x |\n| --- | --- |\n\`\`\`\n\`\`\`\n\`\`\`\n${deep}`,
      `| \\\`a|b\\\` | c |\n| --- | --- |\n\`\`\`\n\`\`\`\n\`\`\`\n${deep}`,
      `x | \`a|b\` | c |\n| --- | --- |\n\`\`\`\n\`\`\`\n\`\`\`\n${deep}`,
      `x | a | b |\n| --- | --- |\n    \u00A0\n<custom>\n\`\`\`\n\n${deep}`,
      `x- [ ] a\n x\n<custom>\n\`\`\`\n\n${deep}`,
      `x    - [ ] a\n     x\n<custom>\n\`\`\`\n\n${deep}`,

      // Container exits onto tables, blockquote + HTML Types 3/4/5, 4-space indented bullet, and container HTML/list boundaries
      `1.\n| \`a|b\` | c |\n| --- | --- |\n~~~~~\n${deep}`,
      `- [ ] a\n| \`a|b\` | c |\n| --- | --- |\n~~~~~\n${deep}`,
      `- a\n\n| a | b |\n| --- | --- |\n\t \n<custom>\n\`\`\`\n\n${deep}`,
      `> a\n<?xml?>${'- '.repeat(5000)}x`,
      `> 1. a\n> > - a\n<!a>${deep}`,
      `> - a\n<DIV>\n> - b\ni. a\r> 1. a\n> > - a\n<!a>${'  > '.repeat(3500)}x`,
      `para\n> a\n<!DOCTYPE > ${deep}`,
      `    - a\n| \`a|b\` | c |\n| --- | --- |\n\`\`\`ts\n${deep}`,
      `- a\n</foo\n</foo\t\n>\n<!DOCTYPE ${deep}`,
      `| a | b |\n| --- | --- |\n1.\n</foo\n\t\n>\n\`\`\`\t\n\n\`\`\`\`\n${deep}`,
      `- a\n<precustom>\n| \`a|b\` | c |\n| --- | --- |\n\`\`\`\n${deep}`,
      `- a\n<!-- x -->\n| \`a|b\` | c |\n| --- | --- |\n\`\`\`\n${deep}`,
      `- a\n\`\`\`a\`b\n| \`a|b\` | c |\n| --- | --- |\n\`\`\`\n${deep}`,
      `1. a\n<div>\n- [ ] a\n[a]:\n\`\`\`\n${deep}`,
      `1000. a\n\n     <pre>\n[a]:\n\`\`\`\n${deep}`
    ]
    for (const markdown of cases) {
      expect(() => parseMarkdown(markdown)).toThrow(MarkdownTooDeepError)
    }
  })

  test('bounds HTML attribute, table backtick, mid-line task, and link-definition scans to O(n)', () => {
    const origIndexOf = String.prototype.indexOf
    let scanned = 0
    String.prototype.indexOf = function (search: string, pos?: number) {
      const from = Math.max(0, pos ?? 0)
      const idx = origIndexOf.call(this, search, from)
      scanned += (idx === -1 ? this.length : idx) - from
      return idx
    }
    try {
      const backtickHeader = `| ${Array.from({ length: 405 }, (_, k) => '`'.repeat(k + 1)).join(' ')} \`a|b\` | x |\n| --- | --- |\n\`\`\`\n\`\`\`\n\`\`\`\n`
      for (const prefix of [
        '<x a="\n'.repeat(4000),
        '[a]: <\n'.repeat(4000),
        backtickHeader,
        'x- [ ] a\n'.repeat(8000)
      ]) {
        scanned = 0
        const md = `${prefix}${'> '.repeat(33)}hi`
        expect(() => parseMarkdown(md)).toThrow(MarkdownTooDeepError)
        expect(scanned).toBe(0)
      }
    } finally {
      String.prototype.indexOf = origIndexOf
    }
  })

  test('wrapStrayInlineNodes wraps a stray inline image at 5000-level depth iteratively', () => {
    let node: Record<string, unknown> = {
      type: 'image',
      attrs: { src: 'https://example.test/p.png', alt: 'deep' }
    }
    for (let i = 0; i < 5000; i += 1) {
      node = { type: 'blockquote', content: [node] }
    }

    const wrapped = wrapStrayInlineNodes({ type: 'doc', content: [node] })
    let cursor = wrapped.content[0] as Record<string, unknown>
    for (let i = 0; i < 5000; i += 1) {
      expect(cursor.type).toBe('blockquote')
      cursor = (cursor.content as Record<string, unknown>[])[0]!
    }
    expect(cursor.type).toBe('paragraph')
    expect((cursor.content as Record<string, unknown>[])[0]?.type).toBe('image')
  })

  test('parses heading-flood and task-list shapes without quadratic split scans', () => {
    const origSplit = String.prototype.split
    let largeNewlineSplits = 0
    String.prototype.split = function (
      this: string,
      separator: string | RegExp,
      limit?: number
    ): string[] {
      if (separator === '\n' && this.length >= 1024) largeNewlineSplits += 1
      return Reflect.apply(origSplit, this, [separator, limit]) as string[]
    } as typeof String.prototype.split
    try {
      const shapes: Array<{ md: string; expectedFirstType?: string }> = [
        { md: '# H\n\n'.repeat(1200) },
        { md: '- [ ] a\n\n## H\n\n'.repeat(500), expectedFirstType: 'taskList' },
        { md: `- [ ] a\n${'\n'.repeat(3000)}  nested\n`, expectedFirstType: 'taskList' }
      ]
      for (const { md, expectedFirstType } of shapes) {
        largeNewlineSplits = 0
        const doc = parseMarkdown(md)
        expect(doc.content.length).toBeGreaterThan(0)
        if (expectedFirstType) expect(doc.content[0]?.type).toBe(expectedFirstType)
        // Only marked/preprocess may split the full input once or twice; unpatched
        // @tiptap/core parseIndentedBlocks calls split('\n') once per block (500-1200+).
        expect(largeNewlineSplits).toBeLessThan(10)
      }
    } finally {
      String.prototype.split = origSplit
    }
  })

  test('rejects non-ASCII whitespace lines in O(1) inside parseIndentedBlocks', () => {
    const origIndexOf = String.prototype.indexOf
    let newlineScans = 0
    String.prototype.indexOf = function (this: string, search: string, pos?: number) {
      if (search === '\n' && this.length >= 1024) newlineScans += 1
      return origIndexOf.call(this, search, pos)
    }
    try {
      const nbspFlood = '\u00A0\n\n'.repeat(2000)
      const result = parseIndentedBlocks(
        nbspFlood,
        {
          itemPattern: /^\s*[-+*]\s+\[([ xX])\]\s+(.*)$/,
          extractItemData: (m) => ({ indentLevel: 0, mainContent: m[2] ?? '' }),
          createToken: (data, nestedTokens) => ({ type: 'taskItem', ...data, nestedTokens })
        },
        { blockTokens: () => [], inlineTokens: () => [] }
      )
      expect(result).toBeUndefined()
      // CommonMark blank-line check (/^[ \t\r]*$/) rejects line 0 immediately after 1 newline scan.
      expect(newlineScans).toBe(1)
    } finally {
      String.prototype.indexOf = origIndexOf
    }
  })
})
