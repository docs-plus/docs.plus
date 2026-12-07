import { describe, expect, test } from 'bun:test'

import {
  canonicalHash,
  canonicalizeNode,
  canonicalSection,
  computeSectionPrints,
  hashSectionPrint,
  isUsableTocId,
  parseSectionPrints,
  PREAMBLE_SECTION_KEY,
  SECTION_PRINT_FORMAT_REV,
  SECTION_PRINT_VERSION,
  type SectionInput,
  sha256Base64Url,
  sha256Bytes,
  VOLATILE_BLOCK_ATTRS
} from './index'

const nodeSha256Hex = (input: string): string =>
  new Bun.CryptoHasher('sha256').update(input).digest('hex')

const bytesToHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')

const heading = (level: number, text: string, tocId?: string | null): Record<string, unknown> => ({
  type: 'heading',
  attrs: { level, ...(tocId !== undefined ? { 'toc-id': tocId } : {}) },
  ...(text ? { content: [{ type: 'text', text }] } : {})
})

const para = (...content: Record<string, unknown>[]): Record<string, unknown> => ({
  type: 'paragraph',
  ...(content.length > 0 ? { content } : {})
})

const textNode = (text: string, marks?: Record<string, unknown>[]): Record<string, unknown> => ({
  type: 'text',
  text,
  ...(marks ? { marks } : {})
})

describe('sha256', () => {
  test('matches FIPS 180-4 vectors and Bun.CryptoHasher across block boundaries and UTF-8', () => {
    const inputs = [
      '',
      'abc',
      'a'.repeat(55),
      'a'.repeat(56),
      'a'.repeat(63),
      'a'.repeat(64),
      'a'.repeat(65),
      'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
      'a'.repeat(512),
      '🧰 سلام 世界 café\nline 2'
    ]
    for (const input of inputs) {
      expect(bytesToHex(sha256Bytes(input))).toBe(nodeSha256Hex(input))
    }
  })

  test('encodes first 16 bytes as 22-char unpadded base64url matching Bun.CryptoHasher', () => {
    const input = 'section-normal-form-payload'
    const expectedBytes = new Bun.CryptoHasher('sha256').update(input).digest().subarray(0, 16)
    const expected = Buffer.from(expectedBytes).toString('base64url')
    const actual = sha256Base64Url(input, 16)
    expect(actual).toBe(expected)
    expect(actual).toHaveLength(22)
    expect(actual).toMatch(/^[A-Za-z0-9_-]{22}$/)
  })
})

describe('canonicalizeNode', () => {
  test('strips all VOLATILE_BLOCK_ATTRS and null/undefined attrs at every depth', () => {
    expect(VOLATILE_BLOCK_ATTRS.has('toc-id')).toBe(true)
    expect(VOLATILE_BLOCK_ATTRS.has('keyId')).toBe(true)
    expect(VOLATILE_BLOCK_ATTRS.has('colwidth')).toBe(true)

    const a = {
      type: 'tableCell',
      attrs: { colspan: 1, colwidth: [120], 'toc-id': 'id-1', keyId: 'k1', bg: null },
      content: [
        para(
          textNode('docs', [
            {
              type: 'hyperlink',
              attrs: { href: 'https://docs.plus', 'toc-id': 'm1', keyId: 'mk1' }
            }
          ])
        )
      ]
    }
    const b = {
      type: 'tableCell',
      attrs: { colwidth: [240], colspan: 1, 'toc-id': 'id-2', keyId: 'k2', extra: undefined },
      content: [
        para(
          textNode('docs', [
            { type: 'hyperlink', attrs: { href: 'https://docs.plus', 'toc-id': 'm2' } }
          ])
        )
      ]
    }
    expect(canonicalizeNode(a)).toEqual(canonicalizeNode(b))
    expect(canonicalHash(a)).toBe(canonicalHash(b))
    expect(canonicalizeNode({ type: 'paragraph', attrs: { paragraphStyle: null } })).toEqual({
      type: 'paragraph'
    })
  })

  test('recursively sorts nested attr objects', () => {
    const a = { type: 'image', attrs: { meta: { z: 2, a: { d: 4, c: 3 } }, src: 'x.png' } }
    const b = { type: 'image', attrs: { src: 'x.png', meta: { a: { c: 3, d: 4 }, z: 2 } } }
    expect(canonicalHash(a)).toBe(canonicalHash(b))
  })

  test('applies RFC normal form: sorts marks, drops empty text and content:[], merges equal-mark runs', () => {
    const fragmented = {
      type: 'paragraph',
      content: [
        textNode(''),
        textNode('hel', [{ type: 'italic' }, { type: 'bold' }]),
        textNode('', [{ type: 'strike' }]),
        textNode('lo', [{ type: 'bold' }, { type: 'italic' }]),
        textNode(' world', [])
      ]
    }
    const clean = {
      type: 'paragraph',
      content: [textNode('hello', [{ type: 'bold' }, { type: 'italic' }]), textNode(' world')]
    }
    expect(canonicalizeNode(fragmented)).toEqual(canonicalizeNode(clean))
    expect(canonicalizeNode({ type: 'paragraph', content: [] })).toEqual({ type: 'paragraph' })
    expect(canonicalizeNode({ type: 'paragraph', content: [textNode('')] })).toEqual({
      type: 'paragraph'
    })
  })

  test('keeps adjacent text nodes separate when marks differ', () => {
    const mixed = para(textNode('hello ', [{ type: 'bold' }]), textNode('world'))
    const result = canonicalizeNode(mixed) as { content: unknown[] }
    expect(result.content).toHaveLength(2)
  })
})

describe('canonicalSection and computeSectionPrints', () => {
  test('SECTION_PRINT_VERSION includes format rev and sorted VOLATILE_BLOCK_ATTRS', () => {
    expect(SECTION_PRINT_VERSION).toBe(`${SECTION_PRINT_FORMAT_REV}:colwidth,keyId,toc-id`)
  })

  test('canonicalSection ignores volatile attrs and edit-history splits, but detects real edits', () => {
    const base: SectionInput = {
      tocId: 'sec-1',
      heading: heading(2, 'Overview', 'sec-1'),
      nodes: [para(textNode('Hello world'))]
    }
    const volatileOnly: SectionInput = {
      tocId: 'sec-2',
      heading: heading(2, 'Overview', 'sec-2'),
      nodes: [para(textNode('Hello '), textNode(''), textNode('world'))]
    }
    const levelChanged: SectionInput = {
      tocId: 'sec-1',
      heading: heading(3, 'Overview', 'sec-1'),
      nodes: [para(textNode('Hello world'))]
    }
    const markChanged: SectionInput = {
      tocId: 'sec-1',
      heading: heading(2, 'Overview', 'sec-1'),
      nodes: [para(textNode('Hello ', [{ type: 'bold' }]), textNode('world'))]
    }
    const textChanged: SectionInput = {
      tocId: 'sec-1',
      heading: heading(2, 'Overview', 'sec-1'),
      nodes: [para(textNode('Hello planet'))]
    }

    expect(canonicalSection(base)).toBe(canonicalSection(volatileOnly))
    expect(hashSectionPrint(base)).toBe(hashSectionPrint(volatileOnly))
    expect(canonicalSection(base)).not.toBe(canonicalSection(levelChanged))
    expect(canonicalSection(base)).not.toBe(canonicalSection(markChanged))
    expect(canonicalSection(base)).not.toBe(canonicalSection(textChanged))
  })

  test('isUsableTocId enforces 1..36 well-formed chars without control characters', () => {
    expect(isUsableTocId('abc-123_456')).toBe(true)
    expect(isUsableTocId('a'.repeat(36))).toBe(true)
    expect(isUsableTocId('')).toBe(false)
    expect(isUsableTocId('a'.repeat(37))).toBe(false)
    expect(isUsableTocId('ok\nhttps://evil.example')).toBe(false)
    expect(isUsableTocId('bad\u0000id')).toBe(false)
    expect(isUsableTocId('bad\u007fid')).toBe(false)
    expect(isUsableTocId('bad\u0085id')).toBe(false)
    expect(isUsableTocId('lone\ud800high')).toBe(false)
    expect(isUsableTocId('lone\udc00low')).toBe(false)
    expect(isUsableTocId('valid-😀-id')).toBe(true)
  })

  test('computeSectionPrints includes Preamble, drops empty/duplicate/invalid toc-ids, and enforces cap', () => {
    const sections: SectionInput[] = [
      { tocId: null, heading: null, nodes: [para(textNode('Preamble line'))] },
      { tocId: 'good-1', heading: heading(1, 'Intro', 'good-1'), nodes: [para(textNode('Body'))] },
      { tocId: 'empty-1', heading: heading(2, '', 'empty-1'), nodes: [] },
      { tocId: 'dup-1', heading: heading(2, 'First dup', 'dup-1'), nodes: [para(textNode('A'))] },
      { tocId: 'dup-1', heading: heading(2, 'Second dup', 'dup-1'), nodes: [para(textNode('B'))] },
      {
        tocId: 'sanitized-bad',
        heading: heading(2, 'Forged', 'bad\nnewline'),
        nodes: [para(textNode('X'))]
      },
      {
        tocId: '__proto__',
        heading: heading(2, 'Proto', '__proto__'),
        nodes: [para(textNode('Safe'))]
      }
    ]

    const prints = computeSectionPrints(sections)
    expect(prints).not.toBeNull()
    expect(prints?.v).toBe(SECTION_PRINT_VERSION)
    expect(Object.keys(prints!.s).sort()).toEqual([PREAMBLE_SECTION_KEY, '__proto__', 'good-1'])
    expect(prints!.s[PREAMBLE_SECTION_KEY]).toBe(hashSectionPrint(sections[0]))
    expect(prints!.s['good-1']).toBe(hashSectionPrint(sections[1]))
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()

    expect(computeSectionPrints(sections, { maxSections: 3 })).toBeNull()
  })

  test('computeSectionPrints emits order hash o so pure reorders differ and parseSectionPrints accepts optional o', () => {
    const a: SectionInput = {
      tocId: 'sec-a',
      heading: heading(2, 'Alpha', 'sec-a'),
      nodes: [para(textNode('First'))]
    }
    const b: SectionInput = {
      tocId: 'sec-b',
      heading: heading(2, 'Beta', 'sec-b'),
      nodes: [para(textNode('Second'))]
    }

    const ab = computeSectionPrints([a, b])
    const ba = computeSectionPrints([b, a])
    expect(ab?.o).toBeTruthy()
    expect(ba?.o).toBeTruthy()
    expect(ab?.s).toEqual(ba?.s)
    expect(ab?.o).not.toBe(ba?.o)

    expect(parseSectionPrints({ v: SECTION_PRINT_VERSION, s: { 'sec-a': 'hash-a' } })).toEqual({
      v: SECTION_PRINT_VERSION,
      s: { 'sec-a': 'hash-a' }
    })
    expect(parseSectionPrints(ab)).toEqual(ab)
    expect(
      parseSectionPrints({ v: SECTION_PRINT_VERSION, s: { 'sec-a': 'hash-a' }, o: '' })
    ).toBeNull()
    expect(
      parseSectionPrints({ v: SECTION_PRINT_VERSION, s: { 'sec-a': 'hash-a' }, o: 42 })
    ).toBeNull()
  })
})
