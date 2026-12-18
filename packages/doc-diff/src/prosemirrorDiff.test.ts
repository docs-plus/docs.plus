import { describe, expect, test } from 'bun:test'
import { ChangeSet, simplifyChanges } from '@tiptap/pm/changeset'
import { type Node as PMNode, Schema } from '@tiptap/pm/model'
import { StepMap } from '@tiptap/pm/transform'

import {
  buildBlockRanges,
  buildDiffTokenEncoder,
  diffDocRanges,
  matchBlocks,
  matchDocBlocks,
  sanitizePlainText
} from './index'

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*', attrs: { keyId: { default: null } } },
    heading: {
      group: 'block',
      content: 'inline*',
      attrs: { level: { default: 1 }, 'toc-id': { default: null } }
    },
    image: {
      group: 'inline',
      inline: true,
      atom: true,
      attrs: { src: { default: '' }, keyId: { default: null }, meta: { default: null } }
    },
    table: { group: 'block', content: 'tableRow+' },
    tableRow: { content: 'tableCell+' },
    tableCell: {
      content: 'block+',
      attrs: { colspan: { default: 1 }, colwidth: { default: null } }
    },
    text: { group: 'inline' }
  },
  marks: {
    strong: {},
    italic: {},
    link: { attrs: { href: { default: '' }, 'toc-id': { default: null } } }
  }
})

const makeDoc = (content: Record<string, unknown>[]): PMNode =>
  schema.nodeFromJSON({ type: 'doc', content })

const p = (...pieces: (string | Record<string, unknown>)[]) => ({
  type: 'paragraph',
  content: pieces.map((piece) =>
    typeof piece === 'string' ? { type: 'text', text: piece } : piece
  )
})

const h = (level: number, text: string, tocId: string | null = null) => ({
  type: 'heading',
  attrs: { level, 'toc-id': tocId },
  content: text ? [{ type: 'text', text }] : []
})

const monolithicChanges = (docA: PMNode, docB: PMNode) =>
  simplifyChanges(
    ChangeSet.create(docA, undefined, buildDiffTokenEncoder()).addSteps(
      docB,
      [new StepMap([0, docA.content.size, docB.content.size])],
      [0]
    ).changes,
    docB
  ).map((c) => ({ fromA: c.fromA, toA: c.toA, fromB: c.fromB, toB: c.toB }))

describe('buildDiffTokenEncoder and diffDocRanges parity', () => {
  test('matches monolithic ChangeSet on insert, delete, replace, marks, href, heading level, and splits', () => {
    const cases: [string, PMNode, PMNode][] = [
      ['insert', makeDoc([p('one two')]), makeDoc([p('one two three')])],
      ['delete', makeDoc([p('one two three')]), makeDoc([p('one two')])],
      ['replace', makeDoc([p('the quick fox')]), makeDoc([p('the slow fox')])],
      [
        'mark added',
        makeDoc([p('hello world')]),
        makeDoc([p('hello ', { type: 'text', text: 'world', marks: [{ type: 'strong' }] })])
      ],
      [
        'link href changed',
        makeDoc([
          p({
            type: 'text',
            text: 'the docs',
            marks: [{ type: 'link', attrs: { href: 'https://a.test' } }]
          })
        ]),
        makeDoc([
          p({
            type: 'text',
            text: 'the docs',
            marks: [{ type: 'link', attrs: { href: 'https://b.test' } }]
          })
        ])
      ],
      ['heading level changed', makeDoc([h(2, 'Section', 's1')]), makeDoc([h(3, 'Section', 's1')])],
      ['paragraph split', makeDoc([p('hello world')]), makeDoc([p('hello'), p('world')])]
    ]

    for (const [, docA, docB] of cases) {
      const result = diffDocRanges(docA, docB)
      expect(result.coarse).toBe(false)
      expect(result.changes).toEqual(monolithicChanges(docA, docB))
    }

    // Heading level edit keeps a single 1-pos node-start span so compareDecorations paints node attr.
    const levelDiff = diffDocRanges(
      makeDoc([h(2, 'Section', 's1')]),
      makeDoc([h(3, 'Section', 's1')])
    )
    expect(levelDiff.changes).toEqual([{ fromA: 0, toA: 1, fromB: 0, toB: 1 }])
  })

  test('ignores volatile attrs (toc-id, keyId, colwidth) and nested attr key order', () => {
    const tableOf = (colwidth: number[]) => ({
      type: 'table',
      content: [
        {
          type: 'tableRow',
          content: [{ type: 'tableCell', attrs: { colwidth }, content: [p('Cell')] }]
        }
      ]
    })
    const docA = makeDoc([
      h(2, 'Section', 'toc-a'),
      {
        type: 'paragraph',
        attrs: { keyId: 'k-a' },
        content: [
          { type: 'image', attrs: { src: 'x.png', keyId: 'img-a', meta: { b: 2, a: 1 } } },
          {
            type: 'text',
            text: 'link',
            marks: [{ type: 'link', attrs: { href: 'https://x.test', 'toc-id': 'l-a' } }]
          }
        ]
      },
      tableOf([120])
    ])
    const docB = makeDoc([
      h(2, 'Section', 'toc-b'),
      {
        type: 'paragraph',
        attrs: { keyId: 'k-b' },
        content: [
          { type: 'image', attrs: { src: 'x.png', keyId: 'img-b', meta: { a: 1, b: 2 } } },
          {
            type: 'text',
            text: 'link',
            marks: [{ type: 'link', attrs: { href: 'https://x.test', 'toc-id': 'l-b' } }]
          }
        ]
      },
      tableOf([260])
    ])

    expect(diffDocRanges(docA, docB)).toEqual({ changes: [], coarse: false })
  })

  test('widens split surrogate pairs across shared-half and adjacent emoji swaps (#453)', () => {
    const highShared = diffDocRanges(
      makeDoc([p('📍 House London')]),
      makeDoc([p('📌 House London')])
    )
    expect(highShared.changes).toHaveLength(1)
    expect(
      makeDoc([p('📍 House London')]).textBetween(
        highShared.changes[0].fromA,
        highShared.changes[0].toA
      )
    ).toBe('📍')
    expect(
      makeDoc([p('📌 House London')]).textBetween(
        highShared.changes[0].fromB,
        highShared.changes[0].toB
      )
    ).toBe('📌')

    const lowSharedA = makeDoc([p('\uD83D\uDC00 alpha')])
    const lowSharedB = makeDoc([p('\uD83E\uDC00 alpha')])
    const lowShared = diffDocRanges(lowSharedA, lowSharedB)
    expect(lowShared.changes).toHaveLength(1)
    expect(lowSharedA.textBetween(lowShared.changes[0].fromA, lowShared.changes[0].toA)).toBe(
      '\uD83D\uDC00'
    )
    expect(lowSharedB.textBetween(lowShared.changes[0].fromB, lowShared.changes[0].toB)).toBe(
      '\uD83E\uDC00'
    )

    const adjacentA = makeDoc([p('📍📍 end')])
    const adjacentB = makeDoc([p('📌📎 end')])
    const adjacent = diffDocRanges(adjacentA, adjacentB)
    expect(adjacent.changes).toHaveLength(1)
    expect(adjacentA.textBetween(adjacent.changes[0].fromA, adjacent.changes[0].toA)).toBe('📍📍')
    expect(adjacentB.textBetween(adjacent.changes[0].fromB, adjacent.changes[0].toB)).toBe('📌📎')

    expect(sanitizePlainText('\uDCCDhello\uD83D', 20)).toBe('hello')
  })

  test('widens split surrogate pairs when simplify is false', () => {
    const docA = makeDoc([p('📍 House London')])
    const docB = makeDoc([p('📌 House London')])
    const result = diffDocRanges(docA, docB, { simplify: false })
    expect(result.changes).toHaveLength(1)
    expect(docA.textBetween(result.changes[0].fromA, result.changes[0].toA)).toBe('📍')
    expect(docB.textBetween(result.changes[0].fromB, result.changes[0].toB)).toBe('📌')
  })
})

describe('matchBlocks', () => {
  const keys = (...hashes: string[]) => hashes.map((hash) => ({ hash, nodeType: 'paragraph' }))

  test('reports moved blocks as one removal and one addition in either direction', () => {
    const back = matchBlocks(keys('a', 'b', 'c', 'd'), keys('a', 'c', 'b', 'd'))
    expect(back.matches.filter((m) => m.kind !== 'unchanged')).toEqual([
      { kind: 'removed', a: 1 },
      { kind: 'added', b: 2 }
    ])

    const forward = matchBlocks(keys('a', 'b', 'c', 'd', 'e'), keys('a', 'd', 'b', 'c', 'e'))
    expect(forward.matches.filter((m) => m.kind !== 'unchanged')).toEqual([
      { kind: 'added', b: 1 },
      { kind: 'removed', a: 3 }
    ])
  })

  test('gates zipAdjacentRuns on nodeType and sets coarse past maxCells', () => {
    const mixed = matchBlocks(
      [{ hash: 'x', nodeType: 'paragraph' }],
      [{ hash: 'y', nodeType: 'heading' }]
    )
    expect(mixed.matches).toEqual([
      { kind: 'removed', a: 0 },
      { kind: 'added', b: 0 }
    ])

    const a = keys('a0', 'a1', 'a2', 'a3')
    const b = keys('b0', 'b1', 'b2', 'b3')
    const coarse = matchBlocks(a, b, 10)
    expect(coarse.coarse).toBe(true)
    expect(coarse.matches.every((m) => m.kind !== 'changed')).toBe(true)
  })
})

describe('diffDocRanges block sharding (>5,000 tokens)', () => {
  test('diffs >12,000 tokens across 200 edited blocks accurately without hitting MAX_DIFF_SIZE bailout', () => {
    const blocksA = Array.from({ length: 200 }, (_, i) =>
      p(`Paragraph ${i} shared prefix text before oldtoken${i} shared suffix content here.`)
    )
    const blocksB = Array.from({ length: 200 }, (_, i) =>
      p(`Paragraph ${i} shared prefix text before newvalue${i} shared suffix content here.`)
    )
    const docA = makeDoc(blocksA)
    const docB = makeDoc(blocksB)
    expect(docA.content.size).toBeGreaterThan(12_000)

    const started = performance.now()
    const result = diffDocRanges(docA, docB)
    const elapsedMs = performance.now() - started

    expect(result.coarse).toBe(false)
    expect(result.changes).toHaveLength(200)
    expect(elapsedMs).toBeLessThan(1_000)
    expect(docA.textBetween(result.changes[0].fromA, result.changes[0].toA)).toBe('oldtoken0')
    expect(docB.textBetween(result.changes[0].fromB, result.changes[0].toB)).toBe('newvalue0')
    expect(docA.textBetween(result.changes[199].fromA, result.changes[199].toA)).toBe('oldtoken199')
    expect(docB.textBetween(result.changes[199].fromB, result.changes[199].toB)).toBe('newvalue199')
  })

  test('recurses into a >15,000-token table and isolates one edited cell accurately', () => {
    const row = (i: number, text: string) => ({
      type: 'tableRow',
      content: [
        { type: 'tableCell', content: [p(`Row ${i} column alpha value`)] },
        { type: 'tableCell', content: [p(text)] }
      ]
    })
    const rowsA = Array.from({ length: 300 }, (_, i) => row(i, `Cell beta payload ${i}`))
    const rowsB = rowsA.map((r, i) => (i === 250 ? row(i, 'Cell beta EDITED 250') : r))

    const docA = makeDoc([{ type: 'table', content: rowsA }])
    const docB = makeDoc([{ type: 'table', content: rowsB }])
    expect(docA.content.size).toBeGreaterThan(15_000)

    const result = diffDocRanges(docA, docB)
    expect(result.coarse).toBe(false)
    expect(result.changes).toHaveLength(1)
    expect(docA.textBetween(result.changes[0].fromA, result.changes[0].toA)).toBe('payload')
    expect(docB.textBetween(result.changes[0].fromB, result.changes[0].toB)).toBe('EDITED')
  })

  test('handles a single >10,000-char paragraph: exact on localized edit, bounded coarse on full rewrite', () => {
    const pad = 'word '.repeat(1_200)
    const localized = diffDocRanges(
      makeDoc([p(`${pad}alpha ${pad}`)]),
      makeDoc([p(`${pad}omega ${pad}`)])
    )
    expect(localized.coarse).toBe(false)
    expect(localized.changes).toHaveLength(1)

    const docA = makeDoc([p(`startA ${'x '.repeat(2_000)}endA`)])
    const docB = makeDoc([p(`startB ${'x '.repeat(2_000)}endB`)])
    const started = performance.now()
    const rewrite = diffDocRanges(docA, docB, { maxBlockTokens: 2_500 })
    expect(performance.now() - started).toBeLessThan(200)
    expect(rewrite.coarse).toBe(true)
    expect(rewrite.changes).toHaveLength(1)
    expect(
      docA.textBetween(rewrite.changes[0].fromA, rewrite.changes[0].toA).startsWith('startA')
    ).toBe(true)
    expect(
      docB.textBetween(rewrite.changes[0].fromB, rewrite.changes[0].toB).endsWith('endB')
    ).toBe(true)
  })

  test('supports section-scoped rangeA/rangeB diffing in full-document coordinates', () => {
    const docA = makeDoc([h(1, 'First', 's1'), p('alpha old'), h(2, 'Second', 's2'), p('beta old')])
    const docB = makeDoc([
      h(1, 'First', 's1'),
      p('alpha changed'),
      h(2, 'Second', 's2'),
      p('beta changed')
    ])

    const sec2StartA = docA.child(0).nodeSize + docA.child(1).nodeSize
    const sec2StartB = docB.child(0).nodeSize + docB.child(1).nodeSize
    const scoped = diffDocRanges(docA, docB, {
      rangeA: { from: sec2StartA, to: docA.content.size },
      rangeB: { from: sec2StartB, to: docB.content.size }
    })

    expect(scoped.coarse).toBe(false)
    expect(scoped.changes).toHaveLength(1)
    expect(docA.textBetween(scoped.changes[0].fromA, scoped.changes[0].toA)).toBe('old')
    expect(docB.textBetween(scoped.changes[0].fromB, scoped.changes[0].toB)).toBe('changed')
    expect(scoped.changes[0].fromB).toBeGreaterThanOrEqual(sec2StartB)

    // Empty baseline range (`not in baseline`) emits one full insertion over rangeB.
    const addedOnly = diffDocRanges(docA, docB, {
      rangeA: { from: 0, to: 0 },
      rangeB: { from: sec2StartB, to: docB.content.size }
    })
    expect(addedOnly.changes).toEqual([
      { fromA: 0, toA: 0, fromB: sec2StartB, toB: docB.content.size }
    ])
  })
})

describe('buildBlockRanges', () => {
  test('returns doc-relative ranges matching node types and null on mismatch', () => {
    const doc = makeDoc([h(1, 'Title', 't1'), p('Body')])
    const ranges = buildBlockRanges(doc, ['heading', 'paragraph'])
    expect(ranges).toEqual([
      { from: 0, to: doc.child(0).nodeSize },
      { from: doc.child(0).nodeSize, to: doc.content.size }
    ])
    expect(buildBlockRanges(doc, ['heading'])).toBeNull()
    expect(buildBlockRanges(doc, ['paragraph', 'heading'])).toBeNull()
  })
})

describe('matchDocBlocks', () => {
  test('coalesces adjacent text nodes whose marks differ only in volatile attrs (toc-id)', () => {
    const fragmented = makeDoc([
      p(
        {
          type: 'text',
          text: 'hel',
          marks: [{ type: 'link', attrs: { href: 'https://docs.plus', 'toc-id': 'id-1' } }]
        },
        {
          type: 'text',
          text: 'lo',
          marks: [{ type: 'link', attrs: { href: 'https://docs.plus', 'toc-id': 'id-2' } }]
        }
      )
    ])
    const merged = makeDoc([
      p({
        type: 'text',
        text: 'hello',
        marks: [{ type: 'link', attrs: { href: 'https://docs.plus', 'toc-id': 'id-3' } }]
      })
    ])

    // ProseMirror kept the two fragmented text nodes separate because raw toc-id attrs differed.
    expect(fragmented.child(0).childCount).toBe(2)
    expect(merged.child(0).childCount).toBe(1)

    const result = matchDocBlocks(fragmented, merged)
    expect(result.matches).toEqual([{ kind: 'unchanged', a: 0, b: 0 }])
    expect(result.coarse).toBe(false)
    expect(diffDocRanges(fragmented, merged)).toEqual({ changes: [], coarse: false })
  })

  test('shares one token encoder across before and after regardless of mark appearance order', () => {
    const before = makeDoc([
      p({ type: 'text', text: 'first', marks: [{ type: 'strong' }] }),
      p({ type: 'text', text: 'second', marks: [{ type: 'italic' }] })
    ])
    const after = makeDoc([
      p({ type: 'text', text: 'second', marks: [{ type: 'italic' }] }),
      p({ type: 'text', text: 'first', marks: [{ type: 'strong' }] })
    ])

    const result = matchDocBlocks(before, after)
    expect(result.matches.filter((m) => m.kind === 'unchanged')).toHaveLength(1)
    expect(result.startsA).toEqual([0, before.child(0).nodeSize])
    expect(result.startsB).toEqual([0, after.child(0).nodeSize])
    expect(result.blocksBefore).toBe(2)
    expect(result.blocksAfter).toBe(2)
  })
})
