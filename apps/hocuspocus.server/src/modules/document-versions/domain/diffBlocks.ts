import {
  type BlockKey,
  canonicalHash,
  collectBlockClientIds,
  matchBlocks
} from '@docs.plus/doc-diff'
import { TiptapTransformer } from '@hocuspocus/transformer'
import type { Node as PMNode } from '@tiptap/pm/model'

import { getMigrationSchema } from '../../../lib/migration-extensions'
import { withYdoc } from '../../../lib/ydoc'
import type { BlockChange, BlockDiff, VersionSnapshot } from '../types'
import { DIFF_PREVIEW_CHARS, MAX_DIFF_CHANGES } from '../types'

/** Positions, not characters: a block boundary costs two positions per
 *  newline. The doubled window always covers the preview and never
 *  materialises a whole task list as a string. */
const preview = (node: PMNode): string =>
  node
    .textBetween(0, Math.min(node.content.size, DIFF_PREVIEW_CHARS * 2 + 1), '\n')
    .slice(0, DIFF_PREVIEW_CHARS)

interface DecodedSide {
  doc: PMNode
  keys: BlockKey[]
  /** Doc-relative start position of each top-level child. */
  starts: number[]
  blockClientIds: number[][] | null
}

/**
 * Decodes one snapshot into a ProseMirror doc, canonical block keys, and (for the
 * newer side) Yjs block clientIDs in a single `Y.Doc` pass, destroying `ydoc` in `finally`.
 */
const decodeSide = (snapshot: VersionSnapshot, withAuthors: boolean): DecodedSide =>
  withYdoc(snapshot.data, (ydoc) => {
    const json = TiptapTransformer.fromYdoc(ydoc, 'default') as Record<string, unknown> | null
    if (json == null) throw new Error('TiptapTransformer.fromYdoc returned null')

    const doc = getMigrationSchema().nodeFromJSON(json)
    const keys: BlockKey[] = []
    const starts: number[] = []
    let offset = 0

    doc.forEach((child) => {
      keys.push({
        hash: canonicalHash(child.toJSON()),
        nodeType: child.type.name
      })
      starts.push(offset)
      offset += child.nodeSize
    })

    const blockClientIds = withAuthors ? collectBlockClientIds(ydoc, doc.childCount) : null
    return { doc, keys, starts, blockClientIds }
  })

/**
 * Block-level edit script between two stored snapshots. Pure and synchronous:
 * no database, no editor view, literal bytes in and JSON out. Undecodable bytes
 * fail closed rather than reporting a document that rewrote itself.
 */
export const diffBlocks = (
  before: VersionSnapshot | null,
  after: VersionSnapshot
): { ok: true; diff: BlockDiff } | { ok: false; error: unknown } => {
  let afterSide: DecodedSide
  let beforeSide: DecodedSide | null
  try {
    afterSide = decodeSide(after, true)
    beforeSide = before === null ? null : decodeSide(before, false)
  } catch (error) {
    return { ok: false, error }
  }
  const blockClientIds = afterSide.blockClientIds
  const beforeKeys = beforeSide?.keys ?? []
  const { matches, coarse } = matchBlocks(beforeKeys, afterSide.keys)

  const changes: BlockChange[] = []
  let totalChanges = 0

  for (const match of matches) {
    if (match.kind === 'unchanged') continue
    totalChanges += 1
    if (changes.length >= MAX_DIFF_CHANGES) continue

    if (match.kind === 'removed') {
      const node = (beforeSide as DecodedSide).doc.child(match.a)
      changes.push({
        kind: 'removed',
        index: match.a,
        nodeType: node.type.name,
        before: preview(node),
        clientIds: []
      })
      continue
    }

    const node = afterSide.doc.child(match.b)
    const from = afterSide.starts[match.b]
    changes.push({
      kind: match.kind,
      index: match.b,
      nodeType: node.type.name,
      from,
      to: from + node.nodeSize,
      ...(match.kind === 'changed'
        ? { before: preview((beforeSide as DecodedSide).doc.child(match.a)) }
        : {}),
      after: preview(node),
      clientIds: blockClientIds?.[match.b] ?? []
    })
  }

  return {
    ok: true,
    diff: {
      fromVersion: before?.version ?? 0,
      toVersion: after.version,
      blocksBefore: beforeKeys.length,
      blocksAfter: afterSide.keys.length,
      changes,
      totalChanges,
      coarse,
      unattributed: blockClientIds === null
    }
  }
}
