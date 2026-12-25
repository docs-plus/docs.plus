import { Schema } from '@tiptap/pm/model'
import type { Decoration } from '@tiptap/pm/view'
import { TextEncoder } from 'util'

import type { buildCompareDecorations as BuildCompareDecorationsFn } from './compareDecorations'

// jsdom omits TextEncoder on globalThis; `@docs.plus/doc-diff` reads it at module load.
if (typeof globalThis.TextEncoder === 'undefined') {
  globalThis.TextEncoder = TextEncoder as unknown as typeof globalThis.TextEncoder
}

let buildCompareDecorations: typeof BuildCompareDecorationsFn

beforeAll(async () => {
  buildCompareDecorations = (await import('./compareDecorations')).buildCompareDecorations
})

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*' },
    heading: {
      group: 'block',
      content: 'inline*',
      attrs: { level: { default: 1 }, 'toc-id': { default: null } }
    },
    bulletList: { group: 'block', content: 'listItem+' },
    orderedList: { group: 'block', content: 'listItem+', attrs: { start: { default: 1 } } },
    listItem: { content: 'paragraph block*' },
    taskList: { group: 'block', content: 'taskItem+' },
    taskItem: { content: 'block+', attrs: { checked: { default: false } } },
    text: { group: 'inline' }
  }
})

const headingNode = (level: number, text: string, tocId: string) => ({
  type: 'heading',
  attrs: { level, 'toc-id': tocId },
  content: [{ type: 'text', text }]
})

const decoAttrs = (d: Decoration) =>
  (d as Decoration & { type?: { attrs?: { class?: string } } }).type?.attrs

const okResult = (result: ReturnType<typeof BuildCompareDecorationsFn>) => {
  if ('error' in result) throw new Error(`expected decorations, got ${result.error}`)
  return result
}

describe('list changes that move no text', () => {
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

  test.each([
    ['a text item', li(p('b'))],
    ['an empty item', li(blank)]
  ])('%s added only under a sub-heading is a sub-heading change', (_name, added) => {
    const under = (...items: object[]) =>
      section(p('flat'), headingNode(3, 'Sub', 'sec-sub'), ul(...items))
    const result = okResult(
      buildCompareDecorations(schema, under(li(p('a'))), under(li(p('a')), added), {
        sectionTocId: 'sec-list',
        includeSubheadings: true,
        includeSubheadingsUserChoice: true
      })
    )
    expect(result.sectionStatus).toBe('subheadings-only')
    expect(result.steps).toHaveLength(1)
  })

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
