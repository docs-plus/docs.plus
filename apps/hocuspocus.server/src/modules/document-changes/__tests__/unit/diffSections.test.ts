import { buildDigestEmail } from '@docs.plus/email-templates'
import { TiptapTransformer } from '@hocuspocus/transformer'
import { describe, expect, test } from 'bun:test'
import * as Y from 'yjs'

import { migrationExtensions } from '../../../../lib/migration-extensions'
import { readContent } from '../../../document-content/domain/readContent'
import type { TiptapDocJson } from '../../../document-content/types'
import { capRuns } from '../../domain/buildChangeRuns'
import { buildSectionTree } from '../../domain/buildSectionTree'
import { compareDocs } from '../../domain/compareDocs'
import { EXCERPT_MAX_CHARS, WHOLE_SECTION_RUN_MAX_CHARS } from '../../types'
import { BOLD, doc, heading, link, para, text } from '../fixtures'

const changesOf = (before: TiptapDocJson, after: TiptapDocJson) =>
  compareDocs(before, after, () => {}).sections

// A Settings replace writes a new `keyId` on every picture and, before ids were carried,
// a new `toc-id` on every heading. Neither is an edit.
describe('diffSections — regenerated attributes are not an edit', () => {
  const picture = (keyId: string) => ({
    type: 'image',
    attrs: { src: 'https://media.test/a.png', keyId }
  })

  test('a section that differs only by keyId and toc-id is unchanged', () => {
    const changes = changesOf(
      doc(heading(1, 'Start', 'old'), para(text('Body')), picture('key-one')),
      doc(heading(1, 'Start', 'new'), para(text('Body')), picture('key-two'))
    )
    expect(changes.map((change) => change.status)).toEqual(['unchanged'])
  })

  test('a section with a different picture is not unchanged', () => {
    const changes = changesOf(
      doc(heading(1, 'Start', 'same'), {
        type: 'image',
        attrs: { src: 'https://media.test/a.png' }
      }),
      doc(heading(1, 'Start', 'same'), {
        type: 'image',
        attrs: { src: 'https://media.test/b.png' }
      })
    )
    expect(changes.map((change) => change.status)).toEqual(['modified'])
  })
})

// The changeset's default token encoder keys a character on its code and a node
// on its type name, so it reads neither marks nor attributes. Each edit below is
// real, deep-compares as different, and then reports zero changes to quantify.
// Reclassifying any of them as unchanged drops a real edit from the digest.
describe('diffSections — a formatting edit is modified with no magnitude', () => {
  const cases: [string, TiptapDocJson, TiptapDocJson][] = [
    [
      'bold added to existing words',
      doc(heading(1, 'Title', 't1'), para(text('hello world'))),
      doc(heading(1, 'Title', 't1'), para(text('hello '), text('world', BOLD)))
    ],
    [
      'a changed link address under unchanged words',
      doc(heading(1, 'Title', 't1'), para(text('the docs', link('https://a.example')))),
      doc(heading(1, 'Title', 't1'), para(text('the docs', link('https://b.example'))))
    ],
    [
      'a heading moved from level 2 to level 3',
      doc(heading(1, 'Title', 't1'), heading(2, 'Section', 's1'), para(text('body'))),
      doc(heading(1, 'Title', 't1'), heading(3, 'Section', 's1'), para(text('body')))
    ]
  ]

  for (const [name, before, after] of cases) {
    test(name, () => {
      const changed = changesOf(before, after).filter((s) => s.status !== 'unchanged')
      expect(changed).toHaveLength(1)
      expect(changed[0].status).toBe('modified')
      expect(changed[0].magnitude).toBeNull()
    })
  }
})

describe('diffSections', () => {
  test('a toc-id rewrite is unchanged, which the first browser open performs', () => {
    const stamped = (id: string) => doc(heading(1, 'Title', id), para(text('body')))
    expect(changesOf(stamped('aaa'), stamped('zzz')).map((s) => s.status)).toEqual(['unchanged'])
  })

  test('counts the words an edit really added', () => {
    const [section] = changesOf(
      doc(heading(1, 'Title', 't1'), para(text('one two three'))),
      doc(heading(1, 'Title', 't1'), para(text('one two three')), para(text('four five six seven')))
    )
    expect(section.status).toBe('modified')
    expect(section.magnitude).toEqual({
      wordsAdded: 4,
      wordsRemoved: 0,
      blocksBefore: 2,
      blocksAfter: 3
    })
  })

  test('an added section counts every word it brought', () => {
    const added = changesOf(
      doc(heading(1, 'Title', 't1')),
      doc(heading(1, 'Title', 't1'), heading(2, 'New', 'n1'), para(text('a b c')))
    ).find((s) => s.status === 'added')
    expect(added?.magnitude).toEqual({
      wordsAdded: 4,
      wordsRemoved: 0,
      blocksBefore: 0,
      blocksAfter: 2
    })
  })

  test('a removed section counts whole', () => {
    const removed = changesOf(
      doc(heading(1, 'Title', 't1'), heading(2, 'Old', 'o1'), para(text('a b'))),
      doc(heading(1, 'Title', 't1'))
    ).find((s) => s.status === 'removed')
    expect(removed?.magnitude?.wordsRemoved).toBe(3)
    expect(removed?.magnitude?.blocksAfter).toBe(0)
  })

  test('strips a newline from the excerpt, which would forge a line in a plain-text email', () => {
    const [section] = changesOf(
      doc(heading(1, 'Title', 't1'), para(text('body'))),
      doc(heading(1, 'Title', 't1'), para(text('body')), para(text('real\nForged entry')))
    )
    expect(section.excerpt).toBe('real Forged entry')
  })

  test('a changed sentence keeps the new words and the old words', () => {
    const [section] = changesOf(
      doc(heading(1, 'Title', 't1'), para(text('Hello alpha'))),
      doc(heading(1, 'Title', 't1'), para(text('Hello beta')))
    ).filter((row) => row.status === 'modified')
    expect(section.excerpt).toBe('beta')
    expect(section.removedExcerpt).toBe('alpha')
    expect(section.runs).toEqual([
      { kind: 'same', text: 'Hello ' },
      { kind: 'removed', text: 'alpha' },
      { kind: 'added', text: 'beta' }
    ])
  })

  test('a pure reorder is moved', () => {
    const changes = changesOf(
      doc(heading(1, 'A', 'a1'), heading(1, 'B', 'b1')),
      doc(heading(1, 'B', 'b1'), heading(1, 'A', 'a1'))
    )
    expect(changes.find((section) => section.text === 'A')?.status).toBe('moved')
    expect(changes.find((section) => section.text === 'B')?.status).toBe('unchanged')
  })

  test('an insertion does not mark the later sections moved', () => {
    const changes = changesOf(
      doc(heading(1, 'A', 'a1'), heading(1, 'B', 'b1')),
      doc(heading(1, 'New', 'n1'), heading(1, 'A', 'a1'), heading(1, 'B', 'b1'))
    )
    expect(changes.find((section) => section.text === 'New')?.status).toBe('added')
    expect(changes.find((section) => section.text === 'A')?.status).toBe('unchanged')
    expect(changes.find((section) => section.text === 'B')?.status).toBe('unchanged')
  })

  test('caps the excerpt', () => {
    const [section] = changesOf(
      doc(heading(1, 'Title', 't1'), para(text('body'))),
      doc(heading(1, 'Title', 't1'), para(text('body')), para(text('word '.repeat(200))))
    )
    expect(section.excerpt?.length).toBe(EXCERPT_MAX_CHARS)
  })

  test('keeps an emoji whole when swapping one for another sharing its high surrogate (#453)', () => {
    const [section] = modifiedOf(
      doc(heading(1, 'Title', 't1'), para(text('📍 House London'))),
      doc(heading(1, 'Title', 't1'), para(text('📌 House London')))
    )
    expect(section.runs).toEqual([
      { kind: 'removed', text: '📍' },
      { kind: 'added', text: '📌' }
    ])
    expect(section.removedExcerpt).toBe('📍')
    expect(section.excerpt).toBe('📌')
    for (const run of section.runs ?? []) {
      expect(run.text.isWellFormed()).toBe(true)
    }
  })

  test('keeps an astral emoji whole when the excerpt cap lands on its 140th code unit (#453)', () => {
    const [section] = modifiedOf(
      doc(heading(1, 'Title', 't1'), para(text('body'))),
      doc(
        heading(1, 'Title', 't1'),
        para(text('body')),
        para(text(`${'a'.repeat(EXCERPT_MAX_CHARS - 1)}🚀 tail`))
      )
    )
    expect(section.excerpt).toBe(`${'a'.repeat(EXCERPT_MAX_CHARS - 1)}🚀`)
    expect(section.excerpt?.isWellFormed()).toBe(true)
    for (const run of section.runs ?? []) {
      expect(run.text.isWellFormed()).toBe(true)
    }
  })

  // The live digest painted two edits an image apart as one green sentence.
  test('marks the gap between two edits that an image separates', () => {
    const image = {
      type: 'paragraph',
      content: [{ type: 'image', attrs: { src: 'https://x.test/1.png' } }]
    }
    const [section] = changesOf(
      doc(
        heading(1, 'Title', 't1'),
        para(text('Kept intro.')),
        para(text('Kept middle.')),
        image,
        para(text('Tail kept.'))
      ),
      doc(
        heading(1, 'Title', 't1'),
        para(text('Kept intro.')),
        para(text('First new line')),
        para(text('Kept middle.')),
        image,
        para(text('Second new line')),
        para(text('Tail kept.'))
      )
    ).filter((row) => row.status === 'modified')
    expect(section.runs?.map((run) => run.kind)).toEqual(['added', 'gap', 'added'])
  })

  test('a long early edit does not hide a later edit', () => {
    const [section] = changesOf(
      doc(heading(1, 'Title', 't1'), para(text('word '.repeat(300))), para(text('Keep A'))),
      doc(heading(1, 'Title', 't1'), para(text('Keep A')), para(text('Added at end')))
    ).filter((row) => row.status === 'modified')
    expect(
      section.runs?.some((run) => run.kind === 'added' && run.text.includes('Added at end'))
    ).toBe(true)
  })
})

const IMAGE = { type: 'image', attrs: { src: 'https://x.test/1.png' } }
const isChange = (run: { kind: string }) => run.kind === 'added' || run.kind === 'removed'
const modifiedOf = (before: TiptapDocJson, after: TiptapDocJson) =>
  changesOf(before, after).filter((row) => row.status === 'modified')

// The live digest painted grey text with no green or red under these headings.
describe('diffSections — an edit with no visible text paints no passage', () => {
  test('a space swapped for U+00A0 after an emoji', () => {
    const [section] = modifiedOf(
      doc(heading(1, '🧰 Tools', 't1'), para(text('body'))),
      doc(heading(1, '🧰\u00a0Tools', 't1'), para(text('body')))
    )
    expect(section.status).toBe('modified')
    expect(section.runs).toBeUndefined()
    expect(section.excerpt).toBeUndefined()
    expect(section.removedExcerpt).toBeUndefined()
  })

  test('a trailing space trimmed from a heading does not echo the heading', () => {
    const [section] = modifiedOf(
      doc(heading(1, 'Intro ', 't1'), para(text('body'))),
      doc(heading(1, 'Intro', 't1'), para(text('body')))
    )
    expect(section.runs).toBeUndefined()
  })

  test('an empty paragraph, or Enter after a paragraph, leaves no grey-only passage', () => {
    const cases: [TiptapDocJson, TiptapDocJson][] = [
      [doc(heading(1, 'Title', 't1')), doc(heading(1, 'Title', 't1'), { type: 'paragraph' })],
      [
        doc(heading(1, 'Title', 't1'), para(text('Hello world'))),
        doc(heading(1, 'Title', 't1'), para(text('Hello world')), { type: 'paragraph' })
      ]
    ]
    for (const [before, after] of cases) {
      const [section] = modifiedOf(before, after)
      const runs = section.runs ?? []
      expect(runs.length === 0 || runs.some(isChange)).toBe(true)
    }
  })

  test('a removed U+FE0F, ZWJ, ZWNJ, word joiner or bidi mark alone paints nothing', () => {
    for (const mark of ['\ufe0f', '\u200d', '\u200c', '\u2060', '\u200e', '\u200f', '\u061c']) {
      const [section] = modifiedOf(
        doc(heading(1, 'Title', 't1'), para(text(`🧰${mark} tools`))),
        doc(heading(1, 'Title', 't1'), para(text('🧰 tools')))
      )
      expect(section.runs).toBeUndefined()
    }
  })

  test('an emoji-only context around a real word change stays', () => {
    const [section] = modifiedOf(
      doc(heading(1, 'Title', 't1'), para(text('🧰 alpha'))),
      doc(heading(1, 'Title', 't1'), para(text('🧰 beta')))
    )
    expect(section.runs).toEqual([
      { kind: 'same', text: '🧰 ' },
      { kind: 'removed', text: 'alpha' },
      { kind: 'added', text: 'beta' }
    ])
  })

  test('no passage ends in a gap after an invisible change', () => {
    const [section] = modifiedOf(
      doc(
        heading(1, 'Title', 't1'),
        para(text('Alpha beta')),
        para(text('Middle words here')),
        para(text(' Gamma'))
      ),
      doc(
        heading(1, 'Title', 't1'),
        para(text('Alpha zeta')),
        para(text('Middle words here')),
        para(text('Gamma'))
      )
    )
    expect(section.runs?.some(isChange)).toBe(true)
    expect(section.runs?.at(-1)?.kind).not.toBe('gap')
  })

  test('an invisible edit between two real edits keeps the gap and the sentence start', () => {
    const filler = 'Some filler words sit here. '.repeat(10)
    const tail = 'the quick brown fox jumps over the lazy dog beta'
    const [section] = modifiedOf(
      doc(heading(1, 'Title', 't1'), para(text(`Alpha one. ${filler}Then x y ${tail} two.`))),
      doc(heading(1, 'Title', 't1'), para(text(`Alpha ONE. ${filler}Then x\u00a0y ${tail} TWO.`)))
    )
    const runs = section.runs ?? []
    const second = runs.findIndex((run) => run.kind === 'same' && run.text.startsWith('Then x'))
    expect(second).toBeGreaterThan(0)
    expect(runs[second - 1]).toEqual({ kind: 'gap', text: '' })
  })
})

describe('diffSections — media reads as a word', () => {
  test('an image added inside a paragraph reads "image"; a hard break alone paints nothing', () => {
    const [withImage] = modifiedOf(
      doc(heading(1, 'Title', 't1'), para(text('See here'))),
      doc(heading(1, 'Title', 't1'), para(text('See '), IMAGE, text('here')))
    )
    expect(withImage.runs?.filter(isChange).map((run) => run.text.trim())).toEqual(['image'])

    const [withBreak] = modifiedOf(
      doc(heading(1, 'Title', 't1'), para(text('See here'))),
      doc(heading(1, 'Title', 't1'), para(text('See here'), { type: 'hardBreak' }))
    )
    expect(withBreak.runs).toBeUndefined()
  })

  test('an added section that holds only an image reads "image" and counts media via leafWord', () => {
    const added = changesOf(
      doc(heading(1, 'Title', 't1')),
      doc(heading(1, 'Title', 't1'), heading(2, 'Pic', 'p1'), para(IMAGE))
    ).find((s) => s.status === 'added')
    expect(added?.runs).toEqual([{ kind: 'added', text: 'image' }])
    expect(added?.excerpt).toBe('image')
    expect(added?.magnitude).toEqual({
      wordsAdded: 2,
      wordsRemoved: 0,
      blocksBefore: 0,
      blocksAfter: 2
    })
  })

  // The summary word counts read this magnitude, so a schema throw must not null it.
  test('a body node the schema rejects keeps the magnitude and falls back to plain text', () => {
    const added = changesOf(
      doc(heading(1, 'Title', 't1')),
      doc(heading(1, 'Title', 't1'), heading(2, 'New', 'n1'), {
        type: 'notInTheSchema',
        content: [text('x y')]
      })
    ).find((s) => s.status === 'added')
    expect(added?.magnitude?.wordsAdded).toBe(3)
    expect(added?.runs).toEqual([{ kind: 'added', text: 'x y' }])
  })
})

describe('diffSections — previousLevel', () => {
  test('a level change carries the baseline level; an unchanged level carries none', () => {
    const [leveled] = modifiedOf(
      doc(heading(1, 'Title', 't1'), heading(2, 'Section', 's1'), para(text('body'))),
      doc(heading(1, 'Title', 't1'), heading(3, 'Section', 's1'), para(text('body')))
    )
    expect(leveled.previousLevel).toBe(2)

    const [edited] = modifiedOf(
      doc(heading(1, 'Title', 't1'), para(text('Hello alpha'))),
      doc(heading(1, 'Title', 't1'), para(text('Hello beta')))
    )
    expect(edited.previousLevel).toBeUndefined()
  })
})

describe('diffSections — Stage 4 alignment (heading split, audio, tables, diagrams, Preamble)', () => {
  test('heading rename does not duplicate into body runs while counting heading words', () => {
    const [section] = modifiedOf(
      doc(heading(2, 'Old Title', 's1'), para(text('Unchanged body.'))),
      doc(heading(2, 'New Title', 's1'), para(text('Unchanged body.')))
    )
    expect(section.status).toBe('modified')
    expect(section.magnitude).toEqual({
      wordsAdded: 1,
      wordsRemoved: 1,
      blocksBefore: 2,
      blocksAfter: 2
    })
    expect(section.runs).toBeUndefined()
  })

  test('maps audio nodes to "audio" in quantify and wholeSection', () => {
    const audio = { type: 'audio', attrs: { src: 'https://x.test/clip.mp3' } }
    const [modified] = modifiedOf(
      doc(heading(1, 'Title', 't1'), para(text('Listen'))),
      doc(heading(1, 'Title', 't1'), para(text('Listen')), audio)
    )
    expect(modified.runs?.filter(isChange).map((r) => r.text.trim())).toEqual(['audio'])
    expect(modified.magnitude?.wordsAdded).toBe(1)

    const added = changesOf(
      doc(heading(1, 'Title', 't1')),
      doc(heading(1, 'Title', 't1'), heading(2, 'Clip', 'c1'), audio)
    ).find((s) => s.status === 'added')
    expect(added?.runs).toEqual([{ kind: 'added', text: 'audio' }])
    expect(added?.magnitude?.wordsAdded).toBe(2)
  })

  test('preserves table cell separators in excerpts without inflating word counts', () => {
    const tableRow = (c1: string, c2: string) => ({
      type: 'tableRow',
      content: [
        { type: 'tableCell', content: [para(text(c1))] },
        { type: 'tableCell', content: [para(text(c2))] }
      ]
    })
    const [modified] = modifiedOf(
      doc(heading(1, 'Metrics', 'm1'), { type: 'table', content: [tableRow('Alpha', 'Beta')] }),
      doc(heading(1, 'Metrics', 'm1'), {
        type: 'table',
        content: [tableRow('Alpha', 'Beta'), tableRow('Gamma', 'Delta')]
      })
    )
    expect(modified.excerpt).toBe('Gamma | Delta')
    expect(modified.magnitude?.wordsAdded).toBe(2)

    const added = changesOf(
      doc(heading(1, 'Title', 't1')),
      doc(heading(1, 'Title', 't1'), heading(2, 'Pricing', 'p1'), {
        type: 'table',
        content: [tableRow('Free', 'Pro')]
      })
    ).find((s) => s.status === 'added')
    expect(added?.excerpt).toBe('Free | Pro')
    expect(added?.magnitude?.wordsAdded).toBe(3)
  })

  test('summarizes Mermaid diagrams instead of leaking raw syntax', () => {
    const diagram = (src: string) => ({
      type: 'codeBlock',
      attrs: { language: 'mermaid' },
      content: [text(src)]
    })

    const [added] = modifiedOf(
      doc(heading(1, 'Arch', 'a1'), para(text('Overview'))),
      doc(heading(1, 'Arch', 'a1'), para(text('Overview')), diagram('flowchart TD\nA-->B'))
    )
    expect(added.excerpt).toBe('diagram')
    expect(added.runs?.filter(isChange).map((r) => r.text.trim())).toEqual(['diagram'])
    expect(JSON.stringify(added)).not.toContain('flowchart')

    const [edited] = modifiedOf(
      doc(heading(1, 'Arch', 'a1'), diagram('flowchart TD\nA-->B')),
      doc(heading(1, 'Arch', 'a1'), diagram('flowchart TD\nA-->C'))
    )
    expect(edited.excerpt).toBe('diagram updated')
    expect(edited.runs).toEqual([{ kind: 'added', text: 'diagram updated' }])
    expect(JSON.stringify(edited)).not.toContain('flowchart')
  })

  test('labels pre-heading Preamble as "Introduction"', () => {
    const [preamble] = changesOf(
      doc(para(text('Old intro')), heading(1, 'Title', 't1')),
      doc(para(text('New intro')), heading(1, 'Title', 't1'))
    )
    expect(preamble.level).toBe(0)
    expect(preamble.text).toBe('Introduction')
    expect(preamble.status).toBe('modified')
  })
})

describe('diffSections — media, embeds, diagrams, checklists, and extension nodes never empty', () => {
  test('reports replaced media and embeds across every HyperMultimedia node type', () => {
    const mediaCases: [string, Record<string, unknown>, Record<string, unknown>, string][] = [
      [
        'image',
        para({ type: 'image', attrs: { src: 'https://cdn.test/a.png' } }),
        para({ type: 'image', attrs: { src: 'https://cdn.test/b.png' } }),
        'image replaced'
      ],
      [
        'video',
        { type: 'video', attrs: { src: 'https://cdn.test/a.mp4', caption: 'Product tour' } },
        { type: 'video', attrs: { src: 'https://cdn.test/b.mp4', caption: 'Product tour' } },
        'video replaced: Product tour'
      ],
      [
        'audio',
        { type: 'audio', attrs: { src: 'https://cdn.test/a.mp3' } },
        { type: 'audio', attrs: { src: 'https://cdn.test/b.mp3' } },
        'audio replaced'
      ],
      [
        'youtube',
        { type: 'youtube', attrs: { src: 'https://youtu.be/aaa' } },
        { type: 'youtube', attrs: { src: 'https://youtu.be/bbb' } },
        'YouTube video replaced'
      ],
      [
        'vimeo',
        { type: 'vimeo', attrs: { src: 'https://vimeo.com/111' } },
        { type: 'vimeo', attrs: { src: 'https://vimeo.com/222' } },
        'Vimeo video replaced'
      ],
      [
        'x',
        { type: 'x', attrs: { src: 'https://x.com/user/status/1' } },
        { type: 'x', attrs: { src: 'https://x.com/user/status/2' } },
        'X post replaced'
      ],
      [
        'spotify',
        { type: 'spotify', attrs: { src: 'https://open.spotify.com/track/1' } },
        { type: 'spotify', attrs: { src: 'https://open.spotify.com/track/2' } },
        'Spotify embed replaced'
      ],
      [
        'soundcloud',
        { type: 'soundcloud', attrs: { src: 'https://soundcloud.com/a/1' } },
        { type: 'soundcloud', attrs: { src: 'https://soundcloud.com/a/2' } },
        'SoundCloud embed replaced'
      ],
      [
        'loom',
        { type: 'loom', attrs: { src: 'https://www.loom.com/share/1' } },
        { type: 'loom', attrs: { src: 'https://www.loom.com/share/2' } },
        'Loom video replaced'
      ]
    ]

    for (const [, beforeNode, afterNode, expected] of mediaCases) {
      const [section] = modifiedOf(
        doc(heading(2, 'Media', 'm1'), beforeNode),
        doc(heading(2, 'Media', 'm1'), afterNode)
      )
      expect(section.runs).toEqual([{ kind: 'added', text: expected }])
      expect(section.excerpt).toBe(expected)
    }
  })

  test('surfaces caption edits, media resizes, embed swaps, and in-table image replacements', () => {
    const [captionEdited] = modifiedOf(
      doc(
        heading(2, 'Media', 'm1'),
        para({ type: 'image', attrs: { src: 'https://cdn.test/a.png', caption: 'Old cap' } })
      ),
      doc(
        heading(2, 'Media', 'm1'),
        para({ type: 'image', attrs: { src: 'https://cdn.test/a.png', caption: 'New cap' } })
      )
    )
    expect(captionEdited.runs).toEqual([
      { kind: 'removed', text: 'image: Old cap' },
      { kind: 'added', text: 'image: New cap' }
    ])

    const [resized] = modifiedOf(
      doc(
        heading(2, 'Media', 'm1'),
        para({ type: 'image', attrs: { src: 'https://cdn.test/a.png', width: 300, float: 'none' } })
      ),
      doc(
        heading(2, 'Media', 'm1'),
        para({
          type: 'image',
          attrs: { src: 'https://cdn.test/a.png', width: 640, float: 'center' }
        })
      )
    )
    expect(resized.status).toBe('modified')
    expect(resized.magnitude).toBeNull()
    expect(resized.runs).toBeUndefined()

    const [videoPoster] = modifiedOf(
      doc(heading(2, 'Media', 'm1'), {
        type: 'video',
        attrs: { src: 'https://cdn.test/clip.mp4', poster: 'https://cdn.test/p1.png' }
      }),
      doc(heading(2, 'Media', 'm1'), {
        type: 'video',
        attrs: { src: 'https://cdn.test/clip.mp4', poster: 'https://cdn.test/p2.png' }
      })
    )
    expect(videoPoster.runs).toEqual([{ kind: 'added', text: 'video updated' }])

    const [swapped] = modifiedOf(
      doc(heading(2, 'Media', 'm1'), { type: 'youtube', attrs: { src: 'https://youtu.be/aaa' } }),
      doc(heading(2, 'Media', 'm1'), { type: 'vimeo', attrs: { src: 'https://vimeo.com/123' } })
    )
    expect(swapped.runs).toEqual([
      { kind: 'removed', text: 'YouTube video' },
      { kind: 'added', text: 'Vimeo video' }
    ])

    const [inTable] = modifiedOf(
      doc(heading(2, 'Grid', 'g1'), {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableCell',
                content: [para({ type: 'image', attrs: { src: 'https://cdn.test/1.png' } })]
              }
            ]
          }
        ]
      }),
      doc(heading(2, 'Grid', 'g1'), {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableCell',
                content: [para({ type: 'image', attrs: { src: 'https://cdn.test/2.png' } })]
              }
            ]
          }
        ]
      })
    )
    expect(inTable.runs).toEqual([{ kind: 'added', text: 'image replaced' }])
  })

  test('reports dividers, checklist toggles, and code language changes', () => {
    const [addedDivider] = modifiedOf(
      doc(heading(2, 'Break', 'b1'), para(text('Top'))),
      doc(heading(2, 'Break', 'b1'), para(text('Top')), { type: 'horizontalRule' })
    )
    expect(addedDivider.runs).toEqual([{ kind: 'added', text: 'divider' }])

    const [removedDivider] = modifiedOf(
      doc(heading(2, 'Break', 'b1'), para(text('Top')), { type: 'horizontalRule' }),
      doc(heading(2, 'Break', 'b1'), para(text('Top')))
    )
    expect(removedDivider.runs).toEqual([{ kind: 'removed', text: 'divider' }])

    const [checked] = modifiedOf(
      doc(heading(2, 'Tasks', 't1'), {
        type: 'taskList',
        content: [{ type: 'taskItem', attrs: { checked: false }, content: [para(text('Ship it'))] }]
      }),
      doc(heading(2, 'Tasks', 't1'), {
        type: 'taskList',
        content: [{ type: 'taskItem', attrs: { checked: true }, content: [para(text('Ship it'))] }]
      })
    )
    expect(checked.runs).toEqual([{ kind: 'added', text: 'checked: Ship it' }])

    const [codeLang] = modifiedOf(
      doc(heading(2, 'Code', 'c1'), {
        type: 'codeBlock',
        attrs: { language: 'js' },
        content: [text('x = 1')]
      }),
      doc(heading(2, 'Code', 'c1'), {
        type: 'codeBlock',
        attrs: { language: 'python' },
        content: [text('x = 1')]
      })
    )
    expect(codeLang.runs).toEqual([{ kind: 'added', text: 'code block (python)' }])
  })

  test('handles case-insensitive Mermaid diagrams and keeps adjacent block edits separated by a gap', () => {
    const [upperMermaid] = modifiedOf(
      doc(heading(2, 'Chart', 'c1'), {
        type: 'codeBlock',
        attrs: { language: 'Mermaid' },
        content: [text('flowchart TD\nA-->B')]
      }),
      doc(heading(2, 'Chart', 'c1'), {
        type: 'codeBlock',
        attrs: { language: 'Mermaid' },
        content: [text('pie\n"A": 10')]
      })
    )
    expect(upperMermaid.runs).toEqual([{ kind: 'added', text: 'diagram updated' }])
    expect(JSON.stringify(upperMermaid)).not.toContain('flowchart')

    const [proseAndDiagram] = modifiedOf(
      doc(heading(2, 'Arch', 'a1'), para(text('See below')), {
        type: 'codeBlock',
        attrs: { language: 'mermaid' },
        content: [text('graph TD\nA-->B')]
      }),
      doc(heading(2, 'Arch', 'a1'), para(text('See updated')), {
        type: 'codeBlock',
        attrs: { language: 'mermaid' },
        content: [text('graph TD\nA-->C')]
      })
    )
    expect(proseAndDiagram.runs).toEqual([
      { kind: 'same', text: 'See ' },
      { kind: 'removed', text: 'below' },
      { kind: 'added', text: 'updated' },
      { kind: 'gap', text: '' },
      { kind: 'added', text: 'diagram updated' }
    ])
  })

  test('handles legacy PascalCase media and unknown future extension nodes without throwing or wiping text edits', () => {
    const errors: unknown[] = []
    const legacy = compareDocs(
      doc(
        heading(2, 'Legacy', 'l1'),
        para({ type: 'Image', attrs: { src: 'https://cdn.test/old.png' } }),
        para(text('Hello world'))
      ),
      doc(
        heading(2, 'Legacy', 'l1'),
        para({ type: 'Image', attrs: { src: 'https://cdn.test/old.png' } }),
        para(text('Hello docs.plus'))
      ),
      (err) => errors.push(err)
    )
    expect(errors).toEqual([])
    expect(legacy.sections[0]?.runs).toEqual([
      { kind: 'same', text: 'Hello ' },
      { kind: 'removed', text: 'world' },
      { kind: 'added', text: 'docs.plus' }
    ])

    const chartAdded = compareDocs(
      doc(heading(2, 'KPIs', 'k1'), para(text('Summary'))),
      doc(heading(2, 'KPIs', 'k1'), para(text('Summary')), {
        type: 'chart',
        attrs: { title: 'Q4 Revenue', values: [1, 2] }
      }),
      (err) => errors.push(err)
    )
    expect(errors).toEqual([])
    expect(chartAdded.sections[0]?.runs).toEqual([{ kind: 'added', text: 'chart: Q4 Revenue' }])

    const chartUpdated = compareDocs(
      doc(heading(2, 'KPIs', 'k1'), {
        type: 'chart',
        attrs: { title: 'Q4 Revenue', values: [1, 2] }
      }),
      doc(heading(2, 'KPIs', 'k1'), {
        type: 'chart',
        attrs: { title: 'Q4 Revenue', values: [1, 9] }
      }),
      (err) => errors.push(err)
    )
    expect(errors).toEqual([])
    expect(chartUpdated.sections[0]?.runs).toEqual([
      { kind: 'added', text: 'chart updated: Q4 Revenue' }
    ])

    const calloutAttrUpdated = compareDocs(
      doc(heading(2, 'Notes', 'n1'), {
        type: 'callout',
        attrs: { tone: 'info' },
        content: [para(text('Heads up'))]
      }),
      doc(heading(2, 'Notes', 'n1'), {
        type: 'callout',
        attrs: { tone: 'warning' },
        content: [para(text('Heads up'))]
      }),
      (err) => errors.push(err)
    )
    expect(errors).toEqual([])
    expect(calloutAttrUpdated.sections[0]?.runs).toEqual([
      { kind: 'added', text: 'callout updated' }
    ])

    const inlineAtomAdded = compareDocs(
      doc(heading(2, 'Math', 'm1'), para(text('Formula: '))),
      doc(
        heading(2, 'Math', 'm1'),
        para(text('Formula: '), { type: 'mathInline', attrs: { label: 'E=mc^2' } })
      ),
      (err) => errors.push(err)
    )
    expect(errors).toEqual([])
    expect(inlineAtomAdded.sections[0]?.runs).toEqual([
      { kind: 'same', text: 'Formula: ' },
      { kind: 'added', text: 'math inline: E=mc^2' }
    ])
  })

  test('renders non-empty HTML and plain-text digest diffs for media-only and extension-only edits', () => {
    const before = doc(
      heading(1, 'Hero', 'h1'),
      para({ type: 'image', attrs: { src: 'https://cdn.test/v1.png' } }),
      heading(2, 'Talks', 'h2'),
      { type: 'youtube', attrs: { src: 'https://youtu.be/aaa' } },
      heading(2, 'Metrics', 'h3'),
      { type: 'chart', attrs: { title: 'Q4 Revenue', values: [1, 2] } }
    )
    const after = doc(
      heading(1, 'Hero', 'h1'),
      para({ type: 'image', attrs: { src: 'https://cdn.test/v2.png' } }),
      heading(2, 'Talks', 'h2'),
      { type: 'vimeo', attrs: { src: 'https://vimeo.com/123' } },
      heading(2, 'Metrics', 'h3'),
      { type: 'chart', attrs: { title: 'Q4 Revenue', values: [1, 9] } }
    )
    const { sections } = compareDocs(before, after, (err) => {
      throw err
    })
    const tree = buildSectionTree(sections)
    const flatSections = [...tree, ...tree.flatMap((root) => root.children)]
    const mail = buildDigestEmail({
      recipientName: 'Alex',
      frequency: 'daily',
      periodEnd: '2026-12-02T00:00:00Z',
      appUrl: 'https://docs.plus',
      documents: [
        {
          name: 'Launch plan',
          slug: 'launch-plan',
          url: 'https://docs.plus/launch-plan',
          workspace_id: 'doc-1',
          channels: [],
          content_changes: {
            document_id: 'doc-1',
            since: '2026-12-01T10:00:00Z',
            fromLastLeft: true,
            sections: flatSections.map((node) => ({
              text: node.text,
              url: `https://docs.plus/launch-plan?id=${node.tocId}`,
              status: node.status,
              runs: node.runs
            }))
          }
        }
      ]
    })

    expect(mail.html).toContain('image replaced')
    expect(mail.html).toContain('YouTube video')
    expect(mail.html).toContain('Vimeo video')
    expect(mail.html).toContain('chart updated: Q4 Revenue')
    expect(mail.text).toContain('{+image replaced+}')
    expect(mail.text).toContain('[-YouTube video-] {+Vimeo video+}')
    expect(mail.text).toContain('{+chart updated: Q4 Revenue+}')
  })

  test('reports pure insert, pure delete, and multi-spot edits inside Mermaid as one diagram update', () => {
    const mermaid = (src: string) => ({
      type: 'codeBlock',
      attrs: { language: 'mermaid' },
      content: [text(src)]
    })

    const [pureInsert] = modifiedOf(
      doc(heading(2, 'Flow', 'f1'), mermaid('flowchart TD\nA-->B')),
      doc(heading(2, 'Flow', 'f1'), mermaid('flowchart TD\nA-->B\nB-->C'))
    )
    expect(pureInsert.runs).toEqual([{ kind: 'added', text: 'diagram updated' }])

    const [pureDelete] = modifiedOf(
      doc(heading(2, 'Flow', 'f1'), mermaid('flowchart TD\nA-->B\nB-->C')),
      doc(heading(2, 'Flow', 'f1'), mermaid('flowchart TD\nA-->B'))
    )
    expect(pureDelete.runs).toEqual([{ kind: 'added', text: 'diagram updated' }])

    const [multiSpot] = modifiedOf(
      doc(heading(2, 'Flow', 'f1'), mermaid('flowchart TD\nA-->B\nC-->D')),
      doc(heading(2, 'Flow', 'f1'), mermaid('flowchart TD\nA-->B1\nC-->D1'))
    )
    expect(multiSpot.runs).toEqual([{ kind: 'added', text: 'diagram updated' }])
  })

  test('preserves mid-sentence spacing, separates cross-paragraph edits, and keeps silent leaves null-magnitude', () => {
    const [inlinePair] = modifiedOf(
      doc(
        heading(2, 'Hero', 'h1'),
        para(
          text('Look at '),
          { type: 'image', attrs: { src: 'https://cdn.test/1.png' } },
          text(' and old copy.')
        )
      ),
      doc(
        heading(2, 'Hero', 'h1'),
        para(
          text('Look at '),
          { type: 'image', attrs: { src: 'https://cdn.test/2.png' } },
          text(' and new copy.')
        )
      )
    )
    const rendered = buildDigestEmail({
      recipientName: 'Alex',
      frequency: 'daily',
      periodEnd: '2026-12-02T00:00:00Z',
      appUrl: 'https://docs.plus',
      documents: [
        {
          name: 'Spec',
          slug: 'spec',
          url: 'https://docs.plus/spec',
          workspace_id: 'doc-1',
          channels: [],
          content_changes: {
            document_id: 'doc-1',
            since: '2026-12-01T10:00:00Z',
            fromLastLeft: true,
            sections: [
              {
                text: inlinePair.text,
                url: 'https://docs.plus/spec?id=h1',
                status: inlinePair.status,
                runs: inlinePair.runs
              }
            ]
          }
        }
      ]
    })
    expect(rendered.text).toContain('Look at {+image replaced+} and [-old-] {+new+}')

    const [twoParas] = modifiedOf(
      doc(heading(2, 'Notes', 'n1'), para(text('One old')), para(text('Two old'))),
      doc(heading(2, 'Notes', 'n1'), para(text('One new')), para(text('Two new')))
    )
    expect(twoParas.runs?.some((r) => r.kind === 'gap')).toBe(true)

    const [placeholderOnly] = modifiedOf(
      doc(heading(2, 'Upload', 'u1'), para(text('Body'))),
      doc(heading(2, 'Upload', 'u1'), para(text('Body')), {
        type: 'mediaUploadPlaceholder',
        attrs: { fileName: 'pic.png', fileType: 'image', uploadId: 'up-1' }
      })
    )
    expect(placeholderOnly.magnitude).toBeNull()
    expect(placeholderOnly.runs).toBeUndefined()

    const [headingImg] = modifiedOf(
      doc(
        {
          type: 'heading',
          attrs: { level: 2, 'toc-id': 'hi1' },
          content: [{ type: 'image', attrs: { src: 'https://cdn.test/a.png' } }]
        },
        para(text('Unchanged'))
      ),
      doc(
        {
          type: 'heading',
          attrs: { level: 2, 'toc-id': 'hi1' },
          content: [{ type: 'image', attrs: { src: 'https://cdn.test/b.png' } }]
        },
        para(text('Unchanged'))
      )
    )
    expect(headingImg.runs).toEqual([{ kind: 'added', text: 'image replaced' }])
  })

  test('survives real Yjs binary round-trip with media, Mermaid pure delete, and custom extension Y.XmlElement', () => {
    const encodeWithCustomChart = (baseDoc: TiptapDocJson, chartValues: string): Uint8Array => {
      const ydoc = TiptapTransformer.toYdoc(baseDoc, 'default', migrationExtensions)
      try {
        const fragment = ydoc.getXmlFragment('default')
        const chart = new Y.XmlElement('chart')
        chart.setAttribute('title', 'MRR')
        chart.setAttribute('series', chartValues)
        fragment.insert(fragment.length, [chart])
        return Y.encodeStateAsUpdate(ydoc)
      } finally {
        ydoc.destroy()
      }
    }

    const bytesA = encodeWithCustomChart(
      doc(
        heading(1, 'Metrics', 'm1'),
        para({ type: 'image', attrs: { src: 'https://cdn.test/hero-v1.png' } }),
        {
          type: 'codeBlock',
          attrs: { language: 'mermaid' },
          content: [text('flowchart TD\nA-->B\nB-->C')]
        }
      ),
      '10,20'
    )
    const bytesB = encodeWithCustomChart(
      doc(
        heading(1, 'Metrics', 'm1'),
        para({ type: 'image', attrs: { src: 'https://cdn.test/hero-v2.png' } }),
        {
          type: 'codeBlock',
          attrs: { language: 'mermaid' },
          content: [text('flowchart TD\nA-->B')]
        }
      ),
      '10,45'
    )

    const decodedA = readContent(bytesA, 'json')
    const decodedB = readContent(bytesB, 'json')
    expect(decodedA.ok && decodedB.ok).toBe(true)
    if (!decodedA.ok || !decodedB.ok) return

    const { sections } = compareDocs(
      decodedA.content as TiptapDocJson,
      decodedB.content as TiptapDocJson,
      (err) => {
        throw err
      }
    )
    const [section] = sections
    expect(section?.status).toBe('modified')
    expect(section?.runs?.length).toBeGreaterThan(0)

    const mail = buildDigestEmail({
      recipientName: 'Alex',
      frequency: 'daily',
      periodEnd: '2026-12-02T00:00:00Z',
      appUrl: 'https://docs.plus',
      documents: [
        {
          name: 'Metrics',
          slug: 'metrics',
          url: 'https://docs.plus/metrics',
          workspace_id: 'doc-yjs',
          channels: [],
          content_changes: {
            document_id: 'doc-yjs',
            since: '2026-12-01T10:00:00Z',
            fromLastLeft: true,
            sections: [
              {
                text: section!.text,
                url: 'https://docs.plus/metrics?id=m1',
                status: section!.status,
                runs: section!.runs
              }
            ]
          }
        }
      ]
    })

    expect(mail.html).toContain('image replaced')
    expect(mail.html).toContain('diagram updated')
    expect(mail.html).toContain('chart updated: MRR')
    expect(mail.text).toContain('{+image replaced+}')
    expect(mail.text).toContain('{+diagram updated, chart updated: MRR+}')
  })
})

describe('compareDocs — pairing invariants and Preamble-root tree', () => {
  test('pairs by stable toc-id across deletions, insertions, moves, and duplicate toc-ids without zipping distinct ids', () => {
    const deletedTitle = changesOf(
      doc(heading(1, 'Title', 't1'), heading(2, 'B', 'b1'), heading(2, 'C', 'c1')),
      doc(heading(2, 'B', 'b1'), heading(2, 'C', 'c1'))
    )
    expect(deletedTitle.map((s) => ({ text: s.text, status: s.status }))).toEqual([
      { text: 'Title', status: 'removed' },
      { text: 'B', status: 'unchanged' },
      { text: 'C', status: 'unchanged' }
    ])

    const farDeleteAndAdd = changesOf(
      doc(heading(1, 'Title', 't1'), heading(2, 'A', 'a1'), heading(2, 'B', 'b1')),
      doc(heading(1, 'Title', 't1'), heading(2, 'B', 'b1'), heading(2, 'D', 'd1'))
    )
    expect(farDeleteAndAdd.map((s) => ({ text: s.text, status: s.status }))).toEqual([
      { text: 'Title', status: 'unchanged' },
      { text: 'A', status: 'removed' },
      { text: 'B', status: 'unchanged' },
      { text: 'D', status: 'added' }
    ])

    const moved = changesOf(
      doc(heading(1, 'A', 'a1'), heading(1, 'B', 'b1')),
      doc(heading(1, 'B', 'b1'), heading(1, 'A', 'a1'))
    )
    expect(moved.map((s) => ({ text: s.text, status: s.status }))).toEqual([
      { text: 'B', status: 'unchanged' },
      { text: 'A', status: 'moved' }
    ])

    const duplicateTocId = changesOf(
      doc(heading(1, 'A', 'dup'), heading(1, 'B', 'dup')),
      doc(heading(1, 'A', 'dup'))
    )
    expect(duplicateTocId.map((s) => ({ text: s.text, status: s.status }))).toEqual([
      { text: 'A', status: 'unchanged' },
      { text: 'B', status: 'removed' }
    ])

    // Same-named unstamped headings pair by body LCS rather than shifting every following section.
    const note = (body: string) => [heading(2, 'Notes'), para(text(body))]
    const frontInsert = changesOf(
      doc(...note('alpha'), ...note('beta'), ...note('gamma')),
      doc(...note('new'), ...note('alpha'), ...note('beta'), ...note('gamma'))
    )
    expect(frontInsert.map((s) => s.status)).toEqual([
      'added',
      'unchanged',
      'unchanged',
      'unchanged'
    ])
  })

  test('keeps level-0 Preamble as a root sibling with no children while nesting deeper headings', () => {
    const sections = changesOf(
      doc(
        para(text('lead')),
        heading(1, 'Title', 't1'),
        heading(2, 'A', 'a1'),
        heading(3, 'A1', 'a2'),
        heading(2, 'B', 'b1')
      ),
      doc(
        para(text('lead edited')),
        heading(1, 'Title', 't1'),
        heading(2, 'A', 'a1'),
        heading(3, 'A1', 'a2'),
        heading(2, 'B', 'b1')
      )
    )
    const tree = buildSectionTree(sections)
    expect(tree.map((node) => node.text)).toEqual(['Introduction', 'Title'])
    expect(tree[0].children).toEqual([])
    expect(tree[1].children.map((node) => node.text)).toEqual(['A', 'B'])
    expect(tree[1].children[0].children.map((node) => node.text)).toEqual(['A1'])
  })
})

describe('compareDocs — re-keyed pairing, truncation, context, and previousText', () => {
  test('pairs a re-keyed section with an edit past char 800 as modified instead of duplicate removed + added walls', () => {
    const body = [
      para(text('STATE OF THE HOUSE · [Cohort name]')),
      para(text('[Headshot] [Your Name] [Role] · [Organisation or team]')),
      para(text('[you@email.com] · [linkedin.com/in/you] · [Slack handle]')),
      para(text('[QR code to your site] [yoursite.com]')),
      para(text('TALK TO ME ABOUT... [Topic one] · [Topic two] · [Topic three]')),
      para(
        text(
          "WHAT I'M CURIOUS ABOUT [Something you keep reading about or can't stop thinking about] [A skill, field or idea you want to learn more about]"
        )
      ),
      para(
        text(
          "QUESTIONS I'M SITTING WITH [An open question you'd love input on?] [A problem you haven't cracked yet?] [Something you'd ask an expert over coffee?]"
        )
      ),
      para(
        text(
          "WHAT I'M BUILDING [Screenshot, sketch or photo of your prototype] [Prototype name] — [what it does and what stage it's at]"
        )
      ),
      para(
        text(
          'COMMUNITIES Part of: [Community] · [Network] · [Group] Interested in: [Community] · [Network]'
        )
      )
    ]

    const before = doc(
      heading(1, 'State of House, Posters Template', 'old-toc-1'),
      ...body,
      para(text("PROJECTS I'D LOVE TO GET FEEDBACK ON [Project idea] old tail"))
    )
    const after = doc(
      heading(1, 'State of House, Posters Template', 'new-toc-2'),
      ...body,
      para(text("PROJECTS I'D LOVE TO GET FEEDBACK ON [Project idea] new tail"))
    )

    const sections = changesOf(before, after)
    expect(sections).toHaveLength(1)
    expect(sections[0].status).toBe('modified')
    expect(sections[0].tocId).toBe('new-toc-2')
    expect(sections[0].runs).toEqual([
      { kind: 'same', text: "PROJECTS I'D LOVE TO GET FEEDBACK ON [Project idea] " },
      { kind: 'removed', text: 'old' },
      { kind: 'added', text: 'new' }
    ])
  })

  test('disambiguates re-keyed duplicate headings by body overlap and avoids cross-parent false merges', () => {
    const swapped = changesOf(
      doc(
        heading(1, 'Doc', 'd1'),
        heading(2, 'Notes', 'n-old-1'),
        para(text('Alpha detail stays intact here')),
        para(text('Alpha second paragraph')),
        heading(2, 'Notes', 'n-old-2'),
        para(text('Beta detail stays intact here')),
        para(text('Beta second paragraph'))
      ),
      doc(
        heading(1, 'Doc', 'd1'),
        heading(2, 'Notes', 'n-new-2'),
        para(text('Beta detail stays intact here')),
        para(text('Beta second updated')),
        heading(2, 'Notes', 'n-new-1'),
        para(text('Alpha detail stays intact here')),
        para(text('Alpha second updated'))
      )
    )
    const modified = swapped.filter((s) => s.status === 'modified')
    expect(modified).toHaveLength(2)
    expect(modified[0].runs?.some((r) => r.kind === 'added' && r.text.includes('updated'))).toBe(
      true
    )

    const crossParentUnrelated = changesOf(
      doc(
        heading(1, 'Doc', 'd1'),
        heading(2, 'Alpha', 'a1'),
        heading(3, 'Notes', 'an1'),
        para(text('Completely different Alpha checklist')),
        heading(2, 'Beta', 'b1')
      ),
      doc(
        heading(1, 'Doc', 'd1'),
        heading(2, 'Alpha', 'a1'),
        heading(2, 'Beta', 'b1'),
        heading(3, 'Notes', 'bn1'),
        para(text('Brand new Beta deployment steps'))
      )
    )
    expect(crossParentUnrelated.filter((s) => s.text === 'Notes').map((s) => s.status)).toEqual([
      'removed',
      'added'
    ])
  })

  test('pairs re-keyed level changes, renamed high-overlap sections, and re-keyed moved sections', () => {
    const levelChanged = changesOf(
      doc(
        heading(1, 'Doc', 'd1'),
        heading(2, 'Overview', 'o1'),
        heading(2, 'Architecture', 'arch-old'),
        para(text('System layout stays mostly the same'))
      ),
      doc(
        heading(1, 'Doc', 'd1'),
        heading(2, 'Overview', 'o1'),
        heading(3, 'Architecture', 'arch-new'),
        para(text('System layout stays mostly the same'))
      )
    ).filter((s) => s.text === 'Architecture')
    expect(levelChanged).toHaveLength(1)
    expect(levelChanged[0].status).toBe('modified')
    expect(levelChanged[0].previousLevel).toBe(2)

    const renamedRekeyed = changesOf(
      doc(
        heading(1, 'Doc', 'd1'),
        heading(2, 'Old API Keys', 'k-old'),
        para(
          text('Tokens expire after twenty four hours and must be rotated cleanly by each service.')
        )
      ),
      doc(
        heading(1, 'Doc', 'd1'),
        heading(2, 'Access Tokens', 'k-new'),
        para(
          text('Tokens expire after twenty four hours and must be rotated cleanly by each service.')
        ),
        para(text('Added audit note.'))
      )
    ).filter((s) => s.status !== 'unchanged')
    expect(renamedRekeyed).toHaveLength(1)
    expect(renamedRekeyed[0].status).toBe('modified')
    expect(renamedRekeyed[0].previousText).toBe('Old API Keys')

    const boilerplateRename = changesOf(
      doc(heading(1, 'Doc', 'd1'), heading(2, 'Old', 'o-old'), para(text('TBD'))),
      doc(heading(1, 'Doc', 'd1'), heading(2, 'New', 'n-new'), para(text('TBD')))
    ).filter((s) => s.status !== 'unchanged')
    expect(boilerplateRename.map((s) => s.status)).toEqual(['removed', 'added'])

    const movedRekeyed = changesOf(
      doc(
        heading(1, 'Alpha', 'a-old'),
        para(text('Alpha body')),
        heading(1, 'Beta', 'b-old'),
        para(text('Beta body'))
      ),
      doc(
        heading(1, 'Beta', 'b-new'),
        para(text('Beta body')),
        heading(1, 'Alpha', 'a-new'),
        para(text('Alpha body'))
      )
    )
    expect(movedRekeyed.find((s) => s.text === 'Alpha')?.status).toBe('moved')
  })

  test('caps wholeSection runs at word boundaries with ellipsis while keeping full magnitude and 140-char excerpt', () => {
    const longBody = 'Poster template placeholder text repeated cleanly. '.repeat(20)
    const added = changesOf(
      doc(heading(1, 'Title', 't1')),
      doc(heading(1, 'Title', 't1'), heading(2, 'Poster', 'p1'), para(text(longBody)))
    ).find((s) => s.status === 'added')

    expect(added).toBeDefined()
    const runText = added?.runs?.[0]?.text ?? ''
    expect([...runText].length).toBeLessThanOrEqual(WHOLE_SECTION_RUN_MAX_CHARS)
    expect(runText.endsWith('…')).toBe(true)
    const trimmed = runText.slice(0, -1)
    expect(longBody.startsWith(trimmed)).toBe(true)
    expect(longBody[trimmed.length]).toBe(' ')
    expect(added?.excerpt?.length).toBe(EXCERPT_MAX_CHARS)
    expect(added?.magnitude?.wordsAdded).toBe(1 + 6 * 20)

    const emojiRun = changesOf(
      doc(heading(1, 'Title', 't1')),
      doc(heading(1, 'Title', 't1'), heading(2, 'Emoji', 'e1'), para(text('🚀'.repeat(400))))
    ).find((s) => s.status === 'added')
    const emojiText = emojiRun?.runs?.[0]?.text ?? ''
    expect([...emojiText].length).toBeLessThanOrEqual(WHOLE_SECTION_RUN_MAX_CHARS)
    expect(emojiText.endsWith('…')).toBe(true)
    expect(emojiText.includes('\ufffd')).toBe(false)
  })

  test('trims mid-sentence contextBefore at a word boundary with leading ellipsis and sets previousText only on visible renames', () => {
    const prefix =
      'STATE OF THE HOUSE · [Cohort name] [Headshot] [Your Name] [Role] · [Organisation or team] [you@email.com] · [linkedin.com/in/you] · [Slack handle] '
    const [midEdit] = modifiedOf(
      doc(heading(1, 'Template', 't1'), para(text(`${prefix}oldValue tail`))),
      doc(heading(1, 'Template', 't1'), para(text(`${prefix}newValue tail`)))
    )
    expect(midEdit.runs?.[0]?.kind).toBe('same')
    expect(midEdit.runs?.[0]?.text.startsWith('… ')).toBe(true)
    const beforeTail = midEdit.runs![0]!.text.slice(2)
    const tailIdx = prefix.lastIndexOf(beforeTail)
    expect(tailIdx).toBeGreaterThan(0)
    expect(prefix[tailIdx - 1]).toBe(' ')

    const [renamed] = modifiedOf(
      doc(heading(2, 'Old Title', 's1'), para(text('Body'))),
      doc(heading(2, 'New Title', 's1'), para(text('Body')))
    )
    expect(renamed.previousText).toBe('Old Title')

    const [trailingSpace] = modifiedOf(
      doc(heading(2, 'Intro ', 's1'), para(text('Body'))),
      doc(heading(2, 'Intro', 's1'), para(text('Body')))
    )
    expect(trailingSpace.previousText).toBeUndefined()

    const [invisibleMark] = modifiedOf(
      doc(heading(2, '🧰\ufe0f Tools', 's1'), para(text('Body'))),
      doc(heading(2, '🧰 Tools', 's1'), para(text('Body')))
    )
    expect(invisibleMark.previousText).toBeUndefined()
  })

  test('separates adjacent media leaves with commas and snaps mid-number/mid-word edits cleanly', () => {
    const [multiImages] = modifiedOf(
      doc(heading(2, 'Gallery', 'g1'), para(text('Overview'))),
      doc(
        heading(2, 'Gallery', 'g1'),
        para(text('Overview')),
        para({ type: 'image', attrs: { src: 'https://cdn.test/a.png', alt: 'Poster grid' } }),
        para({ type: 'image', attrs: { src: 'https://cdn.test/b.png' } })
      )
    )
    expect(multiImages.runs).toEqual([{ kind: 'added', text: 'image: Poster grid, image' }])

    const [swappedEmbeds] = modifiedOf(
      doc(
        heading(2, 'Embeds', 'e1'),
        { type: 'youtube', attrs: { src: 'https://youtube.com/watch?v=1' } },
        { type: 'audio', attrs: { src: 'https://cdn.test/1.mp3' } }
      ),
      doc(
        heading(2, 'Embeds', 'e1'),
        { type: 'vimeo', attrs: { src: 'https://vimeo.com/2' } },
        { type: 'audio', attrs: { src: 'https://cdn.test/2.mp3' } },
        { type: 'loom', attrs: { src: 'https://loom.com/share/3' } }
      )
    )
    expect(swappedEmbeds.runs).toEqual([
      { kind: 'removed', text: 'YouTube video, audio' },
      { kind: 'added', text: 'Vimeo video, audio, Loom video' }
    ])

    const [tableNumber] = modifiedOf(
      doc(heading(2, 'Budget', 'b1'), {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              { type: 'tableCell', content: [para(text('A1 posters'))] },
              { type: 'tableCell', content: [para(text('£120'))] }
            ]
          }
        ]
      }),
      doc(heading(2, 'Budget', 'b1'), {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              { type: 'tableCell', content: [para(text('A1 posters'))] },
              { type: 'tableCell', content: [para(text('£180'))] }
            ]
          }
        ]
      })
    )
    expect(tableNumber.runs).toEqual([
      { kind: 'same', text: 'A1 posters | ' },
      { kind: 'removed', text: '£120' },
      { kind: 'added', text: '£180' }
    ])

    const [bracketed] = modifiedOf(
      doc(heading(2, 'Poster', 'p1'), para(text('FEEDBACK ON [Project idea]'))),
      doc(heading(2, 'Poster', 'p1'), para(text('FEEDBACK ON [Project pitch]')))
    )
    expect(bracketed.runs).toEqual([
      { kind: 'same', text: 'FEEDBACK ON [Project ' },
      { kind: 'removed', text: 'idea' },
      { kind: 'added', text: 'pitch' },
      { kind: 'same', text: ']' }
    ])
  })

  test('preserves long URL suffixes, astral emoji boundaries, comma spacing, symmetric wrappers, and cross-edit token bounds', () => {
    // >24-char URL suffix (within MAX_TOKEN_TAIL_CHARS=32) stays intact in trailing `same` context instead of vanishing.
    const [longUrl] = modifiedOf(
      doc(
        heading(2, 'API', 'a1'),
        para(text('Call https://example.com/v1/super-long-endpoint-paths now'))
      ),
      doc(
        heading(2, 'API', 'a1'),
        para(text('Call https://example.com/v2/super-long-endpoint-paths now'))
      )
    )
    expect(longUrl.runs?.at(-1)).toEqual({
      kind: 'same',
      text: '/super-long-endpoint-paths'
    })

    // Astral emoji sequences between two edits must never split surrogate pairs or produce U+FFFD.
    const emojiGap = '🚀'.repeat(20)
    const [astral] = modifiedOf(
      doc(heading(2, 'Astral', 'e1'), para(text(`ax${emojiGap} old`))),
      doc(heading(2, 'Astral', 'e1'), para(text(`bx${emojiGap} new`)))
    )
    const astralJoined = (astral.runs ?? []).map((r) => r.text).join('')
    expect(astralJoined).not.toContain('\ufffd')
    expect(astralJoined).toContain('🚀')

    // Non-elided comma-space gap between adjacent edits keeps its trailing space.
    const [commaGap] = modifiedOf(
      doc(heading(2, 'List', 'l1'), para(text('one old, two end'))),
      doc(heading(2, 'List', 'l1'), para(text('one new, three end')))
    )
    expect(commaGap.runs).toEqual([
      { kind: 'same', text: 'one ' },
      { kind: 'removed', text: 'old' },
      { kind: 'added', text: 'new' },
      { kind: 'same', text: ', ' },
      { kind: 'removed', text: 'two' },
      { kind: 'added', text: 'three' }
    ])

    // Symmetric wrapper punctuation stays outside diff chips, and adjacent hyphenated tokens stay isolated.
    const [parens] = modifiedOf(
      doc(heading(2, 'Parens', 'p1'), para(text('Count (10) items'))),
      doc(heading(2, 'Parens', 'p1'), para(text('Count (20) items')))
    )
    expect(parens.runs).toEqual([
      { kind: 'same', text: 'Count (' },
      { kind: 'removed', text: '10' },
      { kind: 'added', text: '20' },
      { kind: 'same', text: ')' }
    ])

    const [hyphenPair] = modifiedOf(
      doc(heading(2, 'IDs', 'i1'), para(text('Check foo1-bar1 and 100-200 today'))),
      doc(heading(2, 'IDs', 'i1'), para(text('Check foo2-bar2 and 150-250 today')))
    )
    const removedRuns = (hyphenPair.runs ?? [])
      .filter((r) => r.kind === 'removed')
      .map((r) => r.text)
    const addedRuns = (hyphenPair.runs ?? []).filter((r) => r.kind === 'added').map((r) => r.text)
    expect(removedRuns).toEqual(['foo1', 'bar1', '100', '200'])
    expect(addedRuns).toEqual(['foo2', 'bar2', '150', '250'])

    // capRuns edge cases: exact fit without spurious ellipsis, tiny room with no empty run,
    // emoji 50% threshold in UTF-16 units, and consecutive gap collapse.
    expect(capRuns([{ kind: 'same', text: 'hello world ' }], 11)).toEqual([
      { kind: 'same', text: 'hello world' }
    ])
    expect(capRuns([{ kind: 'added', text: ' a' }], 1)).toEqual([])
    const emojiCapped = capRuns([{ kind: 'added', text: '🚀🚀🚀🚀🚀 alpha beta gamma' }], 12)
    expect(emojiCapped[0]?.text).not.toContain('\ufffd')
    expect(
      capRuns(
        [
          { kind: 'added', text: 'one' },
          { kind: 'gap', text: '' },
          { kind: 'same', text: '   ' },
          { kind: 'gap', text: '' },
          { kind: 'added', text: 'two' }
        ],
        40
      )
    ).toEqual([
      { kind: 'added', text: 'one' },
      { kind: 'gap', text: '' },
      { kind: 'added', text: 'two' }
    ])
  })

  test('ignores unchanged middle image inside resized span, suppresses invisible-space rename, and resets table row separators', () => {
    // Untouched middle image between two resized images must not report "image updated".
    const [resizedThree] = modifiedOf(
      doc(
        heading(2, 'Gallery', 'g1'),
        para(
          { type: 'image', attrs: { src: 'https://cdn.test/1.png', width: 300 } },
          { type: 'image', attrs: { src: 'https://cdn.test/2.png', width: 300 } },
          { type: 'image', attrs: { src: 'https://cdn.test/3.png', width: 300 } }
        )
      ),
      doc(
        heading(2, 'Gallery', 'g1'),
        para(
          { type: 'image', attrs: { src: 'https://cdn.test/1.png', width: 640 } },
          { type: 'image', attrs: { src: 'https://cdn.test/2.png', width: 300 } },
          { type: 'image', attrs: { src: 'https://cdn.test/3.png', width: 640 } }
        )
      )
    )
    expect(resizedThree.status).toBe('modified')
    expect(resizedThree.magnitude).toBeNull()
    expect(resizedThree.runs).toBeUndefined()

    // Invisible zero-width space surrounded by spaces collapses cleanly and does not emit previousText.
    const [zwspHeading] = modifiedOf(
      doc(heading(2, '🧰 \u200b Tools', 's1'), para(text('Body'))),
      doc(heading(2, '🧰 Tools', 's1'), para(text('Body')))
    )
    expect(zwspHeading.previousText).toBeUndefined()

    // 2x2 table with media at row 1 col 2 and row 2 col 1 must separate rows with space, not comma.
    const [tableMedia] = modifiedOf(
      doc(heading(2, 'Matrix', 'm1'), para(text('Intro'))),
      doc(heading(2, 'Matrix', 'm1'), para(text('Intro')), {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              { type: 'tableCell', content: [para(text('A'))] },
              {
                type: 'tableCell',
                content: [para({ type: 'image', attrs: { src: 'https://cdn.test/r1.png' } })]
              }
            ]
          },
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableCell',
                content: [para({ type: 'image', attrs: { src: 'https://cdn.test/r2.png' } })]
              },
              { type: 'tableCell', content: [para(text('B'))] }
            ]
          }
        ]
      })
    )
    const tableRun = (tableMedia.runs ?? []).map((r) => r.text).join('')
    expect(tableRun).toContain('A | image image | B')
    expect(tableRun).not.toContain('image, image')
  })

  test('Pass 4 duplicate-title disambiguation prefers high word similarity over tiny shared boilerplate block', () => {
    const uniqueBody =
      'Quarterly launch readiness checklist covering infrastructure load testing, failover drills, and regional monitoring.'
    const otherBody =
      'Hiring plan for backend engineering interns, interview rubrics, take-home exercises, and onboarding mentors.'
    const changes = changesOf(
      doc(
        heading(1, 'Plan', 'root'),
        heading(2, 'Notes', 'n1-old'),
        para(text('Summary')),
        para(text(uniqueBody)),
        heading(2, 'Notes', 'n2-old'),
        para(text('Summary')),
        para(text(otherBody))
      ),
      doc(
        heading(1, 'Plan', 'root'),
        heading(2, 'Notes', 'n1-new'),
        para(text('Overview')),
        para(text(`${uniqueBody} Verified.`)),
        heading(2, 'Notes', 'n2-new'),
        para(text('Summary')),
        para(text(otherBody))
      )
    )
    const modifiedNotes = changes.filter((s) => s.text === 'Notes' && s.status === 'modified')
    expect(modifiedNotes).toHaveLength(1)
    expect(modifiedNotes[0]?.tocId).toBe('n1-new')
  })
})

describe('diffSections — reparented blocks across deleted or inserted headings (#450)', () => {
  test('merge: deleting a heading and keeping its body omits the kept body from both sections while preserving status and magnitude', () => {
    const changes = changesOf(
      doc(
        heading(1, 'Alpha', 'a1'),
        para(text('Alpha intro.')),
        heading(2, 'Beta', 'b1'),
        para(text('Kept body paragraph.'))
      ),
      doc(heading(1, 'Alpha', 'a1'), para(text('Alpha intro.')), para(text('Kept body paragraph.')))
    )
    const alpha = changes.find((s) => s.text === 'Alpha')
    const beta = changes.find((s) => s.text === 'Beta')

    expect(alpha?.status).toBe('modified')
    expect(alpha?.magnitude).toEqual({
      wordsAdded: 3,
      wordsRemoved: 0,
      blocksBefore: 2,
      blocksAfter: 3
    })
    expect(alpha?.runs).toBeUndefined()
    expect(alpha?.excerpt).toBeUndefined()

    expect(beta?.status).toBe('removed')
    expect(beta?.magnitude).toEqual({
      wordsAdded: 0,
      wordsRemoved: 4,
      blocksBefore: 2,
      blocksAfter: 0
    })
    expect(beta?.runs).toBeUndefined()
    expect(beta?.removedExcerpt).toBeUndefined()
  })

  test('two deleted headings in a row keep both bodies out of removed and added runs', () => {
    const changes = changesOf(
      doc(
        heading(1, 'Alpha', 'a1'),
        para(text('Alpha intro.')),
        heading(2, 'Beta', 'b1'),
        para(text('First kept paragraph.')),
        heading(2, 'Gamma', 'g1'),
        para(text('Second kept paragraph.'))
      ),
      doc(
        heading(1, 'Alpha', 'a1'),
        para(text('Alpha intro.')),
        para(text('First kept paragraph.')),
        para(text('Second kept paragraph.'))
      )
    )
    const alpha = changes.find((s) => s.text === 'Alpha')
    const beta = changes.find((s) => s.text === 'Beta')
    const gamma = changes.find((s) => s.text === 'Gamma')

    expect(alpha?.status).toBe('modified')
    expect(alpha?.magnitude).toEqual({
      wordsAdded: 6,
      wordsRemoved: 0,
      blocksBefore: 2,
      blocksAfter: 4
    })
    expect(alpha?.runs).toBeUndefined()

    expect(beta?.status).toBe('removed')
    expect(beta?.magnitude?.wordsRemoved).toBe(4)
    expect(beta?.runs).toBeUndefined()
    expect(beta?.removedExcerpt).toBeUndefined()

    expect(gamma?.status).toBe('removed')
    expect(gamma?.magnitude?.wordsRemoved).toBe(4)
    expect(gamma?.runs).toBeUndefined()
    expect(gamma?.removedExcerpt).toBeUndefined()
  })

  test('turning a heading into a paragraph keeps its body out of runs while showing the new paragraph', () => {
    const changes = changesOf(
      doc(
        heading(1, 'Alpha', 'a1'),
        para(text('Alpha intro.')),
        heading(2, 'Old Subhead', 'b1'),
        para(text('Stayed untouched.'))
      ),
      doc(
        heading(1, 'Alpha', 'a1'),
        para(text('Alpha intro.')),
        para(text('Old Subhead')),
        para(text('Stayed untouched.'))
      )
    )
    const alpha = changes.find((s) => s.text === 'Alpha')
    const oldSub = changes.find((s) => s.text === 'Old Subhead')

    expect(alpha?.status).toBe('modified')
    expect(alpha?.magnitude).toEqual({
      wordsAdded: 4,
      wordsRemoved: 0,
      blocksBefore: 2,
      blocksAfter: 4
    })
    expect(alpha?.runs).toEqual([{ kind: 'added', text: 'Old Subhead' }])
    expect(alpha?.excerpt).toBe('Old Subhead')

    expect(oldSub?.status).toBe('removed')
    expect(oldSub?.magnitude?.wordsRemoved).toBe(4)
    expect(oldSub?.runs).toBeUndefined()
    expect(oldSub?.removedExcerpt).toBeUndefined()
  })

  test('split: inserting a heading omits moved tail from both sections, while an edited moved block still diffs', () => {
    const split = changesOf(
      doc(
        heading(1, 'Alpha', 'a1'),
        para(text('Stays under Alpha.')),
        para(text('Moves under Beta.'))
      ),
      doc(
        heading(1, 'Alpha', 'a1'),
        para(text('Stays under Alpha.')),
        heading(2, 'Beta', 'b1'),
        para(text('Moves under Beta.'))
      )
    )
    const alpha = split.find((s) => s.text === 'Alpha')
    const beta = split.find((s) => s.text === 'Beta')

    expect(alpha?.status).toBe('modified')
    expect(alpha?.magnitude).toEqual({
      wordsAdded: 0,
      wordsRemoved: 3,
      blocksBefore: 3,
      blocksAfter: 2
    })
    expect(alpha?.runs).toBeUndefined()
    expect(alpha?.removedExcerpt).toBeUndefined()

    expect(beta?.status).toBe('added')
    expect(beta?.magnitude).toEqual({
      wordsAdded: 4,
      wordsRemoved: 0,
      blocksBefore: 0,
      blocksAfter: 2
    })
    expect(beta?.runs).toBeUndefined()
    expect(beta?.excerpt).toBeUndefined()

    // An edited block that also changed section is not identical, so it still diffs on both sides.
    const editedSplit = changesOf(
      doc(
        heading(1, 'Alpha', 'a1'),
        para(text('Stays under Alpha.')),
        para(text('Original moved line.'))
      ),
      doc(
        heading(1, 'Alpha', 'a1'),
        para(text('Stays under Alpha.')),
        heading(2, 'Beta', 'b1'),
        para(text('Edited moved line.'))
      )
    )
    expect(editedSplit.find((s) => s.text === 'Alpha')?.runs).toEqual([
      { kind: 'removed', text: 'Original moved line.' }
    ])
    expect(editedSplit.find((s) => s.text === 'Beta')?.runs).toEqual([
      { kind: 'added', text: 'Edited moved line.' }
    ])
  })
})
