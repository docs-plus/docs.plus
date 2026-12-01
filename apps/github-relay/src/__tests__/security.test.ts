import { describe, expect, it } from 'bun:test'
import { createHmac } from 'crypto'

import {
  cleanText,
  convertMarkdownTablesToLists,
  extractCommentExcerpt,
  isSafeHttpsUrl,
  sanitizeChip,
  stripHtmlAndExtractBanner,
  truncateMarkdownSafe,
  verifyGitHubSignature
} from '../security.ts'

describe('verifyGitHubSignature', () => {
  const secret = 'test-webhook-secret'
  const payload = new TextEncoder().encode(JSON.stringify({ hello: 'world' }))
  const validHex = createHmac('sha256', secret).update(payload).digest('hex')

  it('accepts a matching sha256 signature', () => {
    expect(verifyGitHubSignature(payload, `sha256=${validHex}`, secret)).toBe(true)
  })

  it('rejects missing, malformed, or tampered signatures', () => {
    expect(verifyGitHubSignature(payload, null, secret)).toBe(false)
    expect(verifyGitHubSignature(payload, 'sha256=deadbeef', secret)).toBe(false)
    expect(verifyGitHubSignature(payload, `sha1=${validHex}`, secret)).toBe(false)
    const tampered = new TextEncoder().encode('{"hello":"evil"}')
    expect(verifyGitHubSignature(tampered, `sha256=${validHex}`, secret)).toBe(false)
  })
})

describe('text sanitization', () => {
  it('strips C0 control chars and bidi overrides while keeping Persian ZWNJ and emoji ZWJ', () => {
    const input = 'سلام\u200cدنیا 👋\u200d💻 \u0007\u202e[click](https://evil.example)'
    const out = cleanText(input)
    expect(out).toContain('سلام\u200cدنیا')
    expect(out).toContain('👋\u200d💻')
    expect(out).not.toContain('\u202e')
    expect(out).not.toContain('\u0007')
    expect(out).toContain('] (https://evil.example)')
  })

  it('caps label chips at 30 chars without backticks', () => {
    expect(sanitizeChip('`good` `first` `issue`')).toBe('good first issue')
    expect(sanitizeChip('a-very-long-label-name-exceeding-thirty-chars')).toBe(
      'a-very-long-label-name-exceed…'
    )
  })

  it('allows only https URLs for buttons and media', () => {
    expect(isSafeHttpsUrl('https://github.com/docs-plus/docs.plus')).toBe(true)
    expect(isSafeHttpsUrl('http://github.com')).toBe(false)
    expect(isSafeHttpsUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeHttpsUrl('')).toBe(false)
  })
})

describe('HTML stripping and markdown-safe truncation', () => {
  it('extracts banner URL from <picture> and strips raw HTML tags', () => {
    const raw = `<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://docs.plus/demo-assets/release-2.3.6-banner-dark.png">
  <img alt="Release" src="https://docs.plus/demo-assets/release-2.3.6-banner.png">
</picture>

**docs.plus 2.3.6 is here.** Reads are faster.`

    const { text, bannerUrl } = stripHtmlAndExtractBanner(raw)
    expect(bannerUrl).toBe('https://docs.plus/demo-assets/release-2.3.6-banner-dark.png')
    expect(text).toBe('**docs.plus 2.3.6 is here.** Reads are faster.')
    expect(text).not.toContain('<picture')
  })

  it('never cuts mid-word on the v2.3.6 Large regression', () => {
    const prefix = `${'a '.repeat(42)}London answered faster. `
    const text = `${prefix}Larger changes shipped across the document sync layer.`
    const res = truncateMarkdownSafe(text, prefix.length + 10)
    expect(res.truncated).toBe(true)
    expect(res.text).not.toContain('Larg…')
    expect(res.text.endsWith('…')).toBe(true)
  })

  it('closes unclosed triple-backtick code fences when truncated', () => {
    const body = 'Intro line\n\n```ts\nconst a = 1\nconst b = 2\nconst c = 3\n```'
    const res = truncateMarkdownSafe(body, 36)
    expect(res.truncated).toBe(true)
    const fences = res.text.match(/```/g) ?? []
    expect(fences.length % 2).toBe(0)
  })

  it('extracts comment excerpts without quoted lines or HTML comments', () => {
    const comment = `<!-- hidden -->\n> Quoted parent line\n\nUpdated Safari scroll guard.\n\n\`\`\`ts\nx()\n\`\`\``
    expect(extractCommentExcerpt(comment, 100)).toBe('Updated Safari scroll guard. [code]')
  })

  it('ignores banner tags in code fences and HTML comments and strips bidi/C0 inside fences', () => {
    const raw = [
      '<!-- <img src="https://evil.example/comment-banner.png"> -->',
      '```html',
      '<img src="https://evil.example/code-banner.png">\u0007\u202e',
      '```',
      '',
      '<img src="https://docs.plus/real-banner.png">',
      'Release notes body.'
    ].join('\n')

    const { text, bannerUrl } = stripHtmlAndExtractBanner(raw)
    expect(bannerUrl).toBe('https://docs.plus/real-banner.png')
    expect(text).toContain('<img src="https://evil.example/code-banner.png">')
    expect(text).not.toContain('\u0007')
    expect(text).not.toContain('\u202e')
  })

  it('converts GFM pipe tables to Discord bullets while keeping fenced code, inline pipes, escapes, and block boundaries intact', () => {
    const md = [
      '## 2.3.7 in numbers',
      '',
      '| | |',
      '| --- | --- |',
      '| ✅ **54 issues closed** | every item in [2.3.7](https://example.com) |',
      '| 🔒 **Security** | escaped \\| pipe, `a | b`, ``c | d``, and `e \\| f` |',
      '| path\\\\| trailing | end\\\\|',
      '| use \\` tick | second |',
      '| unclosed ` tick | second |',
      '## Left | Right',
      '',
      '| | Before | Now | Change |',
      '| --- | --- | --- | --- |',
      '| 🧭 **Safari rows** | 13 rows | **1 row** | **92 % fewer** |',
      '',
      '    | indented | code |',
      '    | --- | --- |',
      '    | keep | raw |',
      '',
      '```markdown',
      '| keep | fenced |',
      '| --- | --- |',
      '| a | b |',
      '```',
      '',
      '~~~markdown',
      '| keep | tilde |',
      '| --- | --- |',
      '| x | y |',
      '~~~'
    ].join('\n')

    const out = convertMarkdownTablesToLists(md)
    expect(out).toContain('- ✅ **54 issues closed** — every item in [2.3.7](https://example.com)')
    expect(out).toContain('- 🔒 **Security** — escaped | pipe, `a | b`, ``c | d``, and `e | f`')
    expect(out).toContain('- path\\\\ — trailing')
    expect(out).toContain('- use \\` tick — second')
    expect(out).toContain('- unclosed ` tick — second')
    expect(out).toContain('## Left | Right')
    expect(out).toContain(
      '- 🧭 **Safari rows** — Before: 13 rows · Now: **1 row** · Change: **92 % fewer**'
    )
    expect(out).toContain('    | indented | code |')
    expect(out).toContain('| keep | fenced |\n| --- | --- |\n| a | b |')
    expect(out).toContain('| keep | tilde |\n| --- | --- |\n| x | y |')
  })

  it('preserves inline code tags, handles > inside img alt, preserves <br> in tables, and strips orphan headings on truncation', () => {
    const htmlMd = [
      '<img alt="Flowchart with List<T> label" src="https://docs.plus/banner.png">',
      '',
      '| Feature | Notes |',
      '| --- | --- |',
      '| Mermaid | Labels support `<sub>` and `List<T>`<br>Second line |'
    ].join('\n')

    const { text, bannerUrl } = stripHtmlAndExtractBanner(htmlMd)
    expect(bannerUrl).toBe('https://docs.plus/banner.png')
    expect(text).toContain('`<sub>`')
    expect(text).toContain('`List<T>`')
    const converted = convertMarkdownTablesToLists(text)
    expect(converted).toContain('- Mermaid — Labels support `<sub>` and `List<T>` · Second line')

    const withHeading =
      'Intro paragraph with enough text to stay above half.\n\n## Next section\n\n' +
      '- Row one is long enough to push past the cut boundary easily.'
    const cut = truncateMarkdownSafe(withHeading, 75)
    expect(cut.truncated).toBe(true)
    expect(cut.text).not.toContain('## Next section')
    expect(cut.text).not.toContain('.…')
  })
})
