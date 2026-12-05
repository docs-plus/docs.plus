/** Pure ProseMirror JSON builders, fail-fast Yjs helpers, and multi-author Y.Doc session. */

import { TiptapTransformer } from '@hocuspocus/transformer'
import * as Y from 'yjs'

import { getMigrationSchema, migrationExtensions } from '../../src/lib/migration-extensions'
import { stripSnapshotMetadataInPlace } from '../../src/lib/snapshotMetadata'
import { toBufferView, withYdoc } from '../../src/lib/ydoc'
import type { TiptapDocJson } from '../../src/modules/document-content/types'
import { CLIENT_IDS } from './constants'
import type { DocumentAuthorKey, PMMark, PMNode, TableCellSpec } from './types'

const MEDIA_LAYOUT_DEFAULTS: {
  readonly margin: string
  readonly clear: string
  readonly float: 'left' | 'right' | null
  readonly display: string
} = {
  margin: 'auto',
  clear: 'none',
  float: null,
  display: 'block'
}

const PLAYABLE_MEDIA_DEFAULTS = {
  ...MEDIA_LAYOUT_DEFAULTS,
  controls: true,
  autoplay: false,
  loop: false,
  muted: false,
  preload: 'metadata',
  justifyContent: 'start'
} as const

export const text = (value: string, marks?: PMMark[]): PMNode => ({
  type: 'text',
  text: value,
  ...(marks && marks.length > 0 ? { marks } : {})
})

export const bold = (value: string): PMNode => text(value, [{ type: 'bold' }])

export const inlineCode = (value: string): PMNode => text(value, [{ type: 'inlineCode' }])

export const hi = (value: string, color: string | null = '#fef08a'): PMNode =>
  text(value, [{ type: 'highlight', attrs: { color } }])

export const linkMark = (href: string, tocId?: string): PMMark => {
  const isExternal =
    /^https?:\/\//i.test(href) && !/^http:\/\/(?:localhost|127\.0\.0\.1)/i.test(href)
  return {
    type: 'hyperlink',
    attrs: {
      href,
      target: isExternal ? '_blank' : null,
      rel: isExternal ? 'noopener noreferrer nofollow' : null,
      class: null,
      title: null,
      image: null,
      ...(tocId ? { 'toc-id': tocId } : {})
    }
  }
}

export const link = (label: string, href: string, tocId?: string, extraMarks?: PMMark[]): PMNode =>
  text(label, [...(extraMarks ?? []), linkMark(href, tocId)])

export const p = (children: string | PMNode[], attrs?: Record<string, unknown>): PMNode => ({
  type: 'paragraph',
  ...(attrs ? { attrs } : {}),
  content: typeof children === 'string' ? [text(children)] : children
})

export const pInline = (...parts: Array<string | PMNode>): PMNode =>
  p(parts.map((part) => (typeof part === 'string' ? text(part) : part)))

export const heading = (level: 1 | 2 | 3 | 4 | 5 | 6, tocId: string, label: string): PMNode => ({
  type: 'heading',
  attrs: { level, 'toc-id': tocId },
  content: [text(label)]
})

export const codeBlock = (language: string, code: string): PMNode => ({
  type: 'codeBlock',
  attrs: { language },
  content: [text(code)]
})

export const scaledHeight = (
  intrinsic: { width: number; height: number },
  targetWidth: number
): number => Math.max(1, Math.round((intrinsic.height / intrinsic.width) * targetWidth))

export const imageParagraph = (opts: {
  keyId: string
  src: string
  alt: string
  caption: string
  width: number
  height: number
  float?: 'left' | 'right' | null
  margin?: string
}): PMNode => ({
  type: 'paragraph',
  content: [
    {
      type: 'image',
      attrs: {
        keyId: opts.keyId,
        src: opts.src,
        alt: opts.alt,
        caption: opts.caption,
        ...MEDIA_LAYOUT_DEFAULTS,
        margin: opts.margin ?? MEDIA_LAYOUT_DEFAULTS.margin,
        float: opts.float ?? MEDIA_LAYOUT_DEFAULTS.float,
        width: opts.width,
        height: opts.height
      }
    }
  ]
})

export const youtubeBlock = (opts: {
  keyId: string
  src: string
  caption: string
  width?: number
  height?: number
}): PMNode => ({
  type: 'youtube',
  attrs: {
    keyId: opts.keyId,
    src: opts.src,
    start: 0,
    caption: opts.caption,
    ...MEDIA_LAYOUT_DEFAULTS,
    width: opts.width ?? 640,
    height: opts.height ?? 360
  }
})

export const videoBlock = (opts: {
  keyId: string
  src: string
  caption: string
  width: number
  height: number
}): PMNode => ({
  type: 'video',
  attrs: {
    keyId: opts.keyId,
    src: opts.src,
    ...PLAYABLE_MEDIA_DEFAULTS,
    poster: null,
    caption: opts.caption,
    width: opts.width,
    height: opts.height
  }
})

export const audioBlock = (opts: { keyId: string; src: string; caption: string }): PMNode => ({
  type: 'audio',
  attrs: {
    keyId: opts.keyId,
    src: opts.src,
    ...PLAYABLE_MEDIA_DEFAULTS,
    caption: opts.caption,
    width: null,
    height: null
  }
})

type ListItemContent = string | PMNode[]

const toListItem = (item: ListItemContent): PMNode => ({
  type: 'listItem',
  content: typeof item === 'string' ? [p(item)] : item
})

export const bulletList = (items: ListItemContent[]): PMNode => ({
  type: 'bulletList',
  content: items.map(toListItem)
})

export const orderedList = (items: ListItemContent[], start = 1): PMNode => ({
  type: 'orderedList',
  attrs: { start },
  content: items.map(toListItem)
})

export const taskList = (items: Array<{ checked: boolean; content: ListItemContent }>): PMNode => ({
  type: 'taskList',
  content: items.map((item) => ({
    type: 'taskItem',
    attrs: { checked: item.checked },
    content: typeof item.content === 'string' ? [p(item.content)] : item.content
  }))
})

export const tableRowSpec = (cells: TableCellSpec[]): PMNode => ({
  type: 'tableRow',
  content: cells.map((cell) => ({
    type: cell.isHeader ? 'tableHeader' : 'tableCell',
    attrs: { colspan: cell.colspan ?? 1, rowspan: cell.rowspan ?? 1, colwidth: null },
    content: [p(cell.content)]
  }))
})

export const cloneBlocksFromPm = (blocks: PMNode[]): Y.XmlElement[] => {
  const scratch = TiptapTransformer.toYdoc(
    { type: 'doc', content: blocks },
    'default',
    migrationExtensions
  )
  try {
    return scratch
      .getXmlFragment('default')
      .toArray()
      .map((child) => {
        const cloned = child.clone()
        if (!(cloned instanceof Y.XmlElement)) {
          throw new Error('Expected cloned ProseMirror block to be Y.XmlElement')
        }
        return cloned
      })
  } finally {
    scratch.destroy()
  }
}

export const findHeadingIndex = (fragment: Y.XmlFragment, tocId: string): number => {
  const items = fragment.toArray()
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    if (
      item instanceof Y.XmlElement &&
      item.nodeName === 'heading' &&
      item.getAttribute('toc-id') === tocId
    ) {
      return i
    }
  }
  throw new Error(`Heading with toc-id="${tocId}" not found in Y.XmlFragment`)
}

export const findNextIndexByNodeName = (
  fragment: Y.XmlFragment,
  startIndex: number,
  nodeName: string
): number => {
  const items = fragment.toArray()
  for (let i = startIndex + 1; i < items.length; i += 1) {
    const item = items[i]
    if (item instanceof Y.XmlElement && item.nodeName === nodeName) return i
  }
  throw new Error(`Node "${nodeName}" not found after index ${startIndex}`)
}

export const findImageParagraphByKeyId = (fragment: Y.XmlFragment, keyId: string): number => {
  const items = fragment.toArray()
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    if (!(item instanceof Y.XmlElement) || item.nodeName !== 'paragraph') continue
    const match = item
      .toArray()
      .some(
        (child) =>
          child instanceof Y.XmlElement &&
          child.nodeName === 'image' &&
          child.getAttribute('keyId') === keyId
      )
    if (match) return i
  }
  throw new Error(`Image paragraph with keyId="${keyId}" not found`)
}

export const findImageInParagraph = (fragment: Y.XmlFragment, keyId: string): Y.XmlElement => {
  const paraIdx = findImageParagraphByKeyId(fragment, keyId)
  const para = fragment.get(paraIdx)
  if (para instanceof Y.XmlElement) {
    for (const child of para.toArray()) {
      if (
        child instanceof Y.XmlElement &&
        child.nodeName === 'image' &&
        child.getAttribute('keyId') === keyId
      ) {
        return child
      }
    }
  }
  throw new Error(`Image node with keyId="${keyId}" not found in paragraph ${paraIdx}`)
}

export const withParagraphText = (
  fragment: Y.XmlFragment,
  tocId: string,
  offset: number,
  fn: (xmlText: Y.XmlText) => void
): void => {
  const idx = findHeadingIndex(fragment, tocId) + offset
  const para = fragment.get(idx)
  if (!(para instanceof Y.XmlElement) || para.nodeName !== 'paragraph' || para.length === 0) {
    throw new Error(`Expected non-empty paragraph at offset ${offset} after "${tocId}"`)
  }
  const xmlText = para.get(0)
  if (!(xmlText instanceof Y.XmlText)) {
    throw new Error(`Expected Y.XmlText child at offset ${offset} after "${tocId}"`)
  }
  fn(xmlText)
}

export const requireSubstringIndex = (
  haystack: string,
  needle: string,
  context: string
): number => {
  const idx = haystack.indexOf(needle)
  if (idx < 0) throw new Error(`Expected substring "${needle}" in ${context}`)
  return idx
}

export const replaceHeadingLabel = (
  fragment: Y.XmlFragment,
  tocId: string,
  nextLabel: string
): void => {
  const idx = findHeadingIndex(fragment, tocId)
  const el = fragment.get(idx)
  if (!(el instanceof Y.XmlElement)) {
    throw new Error(`Expected Y.XmlElement at heading index ${idx}`)
  }
  const firstChild = el.length > 0 ? el.get(0) : null
  if (firstChild instanceof Y.XmlText) {
    firstChild.delete(0, firstChild.length)
    firstChild.insert(0, nextLabel)
    return
  }
  if (el.length > 0) el.delete(0, el.length)
  el.insert(0, [new Y.XmlText(nextLabel)])
}

export const replaceBlock = (fragment: Y.XmlFragment, index: number, blocks: PMNode[]): void => {
  const cloned = cloneBlocksFromPm(blocks)
  fragment.delete(index, 1)
  fragment.insert(index, cloned)
}

export const insertAfterHeading = (
  fragment: Y.XmlFragment,
  tocId: string,
  offsetFromHeading: number,
  blocks: PMNode[]
): void => {
  const idx = findHeadingIndex(fragment, tocId)
  fragment.insert(idx + offsetFromHeading, cloneBlocksFromPm(blocks))
}

export const deleteSectionByHeadingId = (fragment: Y.XmlFragment, tocId: string): void => {
  const start = findHeadingIndex(fragment, tocId)
  const items = fragment.toArray()
  let end = start + 1
  while (end < items.length) {
    const item = items[end]
    if (item instanceof Y.XmlElement && item.nodeName === 'heading') break
    end += 1
  }
  fragment.delete(start, end - start)
}

/** Maintains one persistent Y.Doc per collaborator and broadcasts each edit delta across peers. */
export class MultiAuthorYDocSession {
  private readonly peers: Record<DocumentAuthorKey, Y.Doc>

  constructor() {
    this.peers = {
      reviewer: this.makePeer(CLIENT_IDS.reviewer),
      maya: this.makePeer(CLIENT_IDS.maya),
      devon: this.makePeer(CLIENT_IDS.devon),
      priya: this.makePeer(CLIENT_IDS.priya),
      anonymous: this.makePeer(CLIENT_IDS.anonymous)
    }
  }

  private makePeer(clientId: number): Y.Doc {
    const doc = new Y.Doc()
    doc.clientID = clientId
    return doc
  }

  applyEdit(author: DocumentAuthorKey, mutate: (fragment: Y.XmlFragment) => void): void {
    const actorDoc = this.peers[author]
    const beforeVector = Y.encodeStateVector(actorDoc)
    actorDoc.transact(() => {
      mutate(actorDoc.getXmlFragment('default'))
    })
    const delta = Y.encodeStateAsUpdate(actorDoc, beforeVector)
    for (const peerDoc of Object.values(this.peers)) {
      if (peerDoc === actorDoc) continue
      Y.applyUpdate(peerDoc, delta)
    }
  }

  snapshot(): Uint8Array {
    return Y.encodeStateAsUpdate(this.peers.reviewer)
  }

  assertAllClientsRegistered(): void {
    const allowed = new Set<number>(Object.values(CLIENT_IDS))
    const vector = Y.decodeStateVector(Y.encodeStateVector(this.peers.reviewer))
    for (const clientId of vector.keys()) {
      if (!allowed.has(clientId)) {
        throw new Error(`Unregistered Yjs clientID ${clientId} found in seeded snapshot`)
      }
    }
  }

  destroy(): void {
    for (const peerDoc of Object.values(this.peers)) {
      peerDoc.destroy()
    }
  }
}

/** Strips metadata, validates ProseMirror schema, and decodes JSON inside one Y.Doc lifetime. */
export const stripValidateAndDecode = (
  rawState: Uint8Array,
  label: string
): { bytes: Buffer<ArrayBuffer>; json: TiptapDocJson } =>
  withYdoc(rawState, (ydoc) => {
    stripSnapshotMetadataInPlace(ydoc)
    const bytes = toBufferView(Y.encodeStateAsUpdate(ydoc))
    try {
      const json = TiptapTransformer.fromYdoc(ydoc, 'default') as TiptapDocJson
      getMigrationSchema().nodeFromJSON(json).check()
      return { bytes, json }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      throw new Error(`Schema validation failed for ${label}: ${message}`)
    }
  })

/** Encodes a single-author ProseMirror block list into a Yjs update buffer. */
export const encodeSingleAuthorDoc = (clientId: number, blocks: PMNode[]): Uint8Array => {
  const ydoc = new Y.Doc()
  ydoc.clientID = clientId
  try {
    const cloned = cloneBlocksFromPm(blocks)
    ydoc.transact(() => ydoc.getXmlFragment('default').insert(0, cloned))
    return Y.encodeStateAsUpdate(ydoc)
  } finally {
    ydoc.destroy()
  }
}
