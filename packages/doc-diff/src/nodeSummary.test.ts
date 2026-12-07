import { Schema } from '@tiptap/pm/model'
import { describe, expect, test } from 'bun:test'

import {
  collectCompleteMermaidBlocks,
  collectTouchedMermaidBlocks,
  collectTrackedLeaves,
  hasLegacyMediaNodes,
  humanizeNodeType,
  isMediaLayoutOnlyChange,
  isMediaSourceReplaced,
  isMermaidCodeBlock,
  isPMNode,
  isTrackedNonTextLeaf,
  normalizeLegacyMediaJson,
  readMediaSource,
  readNodeDetail
} from './nodeSummary'

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*' },
    codeBlock: { group: 'block', content: 'text*', attrs: { language: { default: null } } },
    hardBreak: { group: 'inline', inline: true, atom: true },
    horizontalRule: { group: 'block', atom: true },
    mediaUploadPlaceholder: { group: 'block', atom: true },
    image: {
      group: 'inline',
      inline: true,
      atom: true,
      attrs: {
        src: { default: null },
        alt: { default: null },
        caption: { default: null },
        width: { default: null },
        align: { default: null },
        keyId: { default: null },
        meta: { default: null }
      }
    },
    chartWidget: {
      group: 'block',
      atom: true,
      attrs: { title: { default: null }, url: { default: null } }
    },
    text: { group: 'inline' }
  }
})

describe('nodeSummary', () => {
  test('humanizes known media/embed nodes, legacy PascalCase names, and custom extension nodes', () => {
    expect(humanizeNodeType('image')).toBe('image')
    expect(humanizeNodeType('youtube')).toBe('YouTube video')
    expect(humanizeNodeType('x')).toBe('X post')
    expect(humanizeNodeType('horizontalRule')).toBe('divider')
    expect(humanizeNodeType('Twitter')).toBe('X post')
    expect(humanizeNodeType('Youtube')).toBe('YouTube video')
    expect(humanizeNodeType('chartWidget')).toBe('chart widget')
    expect(humanizeNodeType('file_attachment')).toBe('file attachment')
  })

  test('detects Mermaid code blocks case-insensitively', () => {
    expect(isMermaidCodeBlock(schema.nodes.codeBlock.create({ language: 'mermaid' }))).toBe(true)
    expect(isMermaidCodeBlock(schema.nodes.codeBlock.create({ language: ' Mermaid ' }))).toBe(true)
    expect(isMermaidCodeBlock(schema.nodes.codeBlock.create({ language: 'ts' }))).toBe(false)
    expect(isMermaidCodeBlock(schema.nodes.paragraph.create())).toBe(false)
  })

  test('tracks media, divider, and custom leaf nodes while excluding silent leaves', () => {
    expect(isTrackedNonTextLeaf(schema.nodes.image.create())).toBe(true)
    expect(isTrackedNonTextLeaf(schema.nodes.horizontalRule.create())).toBe(true)
    expect(isTrackedNonTextLeaf(schema.nodes.chartWidget.create())).toBe(true)
    expect(isTrackedNonTextLeaf(schema.nodes.hardBreak.create())).toBe(false)
    expect(isTrackedNonTextLeaf(schema.nodes.mediaUploadPlaceholder.create())).toBe(false)
    expect(isTrackedNonTextLeaf(schema.text('hello'))).toBe(false)
  })

  test('reads caption before alt/title, ignores non-string Vimeo title booleans, and rejects data URLs', () => {
    expect(readNodeDetail({ caption: 'Launch demo', alt: 'Fallback alt', title: true })).toBe(
      'Launch demo'
    )
    expect(
      readNodeDetail(
        { title: true, src: 'https://cdn.test/clip.mp4' },
        { includeSrcFallback: true }
      )
    ).toBe('clip.mp4')
    expect(
      readNodeDetail({ src: 'data:image/png;base64,AAAA' }, { includeSrcFallback: true })
    ).toBe('')
    expect(
      readNodeDetail(
        { src: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
        { includeSrcFallback: true }
      )
    ).toBe('')
    expect(
      readNodeDetail(
        { src: 'https://cdn.test/media/550e8400-e29b-41d4-a716-446655440000' },
        { includeSrcFallback: true }
      )
    ).toBe('')
    expect(readNodeDetail({ caption: 'Line 1\nLine 2\u0000' })).toBe('Line 1 Line 2')
  })

  test('distinguishes media src/url replacement from in-place attr edits', () => {
    const a = schema.nodes.image.create({ src: 'https://cdn.test/a.png', caption: 'Old' })
    const bSameSrc = schema.nodes.image.create({ src: 'https://cdn.test/a.png', caption: 'New' })
    const bNewSrc = schema.nodes.image.create({ src: 'https://cdn.test/b.png', caption: 'Old' })
    expect(isMediaSourceReplaced(a, bSameSrc)).toBe(false)
    expect(isMediaSourceReplaced(a, bNewSrc)).toBe(true)

    const chartA = schema.nodes.chartWidget.create({ url: 'https://charts.test/v1' })
    const chartB = schema.nodes.chartWidget.create({ url: 'https://charts.test/v2' })
    expect(isMediaSourceReplaced(chartA, chartB)).toBe(true)
  })

  test('rejects >48-char hex hashes and never leaks fake docs.plus host on long relative URLs', () => {
    const sha256Hex = 'a'.repeat(64)
    expect(
      readNodeDetail({ src: `https://cdn.test/media/${sha256Hex}` }, { includeSrcFallback: true })
    ).toBe('')
    expect(readNodeDetail({ src: `/media/${sha256Hex}` }, { includeSrcFallback: true })).toBe('')

    const longFilename = 'very-long-human-readable-filename-exceeding-forty-eight-characters.png'
    expect(longFilename.length).toBeGreaterThan(48)
    // Relative URL >48 chars must return empty, never fake 'docs.plus' host.
    expect(readNodeDetail({ src: `/uploads/${longFilename}` }, { includeSrcFallback: true })).toBe(
      ''
    )
    // Relative URL <=48 chars still returns its filename.
    expect(readNodeDetail({ src: '/uploads/hero.png' }, { includeSrcFallback: true })).toBe(
      'hero.png'
    )
    // Explicit https:// URL >48 chars falls back to its real hostname.
    expect(
      readNodeDetail(
        { src: `https://assets.example.org/uploads/${longFilename}` },
        { includeSrcFallback: true }
      )
    ).toBe('assets.example.org')
  })

  test('collects tracked leaves, complete Mermaid blocks, and touched Mermaid blocks consistently', () => {
    const doc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Before ' },
            { type: 'image', attrs: { src: 'https://cdn.test/a.png' } },
            { type: 'hardBreak' },
            { type: 'text', text: ' after' }
          ]
        },
        {
          type: 'codeBlock',
          attrs: { language: 'mermaid' },
          content: [{ type: 'text', text: 'graph LR\nA-->B' }]
        },
        { type: 'horizontalRule' },
        { type: 'mediaUploadPlaceholder' }
      ]
    })

    const allLeaves = collectTrackedLeaves(doc, 0, doc.content.size)
    expect(allLeaves.map((hit) => hit.node.type.name)).toEqual(['image', 'horizontalRule'])

    const mermaidStart = doc.child(0).nodeSize
    const mermaidNode = doc.child(1)
    const mermaidEnd = mermaidStart + mermaidNode.nodeSize

    // Partial interior slice does not match complete Mermaid blocks, but matches touched blocks.
    const interiorPoint = mermaidStart + 4
    expect(collectCompleteMermaidBlocks(doc, interiorPoint, interiorPoint + 3)).toEqual([])
    expect(collectTouchedMermaidBlocks(doc, interiorPoint, interiorPoint)).toEqual([
      { node: mermaidNode, pos: mermaidStart }
    ])
    expect(collectTouchedMermaidBlocks(doc, interiorPoint, interiorPoint + 3)).toEqual([
      { node: mermaidNode, pos: mermaidStart }
    ])

    // Full span matches both complete and touched Mermaid blocks without duplicates.
    expect(collectCompleteMermaidBlocks(doc, mermaidStart, mermaidEnd)).toEqual([
      { node: mermaidNode, pos: mermaidStart }
    ])
    expect(collectTouchedMermaidBlocks(doc, mermaidStart, mermaidEnd)).toEqual([
      { node: mermaidNode, pos: mermaidStart }
    ])
  })

  test('normalizeLegacyMediaJson returns exact input reference on modern docs and rewrites legacy PascalCase media', () => {
    const modernDoc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] },
        { type: 'image', attrs: { src: 'https://cdn.test/a.png' } }
      ]
    }
    expect(hasLegacyMediaNodes(modernDoc)).toBe(false)
    expect(normalizeLegacyMediaJson(modernDoc)).toBe(modernDoc)
    expect(normalizeLegacyMediaJson(modernDoc, schema.nodes)).toBe(modernDoc)

    const legacyDoc = {
      type: 'doc',
      content: [
        { type: 'Image', attrs: { src: 'https://cdn.test/old.png' } },
        { type: 'Twitter', attrs: { src: 'https://x.com/u/status/1' } }
      ]
    }
    expect(hasLegacyMediaNodes(legacyDoc)).toBe(true)

    const normalizedAll = normalizeLegacyMediaJson(legacyDoc)
    expect(normalizedAll).not.toBe(legacyDoc)
    expect(normalizedAll.content.map((n) => n.type)).toEqual(['image', 'x'])
    expect(hasLegacyMediaNodes(normalizedAll)).toBe(false)

    // With `knownNodeNames` (`schema.nodes` knows `image`, not `x`), only `Image` is rewritten.
    const normalizedSchema = normalizeLegacyMediaJson(legacyDoc, schema.nodes)
    expect(normalizedSchema.content.map((n) => n.type)).toEqual(['image', 'Twitter'])

    const pmDoc = schema.nodeFromJSON({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hi' }] }]
    })
    expect(isPMNode(pmDoc)).toBe(true)
    expect(isPMNode(modernDoc)).toBe(false)
    expect(isPMNode(null)).toBe(false)
  })

  test('isMediaLayoutOnlyChange checks canonical layout attrs, ignores identical/volatile-only diffs, and excludes horizontalRule', () => {
    const base = schema.nodes.image.create({
      src: 'https://cdn.test/a.png',
      width: 300,
      align: 'left',
      keyId: 'k1',
      meta: { a: 1, b: 2 }
    })
    const resized = schema.nodes.image.create({
      src: 'https://cdn.test/a.png',
      width: 640,
      align: 'center',
      keyId: 'k2',
      meta: { b: 2, a: 1 }
    })
    const identical = schema.nodes.image.create({
      src: 'https://cdn.test/a.png',
      width: 300,
      align: 'left',
      keyId: 'k9',
      meta: { b: 2, a: 1 }
    })
    const captionChanged = schema.nodes.image.create({
      src: 'https://cdn.test/a.png',
      width: 640,
      caption: 'Updated'
    })
    const hrA = schema.nodes.horizontalRule.create()
    const hrB = schema.nodes.horizontalRule.create()

    expect(isMediaLayoutOnlyChange(base, resized)).toBe(true)
    expect(isMediaLayoutOnlyChange(base, identical)).toBe(false)
    expect(isMediaLayoutOnlyChange(base, captionChanged)).toBe(false)
    expect(isMediaLayoutOnlyChange(hrA, hrB)).toBe(false)

    expect(readMediaSource({ src: '', url: 'https://cdn.test/video.mp4' })).toBe(
      'https://cdn.test/video.mp4'
    )
    expect(readMediaSource({ src: '   ', href: 'https://cdn.test/doc.pdf' })).toBe(
      'https://cdn.test/doc.pdf'
    )
  })
})
