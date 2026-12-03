import { describe, expect, it } from 'bun:test'
import fc from 'fast-check'

import { MarkdownTooDeepError, parseMarkdown } from '../../domain/markdownImport'
import {
  ENTRY_COUNT_MISMATCH,
  PART_TOO_LARGE,
  TOO_MANY_TAGS,
  zipInflateSize
} from '../../domain/zipInflateSize'

const NUM_RUNS = Number(process.env.FUZZ_RUNS ?? 200)

const EOCD = Uint8Array.from([0x50, 0x4b, 0x05, 0x06])
const CENTRAL = Uint8Array.from([0x50, 0x4b, 0x01, 0x02])
const LOCAL = Uint8Array.from([0x50, 0x4b, 0x03, 0x04])

describe('document-conversion import fuzz', () => {
  it('zipInflateSize never throws on arbitrary or signature-seeded bytes and bounds totals', () => {
    const budget = 16_384
    const wordBudget = 8_192
    const tagBudget = 256

    const bytesArb = fc.oneof(
      fc.uint8Array({ maxLength: 512 }),
      fc
        .tuple(
          fc.uint8Array({ maxLength: 64 }),
          fc.constantFrom(LOCAL, CENTRAL, EOCD),
          fc.uint8Array({ maxLength: 128 }),
          fc.constantFrom(EOCD, CENTRAL),
          fc.uint8Array({ maxLength: 48 })
        )
        .map((parts) => Buffer.concat(parts.map((p) => Buffer.from(p))))
    )

    fc.assert(
      fc.property(bytesArb, (raw) => {
        const result = zipInflateSize(Buffer.from(raw), budget, wordBudget, tagBudget)
        if (typeof result === 'number') {
          expect(result).toBeGreaterThanOrEqual(0)
          expect(result).toBeLessThanOrEqual(budget + 1)
        } else {
          expect(
            result === null ||
              result === ENTRY_COUNT_MISMATCH ||
              result === PART_TOO_LARGE ||
              result === TOO_MANY_TAGS
          ).toBe(true)
        }
      }),
      { numRuns: NUM_RUNS }
    )
  })

  it('parseMarkdown never crashes with stack overflow on arbitrary or nested markdown', () => {
    const mdTokenArb = fc.constantFrom(
      '> ',
      '- ',
      '* ',
      '1. ',
      '```\n',
      '~~~\n',
      '# ',
      '| a | b |\n| - | - |\n',
      '[x](https://example.com)',
      '![img](data:image/\tsvg+xml;base64,PHN2Zz4=)',
      'text\n'
    )
    const mdArb = fc.oneof(
      fc.string({ maxLength: 300 }),
      fc.array(mdTokenArb, { maxLength: 80 }).map((parts) => parts.join(''))
    )

    fc.assert(
      fc.property(mdArb, (md) => {
        try {
          const doc = parseMarkdown(md)
          expect(doc.type).toBe('doc')
        } catch (err) {
          expect(err).toBeInstanceOf(MarkdownTooDeepError)
        }
      }),
      { numRuns: NUM_RUNS }
    )
  })
})
