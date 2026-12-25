import { describe, expect, test } from 'bun:test'

import { MarkdownTooDeepError, parseMarkdown } from '../../domain/markdownImport'
import {
  MarkdownParserBusyError,
  MarkdownTooSlowError,
  parseMarkdownIsolated
} from '../../domain/markdownParser'

const LARGE = 'A line with **bold** and a [link](https://example.com).\n\n'.repeat(1000)

describe('parseMarkdownIsolated', () => {
  test('returns the same document as a parse in this process', async () => {
    const markdown = '## Title\n\n- a\n  - b\n\n![i](https://example.com/i.png){width=40}'

    expect(await parseMarkdownIsolated(markdown)).toEqual(parseMarkdown(markdown))
  })

  test('passes a nesting refusal through', async () => {
    await expect(parseMarkdownIsolated(`${'> '.repeat(33)}hi`)).rejects.toBeInstanceOf(
      MarkdownTooDeepError
    )
  })

  test('stops a parse past the time limit, and parses again after it', async () => {
    await expect(parseMarkdownIsolated(LARGE, { limitMs: 1 })).rejects.toBeInstanceOf(
      MarkdownTooSlowError
    )
    expect(await parseMarkdownIsolated('ok')).toEqual(parseMarkdown('ok'))
  })

  test('refuses a caller that cannot wait for the parser', async () => {
    const first = parseMarkdownIsolated(LARGE)

    await expect(parseMarkdownIsolated('ok', { waitMs: 0 })).rejects.toBeInstanceOf(
      MarkdownParserBusyError
    )
    expect((await first).type).toBe('doc')
  })
})
