import { describe, expect, test } from 'bun:test'

import { clampChangeWindowStart } from '../../../../lib/email/digest'
import type { ProfileLite } from '../../../../lib/profiles'
import type { DocumentChangesResult, SectionNode } from '../../../document-changes/types'
import {
  formatChanges,
  formatContributorsLine,
  projectChangedSections,
  resolveChangesSince
} from '../../domain/formatChanges'

const DAY = 24 * 60 * 60 * 1000
const NOW = new Date('2026-11-15T12:00:00.000Z')
const APP = 'https://docs.example'

const sectionNode = (over: Partial<SectionNode> & { text: string }): SectionNode => ({
  tocId: null,
  level: 2,
  status: 'modified',
  magnitude: { wordsAdded: 5, wordsRemoved: 2, blocksBefore: 2, blocksAfter: 3 },
  children: [],
  ...over
})

const makeProfile = (over: Partial<ProfileLite> & { id: string }): ProfileLite => ({
  avatar_url: null,
  avatar_updated_at: null,
  full_name: 'Full Name Should Never Appear',
  display_name: null,
  ...over
})

describe('clampChangeWindowStart & resolveChangesSince', () => {
  test('uses Last left unclamped when inside retention window', () => {
    const lastLeft = new Date(NOW.getTime() - 2 * DAY)
    const resolved = resolveChangesSince({ lastLeft, now: NOW, retentionDays: 30 })
    expect(resolved).toEqual({
      ok: true,
      since: lastLeft,
      fromLastLeft: true
    })
  })

  test('clamps stale Last left to retention floor and sets fromLastLeft false', () => {
    const stale = new Date(NOW.getTime() - 90 * DAY)
    const floor = new Date(NOW.getTime() - 30 * DAY)
    expect(clampChangeWindowStart(stale, NOW, 30).getTime()).toBe(floor.getTime())
    const resolved = resolveChangesSince({ lastLeft: stale, now: NOW, retentionDays: 30 })
    expect(resolved).toEqual({
      ok: true,
      since: floor,
      fromLastLeft: false
    })
  })

  test('clamps explicit since to floor and clamps future since to now', () => {
    const staleIso = new Date(NOW.getTime() - 60 * DAY).toISOString()
    const floor = new Date(NOW.getTime() - 30 * DAY)
    expect(
      resolveChangesSince({
        explicitSince: staleIso,
        lastLeft: null,
        now: NOW,
        retentionDays: 30
      })
    ).toEqual({
      ok: true,
      since: floor,
      fromLastLeft: false
    })

    const futureIso = new Date(NOW.getTime() + 5 * DAY).toISOString()
    expect(
      resolveChangesSince({
        explicitSince: futureIso,
        lastLeft: null,
        now: NOW,
        retentionDays: 30
      })
    ).toEqual({
      ok: true,
      since: NOW,
      fromLastLeft: false
    })

    // retentionDays === 0 disables the retention floor.
    expect(clampChangeWindowStart(new Date(staleIso), NOW, 0).toISOString()).toBe(staleIso)
  })

  test('reports missing-last-left when neither explicit since nor Last left exists', () => {
    expect(resolveChangesSince({ lastLeft: null, now: NOW, retentionDays: 30 })).toEqual({
      ok: false,
      reason: 'missing-last-left'
    })
  })
})

describe('projectChangedSections', () => {
  test('skips unchanged and nameless rows, keeps Preamble Introduction and removed links to doc URL, and walks children', () => {
    const tree: SectionNode[] = [
      sectionNode({
        text: 'Introduction',
        level: 0,
        tocId: null,
        status: 'modified',
        excerpt: 'Updated intro'
      }),
      sectionNode({
        text: '   ',
        tocId: 'blank-1',
        status: 'modified'
      }),
      sectionNode({
        text: 'Unchanged Parent',
        tocId: 'parent-1',
        status: 'unchanged',
        children: [
          sectionNode({
            text: 'Changed Child',
            level: 3,
            tocId: 'child-1',
            status: 'added',
            magnitude: null,
            excerpt: 'Formatting tweak'
          })
        ]
      }),
      sectionNode({
        text: 'Removed Budget',
        tocId: 'old-budget',
        status: 'removed',
        removedExcerpt: 'Old numbers'
      })
    ]

    const projected = projectChangedSections(tree, { slug: 'offsite', appUrl: APP })
    expect(projected.total).toBe(3)
    expect(projected.sections).toEqual([
      {
        status: 'modified',
        heading: 'Introduction',
        sectionId: null,
        url: 'https://docs.example/offsite',
        wordsAdded: 5,
        wordsRemoved: 2,
        excerpt: 'Updated intro'
      },
      {
        status: 'added',
        heading: 'Changed Child',
        sectionId: 'child-1',
        url: 'https://docs.example/offsite?id=child-1',
        wordsAdded: null,
        wordsRemoved: null,
        excerpt: 'Formatting tweak'
      },
      {
        status: 'removed',
        heading: 'Removed Budget',
        sectionId: null,
        url: 'https://docs.example/offsite',
        wordsAdded: 5,
        wordsRemoved: 2,
        removedExcerpt: 'Old numbers'
      }
    ])
  })

  test('caps projected sections at 50 while tracking the exact total', () => {
    const tree = Array.from({ length: 65 }, (_, index) =>
      sectionNode({ text: `Section ${index + 1}`, tocId: `sec-${index + 1}` })
    )
    const projected = projectChangedSections(tree, { slug: 'big', appUrl: APP })
    expect(projected.total).toBe(65)
    expect(projected.sections).toHaveLength(50)
    expect(projected.sections[0]?.sectionId).toBe('sec-1')
    expect(projected.sections[49]?.sectionId).toBe('sec-50')
  })
})

describe('formatContributorsLine', () => {
  test('uses display_name only, shows caller as you, and summarizes unnamed editors', () => {
    expect(formatContributorsLine([], 'u-caller')).toBeNull()
    expect(
      formatContributorsLine(
        [
          makeProfile({ id: 'u-caller', display_name: 'Caller Name' }),
          makeProfile({ id: 'u-ada', display_name: 'Ada' }),
          makeProfile({ id: 'u-anon-1', display_name: null, full_name: 'Secret Full Name' }),
          makeProfile({ id: 'u-anon-2', display_name: '   ' })
        ],
        'u-caller'
      )
    ).toBe('People who edited in this window: you, Ada and 2 others.')
  })

  test('caps listed contributor names at 20 and folds extra editors into others', () => {
    const people = [
      ...Array.from({ length: 24 }, (_, i) =>
        makeProfile({ id: `u-${i + 1}`, display_name: `User ${i + 1}` })
      ),
      makeProfile({ id: 'u-anon', display_name: null })
    ]
    const line = formatContributorsLine(people, 'u-other')
    const expectedFirst20 = Array.from({ length: 20 }, (_, i) => `User ${i + 1}`).join(', ')
    expect(line).toBe(`People who edited in this window: ${expectedFirst20} and 5 others.`)
  })
})

describe('formatChanges', () => {
  const frame = (slug: string, owned: boolean, text: string) =>
    `[FRAME ${slug} ${owned ? 'owned' : 'other'}]\n${text}\n[/FRAME]`

  test('frames headings/excerpts/names, omits documentId and runs, and enforces both 50-section and maxChars caps', () => {
    const sections = Array.from({ length: 55 }, (_, i) =>
      sectionNode({
        text: `Topic ${i + 1}`,
        tocId: `t-${i + 1}`,
        excerpt: `Changed line ${i + 1}`,
        runs: [{ kind: 'added', text: 'RAW_RUN_MUST_NOT_LEAK' }]
      })
    )
    const result: DocumentChangesResult = {
      documentId: 'SECRET_DOC_ID_12345',
      since: new Date(NOW.getTime() - DAY),
      until: NOW,
      baseline: { version: 1, createdAt: new Date(NOW.getTime() - DAY) },
      head: { version: 4, createdAt: new Date('2026-11-15T11:30:00.000Z') },
      changed: true,
      summary: {
        sectionsAdded: 0,
        sectionsRemoved: 0,
        sectionsModified: 55,
        sectionsMoved: 0,
        wordsAdded: 100,
        wordsRemoved: 20,
        versions: 3,
        triggers: ['websocket'],
        contributors: [makeProfile({ id: 'u-2', display_name: 'Ada' })]
      },
      sections
    }

    const full = formatChanges({
      slug: 'offsite',
      owned: true,
      appUrl: APP,
      since: result.since,
      fromLastLeft: true,
      result,
      callerSub: 'u-1',
      frameDocumentText: frame
    })

    expect(full).not.toContain('SECRET_DOC_ID_12345')
    expect(full).not.toContain('RAW_RUN_MUST_NOT_LEAK')
    expect(full).toContain('from_last_left: true')
    expect(full).toContain('[FRAME offsite owned]')
    expect(full).toContain('People who edited in this window: Ada.')
    expect(full).toContain('showing 50 of 55 changed sections (5 left out)')
    expect(full).toContain(
      'Up to the last save at 2026-11-15T11:30:00.000Z. Call read_document for live text.'
    )

    // Cap note must sit outside the data frame.
    const frameEnd = full.indexOf('[/FRAME]')
    expect(full.indexOf('showing 50 of 55')).toBeGreaterThan(frameEnd)

    // Tight maxChars cap cuts below 50 and reports exact kept count.
    const tight = formatChanges({
      slug: 'offsite',
      owned: false,
      appUrl: APP,
      since: result.since,
      fromLastLeft: false,
      result,
      callerSub: 'u-1',
      frameDocumentText: frame,
      maxChars: 350
    })
    expect(tight).toMatch(/showing [1-9]\d* of 55 changed sections/)
    expect(tight.indexOf('[Truncated:')).toBeGreaterThan(tight.indexOf('[/FRAME]'))
  })
})
