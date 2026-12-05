import { describe, expect, test } from 'bun:test'

import {
  blockText,
  diffSectionPrints,
  isRekeyedSectionPrint,
  parseSectionPrints,
  PREAMBLE_SECTION_KEY,
  sanitizePlainText,
  SECTION_PRINT_VERSION,
  segmentSections
} from './index'

const text = (value: string) => ({ type: 'text', text: value })
const para = (...content: Record<string, unknown>[]) => ({ type: 'paragraph', content })
const heading = (level: number, value: string, tocId?: string) => ({
  type: 'heading',
  attrs: tocId === undefined ? { level } : { level, 'toc-id': tocId },
  content: value ? [text(value)] : []
})
const doc = (...content: Record<string, unknown>[]) => ({ type: 'doc' as const, content })

describe('segmentSections', () => {
  test('a section owns the nodes up to the next heading of any level', () => {
    const sections = segmentSections(
      doc(
        heading(1, 'Title', 't1'),
        para(text('title body')),
        heading(3, 'Deeper', 'd1'),
        para(text('deeper body'))
      )
    )
    expect(sections.map((section) => section.headingText)).toEqual(['Title', 'Deeper'])
    expect(sections[0].nodes).toHaveLength(1)
    expect(sections[1].nodes).toHaveLength(1)
  })

  test('pre-heading nodes collect into a level-0 preamble', () => {
    const sections = segmentSections(doc(para(text('stray')), heading(1, 'Title', 't1')))
    expect(sections[0].level).toBe(0)
    expect(sections[0].heading).toBeNull()
    expect(sections[1].headingText).toBe('Title')
  })

  test('collapses newlines, strips control chars, and caps heading text', () => {
    expect(segmentSections(doc(heading(1, 'Real\nForged entry', 't1')))[0].headingText).toBe(
      'Real Forged entry'
    )
    expect(segmentSections(doc(heading(1, 'clean\u0000\u001Btext', 't1')))[0].headingText).toBe(
      'cleantext'
    )
    expect(segmentSections(doc(heading(1, 'word '.repeat(200), 't1')))[0].headingText.length).toBe(
      200
    )
    expect(sanitizePlainText('a😀b', 2)).toBe('a😀')
  })

  test('sanitizes tocId while keeping raw heading node intact, clamps level, and supports includeText: false', () => {
    const forged = {
      ...heading(1, 'Title'),
      attrs: { level: 1, 'toc-id': 'ok\nhttps://evil.example' }
    }
    const [sec] = segmentSections(doc(forged))
    expect(sec.tocId).toBe('ok https://evil.example')
    expect((sec.heading?.attrs as Record<string, unknown>)['toc-id']).toBe(
      'ok\nhttps://evil.example'
    )

    const deep = { ...heading(1, 'Title'), attrs: { level: 1e9 } }
    expect(segmentSections(doc(deep))[0].level).toBe(6)

    const noText = segmentSections(doc(heading(2, 'Heading text', 'h2'), para(text('body'))), {
      includeText: false
    })
    expect(noText[0].headingText).toBe('')
    expect(noText[0].tocId).toBe('h2')
    expect(noText[0].level).toBe(2)
    expect(blockText(noText[0].nodes, ' ')).toBe('body')
  })
})

describe('parseSectionPrints and diffSectionPrints', () => {
  const prints = (s: Record<string, string>, v = SECTION_PRINT_VERSION) => ({ v, s })

  test('detects modified and added headings, skips Preamble, and suppresses re-keys', () => {
    const anchor = prints({
      [PREAMBLE_SECTION_KEY]: 'preamble-old',
      'sec-same': 'h-same',
      'sec-edited': 'h-old',
      'sec-old-key': 'h-rekeyed'
    })
    const head = prints({
      [PREAMBLE_SECTION_KEY]: 'preamble-new',
      'sec-same': 'h-same',
      'sec-edited': 'h-new',
      'sec-new-key': 'h-rekeyed',
      'sec-added': 'h-fresh'
    })

    expect(diffSectionPrints(anchor, head)).toEqual(['sec-edited', 'sec-added'])
    expect(isRekeyedSectionPrint('h-rekeyed', anchor, head)).toBe(true)
    expect(isRekeyedSectionPrint('h-fresh', anchor, head)).toBe(false)
  })

  test('returns null on form-version mismatch and rejects malformed stored payloads', () => {
    expect(diffSectionPrints(prints({ a: '1' }, '1:a'), prints({ a: '2' }, '2:a'))).toBeNull()
    expect(parseSectionPrints(null)).toBeNull()
    expect(parseSectionPrints({ v: '', s: {} })).toBeNull()
    expect(parseSectionPrints({ v: '1', s: { a: 123 } })).toBeNull()
    expect(parseSectionPrints(prints({ h1: 'abc' }))).toEqual(prints({ h1: 'abc' }))
  })
})
