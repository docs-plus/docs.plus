import { describe, expect, test } from 'bun:test'

import { carryHeadingIds, headingRecords, pickHeadingIds } from './headingIds'
import type { PmJsonDoc, PmJsonNode } from './sections'

const h = (level: unknown, text: string, id?: unknown): PmJsonNode => ({
  type: 'heading',
  attrs: { level, ...(id !== undefined ? { 'toc-id': id } : {}) },
  content: text ? [{ type: 'text', text }] : []
})

const p = (text: string): PmJsonNode => ({
  type: 'paragraph',
  content: [{ type: 'text', text }]
})

const doc = (...content: PmJsonNode[]): PmJsonDoc => ({ type: 'doc', content })

describe('headingIds', () => {
  test('lockedIncoming keeps caller IDs verbatim and blocks other headings from stealing them', () => {
    const old = headingRecords(
      doc(h(1, 'Title', 'id-title'), h(2, 'Notes', 'id-notes'), h(2, 'Plan', 'id-plan'))
    )
    const incoming = headingRecords(doc(h(1, 'Title'), h(2, 'Notes', 'id-plan'), h(2, 'Plan')))

    const picked = pickHeadingIds(old, incoming, {
      reservedIds: new Set(['doc-root']),
      lockedIncoming: [null, 'id-plan', null]
    })

    expect(picked).toEqual(['id-title', 'id-plan', null])
  })

  test('reservedIds blocks table, nested, and document IDs from being carried', () => {
    const old = headingRecords(doc(h(1, 'Title', 'doc-root'), h(2, 'Data', 'table-1')))
    const incoming = headingRecords(doc(h(1, 'Title'), h(2, 'Data')))

    const picked = pickHeadingIds(old, incoming, {
      reservedIds: new Set(['doc-root', 'table-1'])
    })

    expect(picked).toEqual([null, null])
  })

  test('clamps invalid heading levels and rejects unusable toc-id values without stalling', () => {
    const old = headingRecords(
      doc(
        h(undefined, 'Broken level', 'valid-id-1'),
        h(99, 'Deep', 'bad\ncontrol'),
        h(2, 'Too long', 'x'.repeat(37)),
        p('Shared body')
      )
    )
    expect(old.map((r) => ({ level: r.level, id: r.id }))).toEqual([
      { level: 1, id: 'valid-id-1' },
      { level: 6, id: null },
      { level: 2, id: null }
    ])

    const carried = carryHeadingIds(
      doc(h(undefined, 'Broken level', 'valid-id-1'), h(2, 'Too long', 'x'.repeat(37))),
      doc(h(1, 'Broken level'), h(2, 'Too long'))
    )
    expect(carried.content?.map((n) => n.attrs?.['toc-id'])).toEqual(['valid-id-1', undefined])
  })
})
