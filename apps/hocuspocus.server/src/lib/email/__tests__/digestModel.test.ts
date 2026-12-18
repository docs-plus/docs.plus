import { describe, expect, test } from 'bun:test'

import { parseLastVisitStamp } from '../../changeWindow'
import { resolveContentChangeAudience } from '../../padLink'
import { sanitizePlainText } from '../../sanitizePlainText'
import { resolveAnchorDate, resolveDigestSince, resolveHeadingLabel } from '../digestModel'

const OWNER = 'owner-uuid'

describe('resolveHeadingLabel (zero Y.Doc decode)', () => {
  const fullCardData = {
    v: 1,
    blocks: [],
    outline: {
      title: 'Product Roadmap',
      titleId: 'title-toc-1',
      items: [
        { id: 'sec-pricing', level: 2, text: 'Pricing tiers', parent: -1, blocks: [] },
        { id: 'sec-launch', level: 2, text: 'Launch checklist', parent: -1, blocks: [] }
      ]
    }
  }

  test('resolves workspace chat, title heading, TOC items, legacy null, truncated TOC, and removed sections', () => {
    expect(resolveHeadingLabel(fullCardData, 'Doc1', 'Doc1')).toBe('Workspace chat')
    expect(resolveHeadingLabel(fullCardData, 'Doc1', 'title-toc-1')).toBe('Product Roadmap')
    expect(resolveHeadingLabel(fullCardData, 'Doc1', 'sec-pricing')).toBe('Pricing tiers')
    expect(resolveHeadingLabel(fullCardData, 'Doc1', 'deleted-toc-id')).toBe('Removed section')
    expect(resolveHeadingLabel(null, 'Doc1', 'sec-pricing')).toBeNull()
    expect(
      resolveHeadingLabel(
        { ...fullCardData, outline: { ...fullCardData.outline, truncated: true } },
        'Doc1',
        'beyond-200-id'
      )
    ).toBeNull()
  })
})

describe('resolveAnchorDate, parseLastVisitStamp, sanitizePlainText, and resolveContentChangeAudience', () => {
  test('anchors valid enqueuedAt stamps and falls back to now() on missing or invalid input', () => {
    const fallbackMs = Date.parse('2026-09-04T00:00:00.000Z')
    expect(resolveAnchorDate('2026-09-03T12:00:00.000Z', () => fallbackMs).toISOString()).toBe(
      '2026-09-03T12:00:00.000Z'
    )
    expect(resolveAnchorDate(undefined, () => fallbackMs).getTime()).toBe(fallbackMs)
    expect(resolveAnchorDate('not-a-date', () => fallbackMs).getTime()).toBe(fallbackMs)
  })

  test('parses valid Last left stamps and rejects absent or invalid values', () => {
    expect(parseLastVisitStamp(null)).toBeNull()
    expect(parseLastVisitStamp(undefined)).toBeNull()
    expect(parseLastVisitStamp('')).toBeNull()
    expect(parseLastVisitStamp('never')).toBeNull()
    expect(parseLastVisitStamp('2026-09-06T08:30:00.000Z')?.toISOString()).toBe(
      '2026-09-06T08:30:00.000Z'
    )
  })

  test('strips Bidi override/isolate controls and never splits surrogate pairs', () => {
    expect(sanitizePlainText('hello \u202Eworld\u2066!', 50)).toBe('hello world!')
    expect(sanitizePlainText('🎉🚀🔥✨💡', 3)).toBe('🎉🚀🔥')
  })

  test('enforces tombstone > public > owner > private-no-owner precedence', () => {
    expect(
      resolveContentChangeAudience({ deletedAt: null, isPrivate: false, ownerId: OWNER })
    ).toEqual({ kind: 'all' })
    expect(
      resolveContentChangeAudience({ deletedAt: null, isPrivate: true, ownerId: OWNER })
    ).toEqual({ kind: 'owner', onlyUser: OWNER })
    expect(
      resolveContentChangeAudience({ deletedAt: null, isPrivate: true, ownerId: null }).kind
    ).toBe('none')
    expect(
      resolveContentChangeAudience({
        deletedAt: new Date('2026-09-01T00:00:00.000Z'),
        isPrivate: false,
        ownerId: null
      }).kind
    ).toBe('none')
  })

  test('resolveDigestSince widens null-lastVisit window to carrierSince - 60s when earlier (#452)', () => {
    const now = new Date('2026-09-04T00:00:00.000Z')
    const earlierCarrier = new Date('2026-09-02T10:00:00.000Z')
    const laterCarrier = new Date('2026-09-03T10:00:00.000Z')
    const visit = new Date('2026-09-03T20:00:00.000Z')

    expect(resolveDigestSince(null, 'daily', now, 30, earlierCarrier).toISOString()).toBe(
      '2026-09-02T09:59:00.000Z'
    )
    expect(resolveDigestSince(null, 'daily', now, 30, laterCarrier).toISOString()).toBe(
      '2026-09-03T00:00:00.000Z'
    )
    expect(resolveDigestSince(visit, 'daily', now, 30, earlierCarrier).toISOString()).toBe(
      visit.toISOString()
    )
    expect(
      resolveDigestSince(null, 'daily', now, 30, new Date('2026-01-01T00:00:00.000Z')).toISOString()
    ).toBe('2026-08-05T00:00:00.000Z')
  })
})
