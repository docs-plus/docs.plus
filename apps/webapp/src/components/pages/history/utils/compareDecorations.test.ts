import { Schema } from '@tiptap/pm/model'
import type { Decoration } from '@tiptap/pm/view'
import { TextEncoder } from 'util'

import type {
  buildActiveCompareStepDecoration as BuildActiveStepFn,
  buildCompareDecorations as BuildCompareDecorationsFn
} from './compareDecorations'

// jsdom omits TextEncoder on globalThis; `@docs.plus/doc-diff` reads it at module load.
if (typeof globalThis.TextEncoder === 'undefined') {
  globalThis.TextEncoder = TextEncoder as unknown as typeof globalThis.TextEncoder
}

let buildCompareDecorations: typeof BuildCompareDecorationsFn
let buildActiveCompareStepDecoration: typeof BuildActiveStepFn

beforeAll(async () => {
  const mod = await import('./compareDecorations')
  buildCompareDecorations = mod.buildCompareDecorations
  buildActiveCompareStepDecoration = mod.buildActiveCompareStepDecoration
})

/** Fixture schema covering text, headings, media leaves, tables, and Mermaid codeBlocks. */
const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*' },
    heading: {
      group: 'block',
      content: 'inline*',
      attrs: { level: { default: 1 }, 'toc-id': { default: null } }
    },
    codeBlock: {
      group: 'block',
      content: 'text*',
      code: true,
      attrs: { language: { default: null } }
    },
    horizontalRule: { group: 'block', atom: true },
    hardBreak: { group: 'inline', inline: true, atom: true },
    image: {
      group: 'inline',
      inline: true,
      atom: true,
      attrs: {
        src: { default: '' },
        alt: { default: null },
        caption: { default: null },
        width: { default: null }
      }
    },
    video: {
      group: 'block',
      atom: true,
      attrs: { src: { default: '' }, caption: { default: null } }
    },
    audio: {
      group: 'block',
      atom: true,
      attrs: { src: { default: '' }, title: { default: null }, caption: { default: null } }
    },
    vimeo: {
      group: 'block',
      atom: true,
      attrs: { src: { default: '' }, title: { default: true }, caption: { default: null } }
    },
    youtube: {
      group: 'block',
      atom: true,
      attrs: { src: { default: '' }, caption: { default: null } }
    },
    x: {
      group: 'block',
      atom: true,
      attrs: { src: { default: '' }, caption: { default: null } }
    },
    bulletList: { group: 'block', content: 'listItem+' },
    orderedList: { group: 'block', content: 'listItem+', attrs: { start: { default: 1 } } },
    listItem: { content: 'paragraph block*' },
    taskList: { group: 'block', content: 'taskItem+' },
    taskItem: { content: 'block+', attrs: { checked: { default: false } } },
    chartWidget: {
      group: 'block',
      atom: true,
      attrs: { title: { default: null }, series: { default: '' } }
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
    link: { attrs: { href: { default: '' } } }
  }
})

/** One paragraph from mixed inline pieces; a bare string becomes an unmarked text node. */
const para = (...pieces: (string | object)[]) => ({
  type: 'paragraph',
  content: pieces.map((piece) =>
    typeof piece === 'string' ? { type: 'text', text: piece } : piece
  )
})

const doc = (...paragraphs: string[]) => ({
  type: 'doc',
  content: paragraphs.map((text) => ({
    type: 'paragraph',
    content: text ? [{ type: 'text', text }] : []
  }))
})

const headingNode = (level: number, text: string, tocId?: string) => ({
  type: 'heading',
  attrs: { level, ...(tocId ? { 'toc-id': tocId } : {}) },
  content: text ? [{ type: 'text', text }] : []
})

// A widget decoration collapses to a point; an inline or node decoration spans a range.
const isWidget = (d: Decoration) => d.from === d.to
const isRange = (d: Decoration) => d.to > d.from

type DecInternal = Decoration & {
  type?: {
    attrs?: { class?: string; nodeName?: string }
    toDOM?: () => HTMLElement
  }
}

const decoAttrs = (d: Decoration) => (d as DecInternal).type?.attrs
const renderWidget = (d: Decoration): HTMLElement | null => {
  const fn = (d as DecInternal).type?.toDOM
  return typeof fn === 'function' ? fn() : null
}

const okResult = (result: ReturnType<typeof BuildCompareDecorationsFn>) => {
  if ('error' in result) throw new Error(`expected decorations, got ${result.error}`)
  return result
}

describe('buildCompareDecorations', () => {
  it('marks inserted text with native <ins> and returns stepper steps without sr-only text', () => {
    const docB = schema.nodeFromJSON(doc('one two three'))
    // Direct PMNode input for docB (no toJSON round-trip).
    const res = okResult(buildCompareDecorations(schema, doc('one two'), docB))
    expect(res.decorations.length).toBeGreaterThan(0)
    expect(res.decorations.every(isRange)).toBe(true)
    expect(res.decorations.some((d) => decoAttrs(d)?.nodeName === 'ins')).toBe(true)
    expect(res.decorations.some((d) => decoAttrs(d)?.class?.includes('history-diff-added'))).toBe(
      true
    )
    expect(res.steps.length).toBe(1)
    expect(res.coarse).toBe(false)
  })

  it('marks removed text with a native <del> widget containing zero sr-only elements', () => {
    const res = okResult(buildCompareDecorations(schema, doc('one two three'), doc('one two')))
    const widgets = res.decorations.filter(isWidget)
    expect(widgets.length).toBeGreaterThan(0)
    const el = renderWidget(widgets[0])
    expect(el?.tagName).toBe('DEL')
    expect(el?.className).toContain('history-diff-removed')
    expect(el?.querySelector('.sr-only')).toBeNull()
    expect(res.steps.length).toBe(1)
  })

  it('marks both sides of a replacement as one combined step', () => {
    const res = okResult(buildCompareDecorations(schema, doc('the quick fox'), doc('the slow fox')))
    expect(res.decorations.some(isRange)).toBe(true)
    expect(res.decorations.some(isWidget)).toBe(true)
    expect(res.steps.length).toBe(1)
  })

  it('marks mark-only edits with format decoration and zero duplicate <del> widgets', () => {
    const plain = { type: 'doc', content: [para('hello world')] }
    const bolded = {
      type: 'doc',
      content: [para('hello ', { type: 'text', text: 'world', marks: [{ type: 'strong' }] })]
    }
    const res = okResult(buildCompareDecorations(schema, plain, bolded))
    expect(res.decorations.length).toBeGreaterThan(0)
    expect(res.decorations.some(isWidget)).toBe(false)
    expect(res.decorations.some((d) => decoAttrs(d)?.class === 'history-diff-mark')).toBe(true)
    expect(res.steps.length).toBe(1)
  })

  it('marks a link href change without duplicating link text in <del>', () => {
    const linked = (href: string) => ({
      type: 'doc',
      content: [
        para({ type: 'text', text: 'the docs', marks: [{ type: 'link', attrs: { href } }] })
      ]
    })
    const res = okResult(
      buildCompareDecorations(schema, linked('https://a.example'), linked('https://b.example'))
    )
    expect(res.decorations.length).toBe(1)
    expect(res.decorations.some(isWidget)).toBe(false)
    expect(decoAttrs(res.decorations[0])?.class).toBe('history-diff-mark')
  })

  it('marks a heading level change as attr-only without duplicate text or phantom closing token', () => {
    const heading = (level: number) => ({
      type: 'doc',
      content: [headingNode(level, 'Section', 'sec-1')]
    })
    const res = okResult(buildCompareDecorations(schema, heading(2), heading(3)))
    expect(res.decorations.length).toBe(1)
    expect(decoAttrs(res.decorations[0])?.class).toBe('history-diff-attr')
    expect(res.steps.length).toBe(1)
  })

  it('ignores volatile toc-id and table colwidth drags', () => {
    const docWithVolatile = (tocId: string, colwidth: number[]) => ({
      type: 'doc',
      content: [
        headingNode(2, 'Table', tocId),
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', attrs: { colwidth }, content: [para('Alpha')] },
                { type: 'tableCell', attrs: { colwidth: [120] }, content: [para('Beta')] }
              ]
            }
          ]
        }
      ]
    })
    const res = okResult(
      buildCompareDecorations(schema, docWithVolatile('aaa', [100]), docWithVolatile('zzz', [240]))
    )
    expect(res.decorations).toEqual([])
    expect(res.steps).toEqual([])
  })

  it('renders removed media chips from docA.nodesBetween and node-decorates inserted leaves', () => {
    const withImage = {
      type: 'doc',
      content: [
        para('Before ', {
          type: 'image',
          attrs: { src: 'https://cdn.example/launch-gantt.png', alt: '' }
        }),
        { type: 'horizontalRule' }
      ]
    }
    const withoutImage = {
      type: 'doc',
      content: [
        para('Before '),
        { type: 'audio', attrs: { src: 'https://cdn.example/clip.mp3', title: 'Intro' } }
      ]
    }
    const res = okResult(buildCompareDecorations(schema, withImage, withoutImage))
    const widgetEls = res.decorations.filter(isWidget).map(renderWidget)
    const texts = widgetEls.map((el) => el?.textContent ?? '')
    expect(texts.some((t) => t.includes('Removed image: launch-gantt.png'))).toBe(true)
    expect(texts.some((t) => t.includes('Removed divider'))).toBe(true)
    expect(
      res.decorations.some((d) => decoAttrs(d)?.class?.includes('history-diff-added-leaf'))
    ).toBe(true)
  })

  it('wraps deleted table rows in <tr><td> so browsers never foster-parent outside <table>', () => {
    const makeTable = (rows: string[][]) => ({
      type: 'doc',
      content: [
        {
          type: 'table',
          content: rows.map((cells) => ({
            type: 'tableRow',
            content: cells.map((text) => ({
              type: 'tableCell',
              content: [para(text)]
            }))
          }))
        }
      ]
    })
    const before = makeTable([
      ['Row 1 A', 'Row 1 B'],
      ['Row 2 A', 'Row 2 B']
    ])
    const after = makeTable([['Row 1 A', 'Row 1 B']])

    const res = okResult(buildCompareDecorations(schema, before, after))
    const widgets = res.decorations.filter(isWidget)
    expect(widgets.length).toBeGreaterThan(0)
    const el = renderWidget(widgets[0])
    expect(el?.tagName).toBe('TR')
    expect(el?.className).toBe('history-diff-removed-row')
    expect(el?.querySelector('td del.history-diff-removed')?.textContent).toContain('Row 2 A')
  })

  it('decorates changed Mermaid diagrams for auto-unfold and renders deleted diagram chips', () => {
    const diagramDoc = (source: string) => ({
      type: 'doc',
      content: [
        {
          type: 'codeBlock',
          attrs: { language: 'mermaid' },
          content: [{ type: 'text', text: source }]
        }
      ]
    })

    const edited = okResult(
      buildCompareDecorations(schema, diagramDoc('graph LR\nA-->B'), diagramDoc('graph LR\nA-->C'))
    )
    expect(
      edited.decorations.some((d) => decoAttrs(d)?.class === 'history-diff-diagram-changed')
    ).toBe(true)

    const removed = okResult(
      buildCompareDecorations(schema, diagramDoc('graph LR\nA-->B'), doc('plain text'))
    )
    const removedTexts = removed.decorations
      .filter(isWidget)
      .map((d) => renderWidget(d)?.textContent ?? '')
    expect(removedTexts.some((t) => t.includes('Removed Mermaid diagram'))).toBe(true)
    expect(removedTexts.some((t) => t.includes('graph LR'))).toBe(false)
  })

  it('flags coarse when the per-block token budget is exceeded', () => {
    const bigA = doc('a '.repeat(40).trim())
    const bigB = doc('b '.repeat(40).trim())
    const res = okResult(buildCompareDecorations(schema, bigA, bigB, { maxBlockTokens: 16 }))
    expect(res.coarse).toBe(true)
    expect(res.steps.length).toBeGreaterThan(0)
  })

  it('handles all History at a Section states, auto-expand, sub-heading toggles, and scoped added diffs', () => {
    const base = {
      type: 'doc',
      content: [
        headingNode(1, 'Doc', 'doc-root'),
        headingNode(2, 'Alpha', 'sec-a'),
        para('Alpha body'),
        headingNode(3, 'Alpha child', 'sec-a-sub'),
        para('Child body'),
        headingNode(2, 'Beta', 'sec-b'),
        para('Beta body')
      ]
    }

    // 1. changed (flat range edited; Beta edits outside Alpha are ignored; hasSubheadings accurate)
    const alphaChanged = {
      type: 'doc',
      content: [
        headingNode(1, 'Doc', 'doc-root'),
        headingNode(2, 'Alpha', 'sec-a'),
        para('Alpha body updated'),
        headingNode(3, 'Alpha child', 'sec-a-sub'),
        para('Child body'),
        headingNode(2, 'Beta', 'sec-b'),
        para('Beta also updated')
      ]
    }
    const rChanged = okResult(
      buildCompareDecorations(schema, base, alphaChanged, { sectionTocId: 'sec-a' })
    )
    expect(rChanged.sectionStatus).toBe('changed')
    expect(rChanged.sectionHeadingText).toBe('Alpha')
    expect(rChanged.hasSubheadings).toBe(true)
    expect(rChanged.autoExpandedSubheadings).toBe(false)
    expect(rChanged.steps.length).toBe(1)

    // Leaf heading reports hasSubheadings: false.
    const rLeafChanged = okResult(
      buildCompareDecorations(schema, base, alphaChanged, { sectionTocId: 'sec-b' })
    )
    expect(rLeafChanged.sectionStatus).toBe('changed')
    expect(rLeafChanged.hasSubheadings).toBe(false)

    // 2. unchanged (only sibling Beta changed)
    const betaOnlyChanged = {
      type: 'doc',
      content: [
        headingNode(1, 'Doc', 'doc-root'),
        headingNode(2, 'Alpha', 'sec-a'),
        para('Alpha body'),
        headingNode(3, 'Alpha child', 'sec-a-sub'),
        para('Child body'),
        headingNode(2, 'Beta', 'sec-b'),
        para('Beta updated')
      ]
    }
    const rUnchanged = okResult(
      buildCompareDecorations(schema, base, betaOnlyChanged, { sectionTocId: 'sec-a' })
    )
    expect(rUnchanged.sectionStatus).toBe('unchanged')
    expect(rUnchanged.hasSubheadings).toBe(true)
    expect(rUnchanged.autoExpandedSubheadings).toBe(false)
    expect(rUnchanged.decorations).toEqual([])
    expect(rUnchanged.steps).toEqual([])

    // 3a. subheadings-only auto-expand (user has not explicitly picked "This heading only")
    const subOnlyChanged = {
      type: 'doc',
      content: [
        headingNode(1, 'Doc', 'doc-root'),
        headingNode(2, 'Alpha', 'sec-a'),
        para('Alpha body'),
        headingNode(3, 'Alpha child', 'sec-a-sub'),
        para('Child body changed'),
        headingNode(2, 'Beta', 'sec-b'),
        para('Beta body')
      ]
    }
    const rSubAuto = okResult(
      buildCompareDecorations(schema, base, subOnlyChanged, { sectionTocId: 'sec-a' })
    )
    expect(rSubAuto.sectionStatus).toBe('subheadings-only')
    expect(rSubAuto.hasSubheadings).toBe(true)
    expect(rSubAuto.autoExpandedSubheadings).toBe(true)
    expect(rSubAuto.decorations.length).toBeGreaterThan(0)
    expect(rSubAuto.steps.length).toBe(1)

    // 3b. explicit "This heading only" (includeSubheadings: false, includeSubheadingsUserChoice: true)
    const rSubFlatOnly = okResult(
      buildCompareDecorations(schema, base, subOnlyChanged, {
        sectionTocId: 'sec-a',
        includeSubheadings: false,
        includeSubheadingsUserChoice: true
      })
    )
    expect(rSubFlatOnly.sectionStatus).toBe('subheadings-only')
    expect(rSubFlatOnly.hasSubheadings).toBe(true)
    expect(rSubFlatOnly.autoExpandedSubheadings).toBe(false)
    expect(rSubFlatOnly.decorations).toEqual([])
    expect(rSubFlatOnly.steps).toEqual([])

    // 3c. explicit includeSubheadings: true when both flat and nested changed
    const bothFlatAndNestedChanged = {
      type: 'doc',
      content: [
        headingNode(1, 'Doc', 'doc-root'),
        headingNode(2, 'Alpha', 'sec-a'),
        para('Alpha body updated'),
        headingNode(3, 'Alpha child', 'sec-a-sub'),
        para('Child body updated'),
        headingNode(2, 'Beta', 'sec-b'),
        para('Beta also updated')
      ]
    }
    const rBothIncluded = okResult(
      buildCompareDecorations(schema, base, bothFlatAndNestedChanged, {
        sectionTocId: 'sec-a',
        includeSubheadings: true,
        includeSubheadingsUserChoice: true
      })
    )
    expect(rBothIncluded.sectionStatus).toBe('changed')
    expect(rBothIncluded.hasSubheadings).toBe(true)
    expect(rBothIncluded.autoExpandedSubheadings).toBe(false)
    expect(rBothIncluded.steps.length).toBe(2)

    // 4. added (!secA): strictly scoped to new section (text <ins>, media leaf, Mermaid diagram),
    // with zero decorations or steps leaking from simultaneous edits outside the section.
    const withNewSectionAndOutsideEdit = schema.nodeFromJSON({
      type: 'doc',
      content: [
        headingNode(1, 'Doc', 'doc-root'),
        headingNode(2, 'Alpha', 'sec-a'),
        para('Alpha edited outside new section'),
        headingNode(3, 'Alpha child', 'sec-a-sub'),
        para('Child body'),
        headingNode(2, 'Beta', 'sec-b'),
        para('Beta body'),
        headingNode(2, 'Gamma', 'sec-g'),
        para('Brand new text ', {
          type: 'image',
          attrs: { src: 'https://cdn.example/new-shot.png', alt: 'Shot' }
        }),
        {
          type: 'codeBlock',
          attrs: { language: 'mermaid' },
          content: [{ type: 'text', text: 'graph LR\nA-->B' }]
        }
      ]
    })
    const rAdded = okResult(
      buildCompareDecorations(schema, base, withNewSectionAndOutsideEdit, {
        sectionTocId: 'sec-g'
      })
    )
    expect(rAdded.sectionStatus).toBe('added')
    expect(rAdded.sectionHeadingText).toBe('Gamma')
    expect(rAdded.hasSubheadings).toBe(false)
    expect(rAdded.autoExpandedSubheadings).toBe(false)
    expect(rAdded.sectionHeadingPos).not.toBeNull()
    expect(rAdded.decorations.some((d) => decoAttrs(d)?.nodeName === 'ins')).toBe(true)
    expect(
      rAdded.decorations.some((d) => decoAttrs(d)?.class?.includes('history-diff-added-leaf'))
    ).toBe(true)
    expect(
      rAdded.decorations.some((d) => decoAttrs(d)?.class === 'history-diff-diagram-changed')
    ).toBe(true)
    expect(rAdded.steps.length).toBeGreaterThan(0)
    // Every decoration and stepper target must stay strictly at or after Gamma's headingPos.
    for (const d of rAdded.decorations) {
      expect(d.from).toBeGreaterThanOrEqual(rAdded.sectionHeadingPos!)
    }
    for (const step of rAdded.steps) {
      expect(step.from).toBeGreaterThanOrEqual(rAdded.sectionHeadingPos!)
    }

    // 5. not-in-active (section missing in B)
    const rNotInActive = okResult(
      buildCompareDecorations(schema, withNewSectionAndOutsideEdit, base, {
        sectionTocId: 'sec-g'
      })
    )
    expect(rNotInActive.sectionStatus).toBe('not-in-active')
    expect(rNotInActive.sectionHeadingText).toBe('Gamma')
    expect(rNotInActive.sectionHeadingPos).toBeNull()
    expect(rNotInActive.hasSubheadings).toBe(false)
    expect(rNotInActive.decorations).toEqual([])
    expect(rNotInActive.steps).toEqual([])

    // 6. duplicate (duplicate toc-id in B, and duplicate toc-id in A)
    const dupInB = {
      type: 'doc',
      content: [
        headingNode(2, 'Alpha 1', 'sec-a'),
        para('First'),
        headingNode(2, 'Alpha 2', 'sec-a'),
        para('Second')
      ]
    }
    const rDupB = okResult(buildCompareDecorations(schema, base, dupInB, { sectionTocId: 'sec-a' }))
    expect(rDupB.sectionStatus).toBe('duplicate')
    expect(rDupB.sectionHeadingText).toBe('Alpha')
    expect(rDupB.sectionHeadingPos).toBeNull()
    expect(rDupB.decorations).toEqual([])
    expect(rDupB.steps).toEqual([])

    const rDupA = okResult(buildCompareDecorations(schema, dupInB, base, { sectionTocId: 'sec-a' }))
    expect(rDupA.sectionStatus).toBe('duplicate')
    expect(rDupA.sectionHeadingText).toBe('Alpha')
    expect(rDupA.decorations).toEqual([])
    expect(rDupA.steps).toEqual([])
  })

  it('decorates bare empty newly-added headings and auto-expands empty parent headings with sub-headings', () => {
    const base = {
      type: 'doc',
      content: [headingNode(1, 'Doc', 'doc-root'), para('Intro')]
    }

    // 1. Bare empty newly-added leaf heading emits a node highlight and 1 stepper stop.
    const withEmptyLeaf = {
      type: 'doc',
      content: [...base.content, headingNode(2, '', 'sec-empty')]
    }
    const rEmptyLeaf = okResult(
      buildCompareDecorations(schema, base, withEmptyLeaf, { sectionTocId: 'sec-empty' })
    )
    expect(rEmptyLeaf.sectionStatus).toBe('added')
    expect(rEmptyLeaf.autoExpandedSubheadings).toBe(false)
    expect(rEmptyLeaf.decorations).toHaveLength(1)
    expect(decoAttrs(rEmptyLeaf.decorations[0])?.class).toBe('history-diff-added')
    expect(rEmptyLeaf.steps).toHaveLength(1)
    expect(rEmptyLeaf.steps[0].from).toBe(rEmptyLeaf.sectionHeadingPos)

    // 2. Empty newly-added parent heading with non-empty child sub-heading auto-expands.
    const withEmptyParentAndChild = {
      type: 'doc',
      content: [
        ...base.content,
        headingNode(2, '', 'sec-empty-parent'),
        headingNode(3, 'Nested child', 'sec-empty-child'),
        para('Child content')
      ]
    }
    const rEmptyParentAuto = okResult(
      buildCompareDecorations(schema, base, withEmptyParentAndChild, {
        sectionTocId: 'sec-empty-parent'
      })
    )
    expect(rEmptyParentAuto.sectionStatus).toBe('added')
    expect(rEmptyParentAuto.hasSubheadings).toBe(true)
    expect(rEmptyParentAuto.autoExpandedSubheadings).toBe(true)
    expect(rEmptyParentAuto.decorations.some((d) => decoAttrs(d)?.nodeName === 'ins')).toBe(true)
    expect(rEmptyParentAuto.steps.length).toBeGreaterThan(0)

    // 3. Explicit "This heading only" on empty newly-added parent skips auto-expand and highlights the heading node.
    const rEmptyParentFlatOnly = okResult(
      buildCompareDecorations(schema, base, withEmptyParentAndChild, {
        sectionTocId: 'sec-empty-parent',
        includeSubheadings: false,
        includeSubheadingsUserChoice: true
      })
    )
    expect(rEmptyParentFlatOnly.sectionStatus).toBe('added')
    expect(rEmptyParentFlatOnly.autoExpandedSubheadings).toBe(false)
    expect(rEmptyParentFlatOnly.decorations).toHaveLength(1)
    expect(decoAttrs(rEmptyParentFlatOnly.decorations[0])?.class).toBe('history-diff-added')
    expect(rEmptyParentFlatOnly.steps).toHaveLength(1)
  })

  it('builds an isolated active-step decoration for both range and point steps', () => {
    const pmDoc = schema.nodeFromJSON(doc('hello world'))
    const rangeDeco = buildActiveCompareStepDecoration(pmDoc, { from: 1, to: 6 })
    expect(rangeDeco).not.toBeNull()
    expect(decoAttrs(rangeDeco!)?.class).toBe('history-diff-step-current')

    const pointDeco = buildActiveCompareStepDecoration(pmDoc, { from: 4, to: 4 })
    expect(pointDeco).not.toBeNull()
    expect(decoAttrs(pointDeco!)?.class).toBe('history-diff-step-current')
  })

  it('reports undecodable content instead of throwing', () => {
    const result = buildCompareDecorations(
      schema,
      { type: 'doc', content: [{ type: 'not_a_real_node' }] },
      doc('one')
    )
    expect(result).toEqual({ error: 'undecodable' })
  })

  it('distinguishes replaced media src (added-leaf + removed chip) from same-src caption/resize edits', () => {
    const imgDoc = (attrs: Record<string, unknown>) => ({
      type: 'doc',
      content: [para({ type: 'image', attrs })]
    })

    const replaced = okResult(
      buildCompareDecorations(
        schema,
        imgDoc({ src: 'https://cdn.example/old.png', caption: 'Old shot' }),
        imgDoc({ src: 'https://cdn.example/new.png', caption: 'New shot' })
      )
    )
    expect(
      replaced.decorations.some((d) => decoAttrs(d)?.class?.includes('history-diff-added-leaf'))
    ).toBe(true)
    const removedTexts = replaced.decorations
      .filter(isWidget)
      .map((d) => renderWidget(d)?.textContent ?? '')
    expect(removedTexts).toContain('Removed image: Old shot')

    const captionOnly = okResult(
      buildCompareDecorations(
        schema,
        imgDoc({ src: 'https://cdn.example/same.png', caption: 'Old shot' }),
        imgDoc({ src: 'https://cdn.example/same.png', caption: 'New shot' })
      )
    )
    expect(captionOnly.decorations.some((d) => decoAttrs(d)?.class === 'history-diff-attr')).toBe(
      true
    )
    expect(captionOnly.decorations.some(isWidget)).toBe(false)
  })

  it('reads caption ahead of boolean Vimeo title, supports custom leaf extensions, and normalizes legacy media', () => {
    const vimeoDeleted = okResult(
      buildCompareDecorations(
        schema,
        {
          type: 'doc',
          content: [
            {
              type: 'vimeo',
              attrs: { src: 'https://vimeo.com/123', title: true, caption: 'Customer story' }
            }
          ]
        },
        doc('Done')
      )
    )
    const vimeoTexts = vimeoDeleted.decorations
      .filter(isWidget)
      .map((d) => renderWidget(d)?.textContent ?? '')
    expect(vimeoTexts.some((t) => t.includes('Removed Vimeo video: Customer story'))).toBe(true)

    const chartDeleted = okResult(
      buildCompareDecorations(
        schema,
        { type: 'doc', content: [{ type: 'chartWidget', attrs: { title: 'Q4 ARR' } }] },
        doc('Done')
      )
    )
    const chartTexts = chartDeleted.decorations
      .filter(isWidget)
      .map((d) => renderWidget(d)?.textContent ?? '')
    expect(chartTexts.some((t) => t.includes('Removed chart widget: Q4 ARR'))).toBe(true)

    const legacyCompared = okResult(
      buildCompareDecorations(
        schema,
        {
          type: 'doc',
          content: [
            para({
              type: 'Image',
              attrs: { src: 'https://cdn.example/legacy.png', alt: 'Legacy' }
            }),
            { type: 'Twitter', attrs: { src: 'https://x.com/user/status/42' } }
          ]
        },
        {
          type: 'doc',
          content: [
            para({ type: 'image', attrs: { src: 'https://cdn.example/modern.png', alt: 'Modern' } })
          ]
        }
      )
    )
    const legacyTexts = legacyCompared.decorations
      .filter(isWidget)
      .map((d) => renderWidget(d)?.textContent ?? '')
    expect(legacyTexts.some((t) => t.includes('Removed image: Legacy'))).toBe(true)
    expect(legacyTexts.some((t) => t.includes('Removed X post: 42'))).toBe(true)

    const hardBreakOnly = okResult(
      buildCompareDecorations(
        schema,
        { type: 'doc', content: [para('Hi')] },
        { type: 'doc', content: [para('Hi', { type: 'hardBreak' })] }
      )
    )
    expect(hardBreakOnly.decorations).toEqual([])
    expect(hardBreakOnly.steps).toEqual([])
  })

  it('handles resized media beside edited text, clean YouTube/UUID removed labels, Mermaid pure delete, task toggles, and section-scoped media', () => {
    // 1. Same-src resized image merged with adjacent text edit -> attr decoration, no bogus Removed image chip.
    const resizedWithText = okResult(
      buildCompareDecorations(
        schema,
        {
          type: 'doc',
          content: [
            para(
              { type: 'image', attrs: { src: 'https://cdn.example/pic.png', width: 200 } },
              ' old'
            )
          ]
        },
        {
          type: 'doc',
          content: [
            para(
              { type: 'image', attrs: { src: 'https://cdn.example/pic.png', width: 480 } },
              ' new'
            )
          ]
        }
      )
    )
    expect(
      resizedWithText.decorations.some((d) => decoAttrs(d)?.class === 'history-diff-attr')
    ).toBe(true)
    const resizedWidgetTexts = resizedWithText.decorations
      .filter(isWidget)
      .map((d) => renderWidget(d)?.textContent ?? '')
    expect(resizedWidgetTexts.some((t) => t.includes('Removed image'))).toBe(false)

    // 2. Deleted YouTube watch URL and UUID media URL omit noisy `: watch` / raw UUID suffixes.
    const noisyRemoved = okResult(
      buildCompareDecorations(
        schema,
        {
          type: 'doc',
          content: [
            { type: 'youtube', attrs: { src: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } },
            para({
              type: 'image',
              attrs: { src: 'https://cdn.example/550e8400-e29b-41d4-a716-446655440000' }
            })
          ]
        },
        doc('Done')
      )
    )
    const noisyTexts = noisyRemoved.decorations
      .filter(isWidget)
      .map((d) => renderWidget(d)?.textContent ?? '')
    expect(noisyTexts).toContain('Removed YouTube video')
    expect(noisyTexts).toContain('Removed image')
    expect(noisyTexts.some((t) => t.includes('watch') || t.includes('550e8400'))).toBe(false)

    // 3. Pure deletion inside a Mermaid diagram still auto-unfolds via history-diff-diagram-changed.
    const mermaidPureDelete = okResult(
      buildCompareDecorations(
        schema,
        {
          type: 'doc',
          content: [
            {
              type: 'codeBlock',
              attrs: { language: 'mermaid' },
              content: [{ type: 'text', text: 'graph LR\nA-->B\nB-->C' }]
            }
          ]
        },
        {
          type: 'doc',
          content: [
            {
              type: 'codeBlock',
              attrs: { language: 'mermaid' },
              content: [{ type: 'text', text: 'graph LR\nA-->B' }]
            }
          ]
        }
      )
    )
    expect(
      mermaidPureDelete.decorations.some(
        (d) => decoAttrs(d)?.class === 'history-diff-diagram-changed'
      )
    ).toBe(true)

    // 4. Task checkbox toggle paints history-diff-attr and creates a stepper stop.
    const taskToggle = okResult(
      buildCompareDecorations(
        schema,
        {
          type: 'doc',
          content: [
            {
              type: 'taskList',
              content: [{ type: 'taskItem', attrs: { checked: false }, content: [para('Ship')] }]
            }
          ]
        },
        {
          type: 'doc',
          content: [
            {
              type: 'taskList',
              content: [{ type: 'taskItem', attrs: { checked: true }, content: [para('Ship')] }]
            }
          ]
        }
      )
    )
    expect(taskToggle.decorations.some((d) => decoAttrs(d)?.class === 'history-diff-attr')).toBe(
      true
    )
    expect(taskToggle.steps.length).toBe(1)

    // 5. Section-scoped media-only replacement reports `changed` with visible decorations.
    const sectionMedia = okResult(
      buildCompareDecorations(
        schema,
        {
          type: 'doc',
          content: [
            headingNode(2, 'Media', 'sec-m'),
            para({ type: 'image', attrs: { src: 'https://cdn.example/v1.png' } })
          ]
        },
        {
          type: 'doc',
          content: [
            headingNode(2, 'Media', 'sec-m'),
            para({ type: 'image', attrs: { src: 'https://cdn.example/v2.png' } })
          ]
        },
        { sectionTocId: 'sec-m' }
      )
    )
    expect(sectionMedia.sectionStatus).toBe('changed')
    expect(sectionMedia.steps.length).toBe(1)
  })

  it('classifies boundary deletions at secB.flat.to accurately under includeSubheadings without a second diff', () => {
    const base = {
      type: 'doc',
      content: [
        headingNode(1, 'Doc', 'doc-root'),
        headingNode(2, 'Alpha', 'sec-a'),
        para('Alpha intro'),
        para('Alpha trailing flat paragraph'),
        headingNode(3, 'Child 1', 'sec-a-sub-1'),
        para('Child 1 body'),
        headingNode(3, 'Child 2', 'sec-a-sub-2'),
        para('Child 2 body')
      ]
    }

    // Deleting the last flat paragraph right before Child 1 places the widget at secB.flat.to
    // (step.from === secB.flat.to), yet change.fromA < secA.flat.to -> MUST report 'changed'.
    const deletedLastFlatPara = {
      type: 'doc',
      content: [
        headingNode(1, 'Doc', 'doc-root'),
        headingNode(2, 'Alpha', 'sec-a'),
        para('Alpha intro'),
        headingNode(3, 'Child 1', 'sec-a-sub-1'),
        para('Child 1 body'),
        headingNode(3, 'Child 2', 'sec-a-sub-2'),
        para('Child 2 body')
      ]
    }
    const rFlatBoundaryDel = okResult(
      buildCompareDecorations(schema, base, deletedLastFlatPara, {
        sectionTocId: 'sec-a',
        includeSubheadings: true,
        includeSubheadingsUserChoice: true
      })
    )
    expect(rFlatBoundaryDel.sectionStatus).toBe('changed')
    expect(rFlatBoundaryDel.steps).toHaveLength(1)

    // Deleting Child 1 right at secA.flat.to / secB.flat.to touches ONLY nested -> 'subheadings-only'.
    const deletedFirstSubheading = {
      type: 'doc',
      content: [
        headingNode(1, 'Doc', 'doc-root'),
        headingNode(2, 'Alpha', 'sec-a'),
        para('Alpha intro'),
        para('Alpha trailing flat paragraph'),
        headingNode(3, 'Child 2', 'sec-a-sub-2'),
        para('Child 2 body')
      ]
    }
    const rNestedBoundaryDel = okResult(
      buildCompareDecorations(schema, base, deletedFirstSubheading, {
        sectionTocId: 'sec-a',
        includeSubheadings: true,
        includeSubheadingsUserChoice: true
      })
    )
    expect(rNestedBoundaryDel.sectionStatus).toBe('subheadings-only')
    expect(rNestedBoundaryDel.steps).toHaveLength(1)
  })
})

describe('list changes that move no text (F-07)', () => {
  const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
  const list =
    (type: string) =>
    (...content: object[]) => ({ type, content })
  const ul = list('bulletList')
  const ol = list('orderedList')
  const tl = list('taskList')
  const li = list('listItem')
  const blank = { type: 'paragraph' }
  const task = list('taskItem')
  const section = (...content: object[]) => ({
    type: 'doc',
    content: [headingNode(2, 'Sec', 'sec-list'), ...content]
  })

  /** Each decorated node as `type:text`, plus the section status. */
  const marked = (before: object[], after: object[]) => {
    const docB = schema.nodeFromJSON(section(...after))
    const result = okResult(
      buildCompareDecorations(schema, section(...before), docB, { sectionTocId: 'sec-list' })
    )
    const nodes = result.decorations.map((d) => {
      expect(decoAttrs(d)?.class).toBe('history-diff-attr')
      const node = docB.nodeAt(d.from)!
      expect(d.to).toBe(d.from + node.nodeSize)
      return `${node.type.name}:${node.textContent}`
    })
    // Stepping to a change must land on the same nodes.
    expect(result.steps.map((s) => `${s.from}-${s.to}`)).toEqual(
      result.decorations.map((d) => `${d.from}-${d.to}`)
    )
    return { status: result.sectionStatus, nodes }
  }

  test.each<[string, object[], object[], string[]]>([
    [
      'outdent an item',
      [ul(li(p('a'), ul(li(p('b')))), li(p('c')))],
      [ul(li(p('a')), li(p('b')), li(p('c')))],
      ['listItem:b']
    ],
    [
      'outdent the last nested item',
      [ul(li(p('a'), ul(li(p('b')))))],
      [ul(li(p('a')), li(p('b')))],
      ['listItem:b']
    ],
    [
      'bullets to a checklist',
      [ul(li(p('x')), li(p('y')))],
      [tl(task(p('x')), task(p('y')))],
      ['taskList:xy']
    ],
    [
      'nested bullets to a checklist',
      [ol(li(p('p'), ul(li(p('x')), li(p('y')))))],
      [ol(li(p('p'), tl(task(p('x')), task(p('y')))))],
      ['taskList:xy']
    ],
    [
      'split one list',
      [ol(li(p('a')), li(p('b')))],
      [ol(li(p('a'))), ol(li(p('b')))],
      ['orderedList:b']
    ],
    [
      'join two lists',
      [ol(li(p('a'))), ol(li(p('b')))],
      [ol(li(p('a')), li(p('b')))],
      ['listItem:b']
    ],
    [
      'lift an item to a paragraph',
      [ul(li(p('a')), li(p('b')))],
      [ul(li(p('a'))), p('b')],
      ['paragraph:b']
    ],
    [
      'wrap paragraphs in a list',
      [p('a'), p('b')],
      [ul(li(p('a')), li(p('b')))],
      ['bulletList:ab']
    ],
    [
      'bullets to numbers, with the next paragraph left alone',
      [ul(li(p('a')), li(p('b'))), p('same')],
      [ol(li(p('a')), li(p('b'))), p('same')],
      ['orderedList:ab']
    ],
    [
      'a type change, with the next sub-heading left alone',
      [ul(li(p('a'))), headingNode(3, 'Next', 'sec-next')],
      [tl(task(p('a'))), headingNode(3, 'Next', 'sec-next')],
      ['taskList:a']
    ],
    [
      'an empty item added at the end',
      [ul(li(p('a')), li(p('b'))), p('z')],
      [ul(li(p('a')), li(p('b')), li(blank)), p('z')],
      ['listItem:']
    ]
  ])('%s', (_name, before, after, nodes) => {
    expect(marked(before, after)).toEqual({ status: 'changed', nodes })
  })

  test('a removed empty item marks no other block', () => {
    const before = [ul(li(p('a')), li(blank), li(p('b')))]
    expect(marked(before, [ul(li(p('a')), li(p('b')))])).toEqual({
      status: 'unchanged',
      nodes: []
    })
  })

  test.each(['added', 'removed'])(
    'an item %s above one with the same first letter leaves the sub-list alone',
    (change) => {
      const milk = li(p('Buy milk'), ul(li(p('skimmed'))))
      const short = [ul(milk)]
      const long = [ul(li(p('Book a room')), milk)]
      const [before, after] = change === 'added' ? [short, long] : [long, short]
      const result = okResult(
        buildCompareDecorations(
          schema,
          section(...before),
          schema.nodeFromJSON(section(...after)),
          {
            sectionTocId: 'sec-list'
          }
        )
      )
      const moved = result.decorations.filter((d) => decoAttrs(d)?.class === 'history-diff-attr')
      expect(moved).toEqual([])
    }
  )

  test('two joined paragraphs outside a list stay as they were', () => {
    expect(marked([p('a'), p('b')], [p('ab')])).toEqual({ status: 'unchanged', nodes: [] })
  })

  // A loose bound: it catches one scan of the list per item, not a slow machine.
  const LONG = 40_000
  const long = (last: string) =>
    Array.from({ length: LONG }, (_, i) => li(p(i === LONG - 1 ? last : 'a')))

  test.each<[string, object, object]>([
    ['one word edited', ul(...long('a')), ul(...long('b'))],
    ['every item retyped', ul(...long('a')), ol(...long('a'))]
  ])(
    'a very long list with %s is compared in bounded time',
    (_name, before, after) => {
      const start = performance.now()
      const result = okResult(buildCompareDecorations(schema, section(before), section(after)))
      expect(performance.now() - start).toBeLessThan(2000)
      expect(result.decorations.length).toBeGreaterThan(0)
    },
    60_000
  )
})
