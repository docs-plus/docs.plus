import { describe, expect, test } from 'bun:test'
import { TiptapTransformer } from '@hocuspocus/transformer'
import { getSchema } from '@tiptap/core'
import * as Y from 'yjs'

import { migrationExtensions } from '../../../../lib/migration-extensions'
import { ydocToPmJson } from '../../../../lib/nested-flat-migration'
import { diffBlocks } from '../../domain/diffBlocks'
import { DIFF_PREVIEW_CHARS, MAX_DIFF_CHANGES, type VersionSnapshot } from '../../types'

const schema = getSchema(migrationExtensions)

const snapshot = (version: number, content: Record<string, unknown>[]): VersionSnapshot => ({
  version,
  data: Y.encodeStateAsUpdate(
    TiptapTransformer.toYdoc({ type: 'doc', content }, 'default', migrationExtensions)
  )
})

const paragraph = (text: string, attrs?: Record<string, unknown>) => ({
  type: 'paragraph',
  ...(attrs ? { attrs } : {}),
  content: [{ type: 'text', text }]
})

const heading = (text: string, tocId: string | null) => ({
  type: 'heading',
  attrs: { level: 1, 'toc-id': tocId },
  content: [{ type: 'text', text }]
})

const linkedParagraph = (tocId: string) => ({
  type: 'paragraph',
  content: [
    {
      type: 'text',
      text: 'docs',
      marks: [{ type: 'hyperlink', attrs: { href: 'https://docs.plus', 'toc-id': tocId } }]
    }
  ]
})

const diffOf = (before: VersionSnapshot | null, after: VersionSnapshot) => {
  const result = diffBlocks(before, after)
  if (!result.ok) throw result.error
  return result.diff
}

/** Y XML built by hand: the transformer mints one clientID per document, and
 *  these cases turn on which of two clients touched which item. */
const asClient = (
  clientId: number,
  mutate: (fragment: Y.XmlFragment) => void,
  base?: Uint8Array
): Uint8Array => {
  const ydoc = new Y.Doc()
  ydoc.clientID = clientId
  if (base) Y.applyUpdate(ydoc, base)
  mutate(ydoc.getXmlFragment('default'))
  return Y.encodeStateAsUpdate(ydoc)
}

const pmDocOf = (bytes: Uint8Array) => {
  const decoded = ydocToPmJson(bytes)
  if (!decoded.ok) throw decoded.error
  return schema.nodeFromJSON(decoded.json)
}

describe('diffBlocks', () => {
  test('reports nothing when only toc-id churned', () => {
    const diff = diffOf(
      snapshot(1, [heading('Title', 'a1'), linkedParagraph('a2')]),
      snapshot(2, [heading('Title', 'b1'), linkedParagraph('b2')])
    )

    expect(diff.changes).toEqual([])
    expect(diff.totalChanges).toBe(0)
    expect(diff.blocksBefore).toBe(2)
    expect(diff.blocksAfter).toBe(2)
    expect(diff.coarse).toBe(false)
    expect(diff.unattributed).toBe(false)
  })

  test('an edited paragraph is one change carrying both previews', () => {
    const diff = diffOf(
      snapshot(4, [paragraph('first'), paragraph('second'), paragraph('third')]),
      snapshot(5, [paragraph('first'), paragraph('second edited'), paragraph('third')])
    )

    expect(diff.totalChanges).toBe(1)
    expect(diff.changes[0]).toMatchObject({
      kind: 'changed',
      index: 1,
      nodeType: 'paragraph',
      before: 'second',
      after: 'second edited'
    })
    expect(diff.fromVersion).toBe(4)
    expect(diff.toVersion).toBe(5)
  })

  test('a paragraph replaced by a heading stays two events', () => {
    const diff = diffOf(
      snapshot(1, [paragraph('intro'), paragraph('body')]),
      snapshot(2, [paragraph('intro'), heading('body', null)])
    )

    expect(diff.totalChanges).toBe(2)
    expect(diff.changes.map((change) => change.kind).sort()).toEqual(['added', 'removed'])
    expect(diff.changes.find((change) => change.kind === 'added')?.nodeType).toBe('heading')
    expect(diff.changes.find((change) => change.kind === 'removed')?.nodeType).toBe('paragraph')
  })

  test('a removed block reports the older index and no positions', () => {
    const diff = diffOf(
      snapshot(1, [paragraph('one'), paragraph('two'), paragraph('three')]),
      snapshot(2, [paragraph('one'), paragraph('three')])
    )

    expect(diff.changes).toHaveLength(1)
    expect(diff.changes[0]).toMatchObject({ kind: 'removed', index: 1, before: 'two' })
    expect(diff.changes[0].from).toBeUndefined()
    expect(diff.changes[0].to).toBeUndefined()
    expect(diff.changes[0].clientIds).toEqual([])
  })

  test('an insertion does not mark every following block as changed', () => {
    const tail = Array.from({ length: 20 }, (_, index) => paragraph(`tail ${index}`))
    const diff = diffOf(
      snapshot(1, [paragraph('head'), ...tail]),
      snapshot(2, [paragraph('head'), paragraph('inserted'), ...tail])
    )

    expect(diff.totalChanges).toBe(1)
    expect(diff.changes[0]).toMatchObject({ kind: 'added', index: 1, after: 'inserted' })
  })

  test('an empty paragraph spans two positions and the walk matches content.size', () => {
    const after = snapshot(2, [
      { type: 'paragraph' },
      paragraph('after the empty one'),
      { type: 'paragraph' }
    ])
    const diff = diffOf(null, after)

    expect(diff.fromVersion).toBe(0)
    expect(diff.blocksBefore).toBe(0)
    expect(diff.totalChanges).toBe(3)
    expect(diff.changes.every((change) => change.kind === 'added')).toBe(true)
    expect(diff.changes[0]).toMatchObject({ from: 0, to: 2 })
    expect(diff.changes[2]).toMatchObject({ from: 23, to: 25 })

    const doc = pmDocOf(after.data)
    let sum = 0
    doc.forEach((child) => {
      sum += child.nodeSize
    })
    expect(sum).toBe(doc.content.size)
    expect(sum).toBe(25)
  })

  test('clips the list but still reports the true total', () => {
    const size = MAX_DIFF_CHANGES + 10
    const diff = diffOf(
      snapshot(
        1,
        Array.from({ length: size }, (_, index) => paragraph(`old ${index}`))
      ),
      snapshot(
        2,
        Array.from({ length: size }, (_, index) => paragraph(`new ${index}`))
      )
    )

    expect(diff.totalChanges).toBe(size)
    expect(diff.changes).toHaveLength(MAX_DIFF_CHANGES)
    expect(diff.changes.at(-1)?.index).toBe(MAX_DIFF_CHANGES - 1)
  })

  test('truncates a preview without materialising the whole block', () => {
    const long = 'x'.repeat(DIFF_PREVIEW_CHARS * 4)
    const diff = diffOf(snapshot(1, [paragraph('short')]), snapshot(2, [paragraph(long)]))

    expect(diff.changes[0].after).toHaveLength(DIFF_PREVIEW_CHARS)
  })

  test('fails closed on undecodable bytes', () => {
    const result = diffBlocks(null, { version: 1, data: new Uint8Array([9, 9, 9, 9]) })
    expect(result.ok).toBe(false)
  })

  test('handles unknown future extension nodes (chart/callout) and legacy PascalCase Image without failing', () => {
    const buildRawYdoc = (build: (fragment: Y.XmlFragment) => void): Uint8Array => {
      const ydoc = new Y.Doc()
      ydoc.clientID = 1001
      build(ydoc.getXmlFragment('default'))
      return Y.encodeStateAsUpdate(ydoc)
    }

    const beforeBytes = buildRawYdoc((fragment) => {
      const legacyImg = new Y.XmlElement('Image')
      legacyImg.setAttribute('src', 'https://cdn.test/a.png')
      const chart = new Y.XmlElement('chart')
      chart.setAttribute('title', 'Q1 Revenue')
      fragment.insert(0, [legacyImg, chart])
    })

    const afterBytes = buildRawYdoc((fragment) => {
      const legacyImg = new Y.XmlElement('Image')
      legacyImg.setAttribute('src', 'https://cdn.test/a.png')
      const chart = new Y.XmlElement('chart')
      chart.setAttribute('title', 'Q2 Revenue')
      const callout = new Y.XmlElement('callout')
      const calloutText = new Y.XmlText('Heads up')
      callout.insert(0, [calloutText])
      fragment.insert(0, [legacyImg, chart, callout])
    })

    const diff = diffOf({ version: 1, data: beforeBytes }, { version: 2, data: afterBytes })
    expect(diff.blocksBefore).toBe(2)
    expect(diff.blocksAfter).toBe(3)
    expect(diff.unattributed).toBe(false)
    expect(diff.changes.map((c) => ({ kind: c.kind, nodeType: c.nodeType }))).toEqual([
      { kind: 'changed', nodeType: 'chart' },
      { kind: 'added', nodeType: 'callout' }
    ])
    expect(diff.changes[1].after).toBe('Heads up')
    expect(diff.changes[1].clientIds).toEqual([1001])
  })

  test('yields unattributed: true when legacy nested-to-flat flattening changes block count', () => {
    const nestedBytes = asClient(1001, (fragment) => {
      const nestedHeading = new Y.XmlElement('heading')
      nestedHeading.setAttribute('level', '1')
      const ch = new Y.XmlElement('contentHeading')
      ch.insert(0, [new Y.XmlText('Legacy Title')])
      const cw = new Y.XmlElement('contentWrapper')
      const bodyP = new Y.XmlElement('paragraph')
      bodyP.insert(0, [new Y.XmlText('Body inside wrapper')])
      cw.insert(0, [bodyP])
      nestedHeading.insert(0, [ch, cw])
      fragment.insert(0, [nestedHeading])
    })

    const diff = diffOf(null, { version: 1, data: nestedBytes })
    expect(diff.blocksAfter).toBe(2)
    expect(diff.unattributed).toBe(true)
    expect(diff.changes.every((c) => c.clientIds.length === 0)).toBe(true)
  })
})
