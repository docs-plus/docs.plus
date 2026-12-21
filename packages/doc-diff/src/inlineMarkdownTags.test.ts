import { describe, expect, test } from 'bun:test'

import {
  applySafeMarked,
  createSemanticMarkdownHooks,
  INLINE_MARKDOWN_PRIORITIES,
  isAllowlistedInlineTagLine,
  matchInlineTag,
  MAX_INLINE_TAG_DEPTH,
  SEMANTIC_COLOR_OPEN_TAG_RE,
  withInlineTagDepth
} from './inlineMarkdownTags'
import { SEMANTIC_DOC_COLORS } from './semanticColors'

describe('withInlineTagDepth', () => {
  test('caps cross-tag synchronous re-entrant recursion at maxDepth and resets cleanly on throw', () => {
    const reached: number[] = []
    const recurse = (level: number): number =>
      withInlineTagDepth(() => {
        reached.push(level)
        return recurse(level + 1) ?? level
      }, 4) ?? level - 1

    expect(recurse(1)).toBe(4)
    expect(reached).toEqual([1, 2, 3, 4])

    // State resets cleanly even when the inner callback throws
    expect(() =>
      withInlineTagDepth(() => {
        throw new Error('boom')
      })
    ).toThrow('boom')
    expect(withInlineTagDepth(() => 'ok')).toBe('ok')
  })

  test('isolates independent parse scopes in WeakMap and cleans up on throw', () => {
    const scopeA = {}
    const scopeB = {}

    const nested = withInlineTagDepth(
      () =>
        withInlineTagDepth(
          () => {
            // scopeA is at depth 2 (at its limit of 2), while independent scopeB starts fresh at 0
            expect(withInlineTagDepth(() => 'blocked', 2, scopeA)).toBeUndefined()
            expect(withInlineTagDepth(() => 'fresh-b', 1, scopeB)).toBe('fresh-b')
            return 'done-a'
          },
          2,
          scopeA
        ),
      2,
      scopeA
    )
    expect(nested).toBe('done-a')

    // Exception inside scopeA leaves both scopeA and subsequent calls clean
    expect(() =>
      withInlineTagDepth(
        () => {
          throw new Error('scopeA-fail')
        },
        1,
        scopeA
      )
    ).toThrow('scopeA-fail')
    expect(withInlineTagDepth(() => 'recovered', 1, scopeA)).toBe('recovered')
  })

  test('defaults to MAX_INLINE_TAG_DEPTH (32)', () => {
    let deepest = 0
    const walk = (n: number): void => {
      withInlineTagDepth(() => {
        deepest = n
        walk(n + 1)
      })
    }
    walk(1)
    expect(deepest).toBe(MAX_INLINE_TAG_DEPTH)
  })
})

describe('matchInlineTag', () => {
  test('matches all 8 semantic hues for mark and span (single and double quotes) plus sup and sub', () => {
    for (const hue of SEMANTIC_DOC_COLORS) {
      expect(matchInlineTag(`<mark data-color="${hue}">hi</mark> tail`, { tag: 'mark' })).toEqual({
        raw: `<mark data-color="${hue}">hi</mark>`,
        inner: 'hi',
        color: hue
      })
      expect(matchInlineTag(`<mark data-color='${hue}'>hi</mark>`, { tag: 'mark' })).toEqual({
        raw: `<mark data-color='${hue}'>hi</mark>`,
        inner: 'hi',
        color: hue
      })
      expect(matchInlineTag(`<span data-text-color="${hue}">ink</span>`, { tag: 'span' })).toEqual({
        raw: `<span data-text-color="${hue}">ink</span>`,
        inner: 'ink',
        color: hue
      })
      expect(matchInlineTag(`<span data-text-color='${hue}'>ink</span>`, { tag: 'span' })).toEqual({
        raw: `<span data-text-color='${hue}'>ink</span>`,
        inner: 'ink',
        color: hue
      })
    }

    expect(matchInlineTag('<sup>2</sup> + 1', { tag: 'sup' })).toEqual({
      raw: '<sup>2</sup>',
      inner: '2'
    })
    expect(matchInlineTag('<sub>2</sub>O', { tag: 'sub' })).toEqual({
      raw: '<sub>2</sub>',
      inner: '2'
    })
  })

  test('rejects disallowed attributes, unknown hues, mismatched quotes, empty inner, and non-zero offset', () => {
    const rejected: Array<[string, 'mark' | 'span' | 'sup' | 'sub']> = [
      ['<mark data-color="crimson">bad</mark>', 'mark'],
      ['<mark data-color="red" onclick="alert(1)">bad</mark>', 'mark'],
      ['<mark data-color="red\'>bad</mark>', 'mark'],
      ['<mark>plain</mark>', 'mark'],
      ['<mark data-color="red"></mark>', 'mark'],
      [' <mark data-color="red">offset</mark>', 'mark'],
      ['<span style="color:red">bad</span>', 'span'],
      ['<span data-text-color="bad">bad</span>', 'span'],
      ['<span data-text-color="blue" class="x">bad</span>', 'span'],
      ['<span data-text-color="blue"></span>', 'span'],
      ['<sup class="x">2</sup>', 'sup'],
      ['<sup></sup>', 'sup'],
      ['<sub id="a">2</sub>', 'sub'],
      ['<sub></sub>', 'sub']
    ]
    for (const [src, tag] of rejected) {
      expect(matchInlineTag(src, { tag })).toBeNull()
    }
  })

  test('balances nested same-tag opens and ignores prefix lookalikes like <spanish>', () => {
    expect(
      matchInlineTag(
        '<span data-text-color="red">outer <span data-text-color="blue">inner</span> tail</span> rest',
        { tag: 'span' }
      )
    ).toEqual({
      raw: '<span data-text-color="red">outer <span data-text-color="blue">inner</span> tail</span>',
      inner: 'outer <span data-text-color="blue">inner</span> tail',
      color: 'red'
    })

    expect(
      matchInlineTag('<span data-text-color="green">hola <spanish>mundo</spanish></span>', {
        tag: 'span'
      })
    ).toEqual({
      raw: '<span data-text-color="green">hola <spanish>mundo</spanish></span>',
      inner: 'hola <spanish>mundo</spanish>',
      color: 'green'
    })
  })

  test('skips inline backtick code spans (including multi-backtick runs) and honors CommonMark backslash rules', () => {
    expect(
      matchInlineTag('<mark data-color="red">code `</mark>`</mark> after', { tag: 'mark' })
    ).toEqual({
      raw: '<mark data-color="red">code `</mark>`</mark>',
      inner: 'code `</mark>`',
      color: 'red'
    })

    expect(
      matchInlineTag('<mark data-color="blue">`` `</mark>` ``</mark>', { tag: 'mark' })
    ).toEqual({
      raw: '<mark data-color="blue">`` `</mark>` ``</mark>',
      inner: '`` `</mark>` ``',
      color: 'blue'
    })

    // Unmatched backtick is literal text, not an unclosed code span
    expect(matchInlineTag('<mark data-color="yellow">a ` b</mark>', { tag: 'mark' })).toEqual({
      raw: '<mark data-color="yellow">a ` b</mark>',
      inner: 'a ` b',
      color: 'yellow'
    })

    // Backslash-escaped backtick outside code span does not open a span
    expect(matchInlineTag('<mark data-color="purple">a \\`</mark>', { tag: 'mark' })).toEqual({
      raw: '<mark data-color="purple">a \\`</mark>',
      inner: 'a \\`',
      color: 'purple'
    })

    // Inside a code span, backslash is literal and does NOT escape the closing backtick
    expect(
      matchInlineTag('<mark data-color="green">`foo\\`</mark> `tail`', { tag: 'mark' })
    ).toEqual({
      raw: '<mark data-color="green">`foo\\`</mark>',
      inner: '`foo\\`',
      color: 'green'
    })
  })

  test('stops at blank lines (LF and CRLF) while allowing single soft line breaks', () => {
    expect(matchInlineTag('<mark data-color="red">line1\nline2</mark>', { tag: 'mark' })).toEqual({
      raw: '<mark data-color="red">line1\nline2</mark>',
      inner: 'line1\nline2',
      color: 'red'
    })
    expect(matchInlineTag('<mark data-color="red">a\n\nb</mark>', { tag: 'mark' })).toBeNull()
    expect(matchInlineTag('<mark data-color="red">a\r\n\r\nb</mark>', { tag: 'mark' })).toBeNull()
    expect(matchInlineTag('<mark data-color="red">a\n   \nb</mark>', { tag: 'mark' })).toBeNull()
  })

  test('caps same-tag nesting depth at 32 and stays O(N) on unclosed and 60 KB distinct-backtick-length floods', () => {
    const deepSameTag = '<span data-text-color="red">'.repeat(33) + 'x' + '</span>'.repeat(33)
    expect(matchInlineTag(deepSameTag, { tag: 'span' })).toBeNull()

    const flood = '<mark data-color="red">'.repeat(2800)
    const t0 = performance.now()
    for (let offset = 0; offset < flood.length; offset += 23) {
      expect(matchInlineTag(flood.slice(offset), { tag: 'mark' })).toBeNull()
    }
    expect(performance.now() - t0).toBeLessThan(250)

    // 60 KB distinct-backtick-length DoS payload (30 unclosed tags + 340 distinct run lengths)
    const distinctTicks = Array.from({ length: 340 }, (_, k) => `${'`'.repeat(k + 1)} `).join('')
    const distinctPayload = `${'<mark data-color="red">'.repeat(30)}${distinctTicks}`
    const t1 = performance.now()
    for (let offset = 0; offset < 30 * 23; offset += 23) {
      expect(matchInlineTag(distinctPayload.slice(offset), { tag: 'mark' })).toBeNull()
    }
    expect(performance.now() - t1).toBeLessThan(50)

    const tickFlood = `<mark data-color="red">${'` '.repeat(5000)}</mark>`
    const t2 = performance.now()
    expect(matchInlineTag(tickFlood, { tag: 'mark' })).not.toBeNull()
    expect(performance.now() - t2).toBeLessThan(50)
  })

  test('stays strictly linear O(N) on 12,000-tag unclosed and single-close floods without quadratic pre-scan', () => {
    const unclosedSup = '<sup>'.repeat(12_000)
    const t0 = performance.now()
    for (let offset = 0; offset < unclosedSup.length; offset += 5) {
      expect(matchInlineTag(unclosedSup.slice(offset), { tag: 'sup' })).toBeNull()
    }
    expect(performance.now() - t0).toBeLessThan(100)

    const singleCloseSup = `${'<sup>'.repeat(12_000)}</sup>`
    const t1 = performance.now()
    for (let offset = 0; offset < 12_000 * 5; offset += 5) {
      expect(matchInlineTag(singleCloseSup.slice(offset), { tag: 'sup' })).toBeNull()
    }
    expect(performance.now() - t1).toBeLessThan(100)
  })
})

describe('createSemanticMarkdownHooks & applySafeMarked', () => {
  const parseHelpers = {
    parseInline: (tokens: Array<{ text?: string }>) =>
      tokens.map((t) => ({ type: 'text', text: String(t.text ?? '') })),
    applyMark: (
      mark: string,
      content: Array<{ type?: string; text?: string }>,
      attrs?: Record<string, unknown>
    ) => (attrs ? { mark, content, attrs } : { mark, content })
  }

  const renderHelpers = {
    renderChildren: (node: { text?: string } | Array<{ text?: string }>) =>
      Array.isArray(node) ? node.map((n) => n.text ?? '').join('') : (node.text ?? '')
  }

  const stubLexer = {
    inlineTokens: (src: string) => [{ type: 'text', text: src }]
  }

  test('exposes canonical priority ordering, ==text== syntax, and fail-closed parse/render hooks for all 4 marks', () => {
    expect(INLINE_MARKDOWN_PRIORITIES).toEqual({
      textStyle: 104,
      highlight: 103,
      superscript: 102,
      subscript: 102
    })

    const fg = createSemanticMarkdownHooks('textStyle')
    expect(fg.priority).toBe(104)
    const fgTok = fg.markdownTokenizer.tokenize(
      '<span data-text-color="red">hi</span>',
      [],
      stubLexer
    )
    expect(fgTok).toMatchObject({ type: 'textStyle', color: 'red', text: 'hi' })
    expect(fg.parseMarkdown(fgTok!, parseHelpers)).toEqual({
      mark: 'textStyle',
      content: [{ type: 'text', text: 'hi' }],
      attrs: { color: 'red' }
    })
    expect(fg.renderMarkdown({ text: 'hi', attrs: { color: 'red' } }, renderHelpers)).toBe(
      '<span data-text-color="red">hi</span>'
    )
    expect(fg.renderMarkdown({ text: 'hi', attrs: { color: 'invalid" x=' } }, renderHelpers)).toBe(
      'hi'
    )

    const hl = createSemanticMarkdownHooks('highlight')
    expect(hl.priority).toBe(103)
    expect(hl.markdownTokenizer.start('plain text')).toBe(-1)
    expect(hl.markdownTokenizer.start('a ==b== <mark data-color="red">c</mark>')).toBe(2)
    expect(hl.markdownTokenizer.start('a <mark data-color="red">c</mark> ==b==')).toBe(2)

    const hlColorTok = hl.markdownTokenizer.tokenize(
      '<mark data-color="blue">bg</mark>',
      [],
      stubLexer
    )
    expect(hl.parseMarkdown(hlColorTok!, parseHelpers)).toEqual({
      mark: 'highlight',
      content: [{ type: 'text', text: 'bg' }],
      attrs: { color: 'blue' }
    })
    const hlPlainTok = hl.markdownTokenizer.tokenize('==default==', [], stubLexer)
    expect(hl.parseMarkdown(hlPlainTok!, parseHelpers)).toEqual({
      mark: 'highlight',
      content: [{ type: 'text', text: 'default' }]
    })
    expect(hl.markdownTokenizer.tokenize('== spaced ==', [], stubLexer)).toBeUndefined()
    expect(hl.markdownTokenizer.tokenize('===', [], stubLexer)).toBeUndefined()
    expect(hl.renderMarkdown({ text: 'bg', attrs: { color: 'blue' } }, renderHelpers)).toBe(
      '<mark data-color="blue">bg</mark>'
    )
    expect(hl.renderMarkdown({ text: 'bg', attrs: { color: '#ffc078' } }, renderHelpers)).toBe(
      '==bg=='
    )

    const sup = createSemanticMarkdownHooks('superscript')
    const sub = createSemanticMarkdownHooks('subscript')
    expect(sup.priority).toBe(102)
    expect(sub.priority).toBe(102)
    expect(sup.renderMarkdown({ text: '2' }, renderHelpers)).toBe('<sup>2</sup>')
    expect(sub.renderMarkdown({ text: '2' }, renderHelpers)).toBe('<sub>2</sub>')
  })

  test('exports SEMANTIC_COLOR_OPEN_TAG_RE and isAllowlistedInlineTagLine in lockstep', () => {
    for (const hue of SEMANTIC_DOC_COLORS) {
      expect(SEMANTIC_COLOR_OPEN_TAG_RE.test(`<mark data-color="${hue}">x</mark>`)).toBe(true)
      expect(SEMANTIC_COLOR_OPEN_TAG_RE.test(`<span data-text-color='${hue}'>x</span>`)).toBe(true)
    }
    expect(SEMANTIC_COLOR_OPEN_TAG_RE.test('<mark data-color="bad">x</mark>')).toBe(false)
    expect(SEMANTIC_COLOR_OPEN_TAG_RE.test('<mark data-color="red\'>x</mark>')).toBe(false)
    expect(SEMANTIC_COLOR_OPEN_TAG_RE.test('<span style="color:red">x</span>')).toBe(false)

    for (const tag of [
      '<mark data-color="red">',
      '<span data-text-color="blue">',
      '<sup>',
      '<sub>'
    ]) {
      expect(isAllowlistedInlineTagLine(tag)).toBe(true)
      expect(isAllowlistedInlineTagLine(`   ${tag}`)).toBe(true)
      expect(isAllowlistedInlineTagLine(`    ${tag}`)).toBe(false)
      expect(isAllowlistedInlineTagLine(`\t${tag}`)).toBe(false)
    }
    expect(isAllowlistedInlineTagLine('<div>hi</div>')).toBe(false)
    expect(isAllowlistedInlineTagLine('<pre>hi</pre>')).toBe(false)
  })

  test('applySafeMarked configures suppress-all vs allowlisted-prefixes-only blockHtmlMode and inline tag passthrough', () => {
    type CapturedTokenizer = {
      html?: (src: string) => unknown
      tag?: (this: { rules: { inline: { tag: RegExp } } }, src: string) => unknown
    }
    const capture = (blockHtmlMode: 'suppress-all' | 'allowlisted-prefixes-only') => {
      let registered: CapturedTokenizer | null = null
      const fakeMarked = {
        use(ext: { tokenizer?: CapturedTokenizer | null }) {
          registered = ext.tokenizer ?? null
        }
      }
      applySafeMarked(fakeMarked, { blockHtmlMode })
      return registered!
    }

    const browser = capture('suppress-all')
    expect(browser.html!('<div>hi</div>')).toBeUndefined()
    expect(browser.html!('<mark data-color="red">\nx\n</mark>')).toBeUndefined()

    const server = capture('allowlisted-prefixes-only')
    expect(server.html!('<div>hi</div>')).toBe(false)
    expect(server.html!('<pre>\n```\n</pre>')).toBe(false)
    expect(server.html!('\t<sup>\n2\n</sup>')).toBe(false)
    expect(server.html!('    <sup>\n2\n</sup>')).toBe(false)
    expect(server.html!('<mark data-color="red">\nx\n</mark>')).toBeUndefined()
    expect(server.html!('   <span data-text-color="blue">\nx\n</span>')).toBeUndefined()
    expect(server.html!('<sup>\n2\n</sup>')).toBeUndefined()
    expect(server.html!('<sub>\n2\n</sub>')).toBeUndefined()

    const ctx = { rules: { inline: { tag: /^<\/?[a-z][^>]*>/i } } }
    expect(browser.tag!.call(ctx, '<span style="color:red">x')).toEqual({
      type: 'text',
      raw: '<span style="color:red">',
      text: '<span style="color:red">'
    })
    expect(browser.tag!.call(ctx, 'plain')).toBeUndefined()
  })
})
