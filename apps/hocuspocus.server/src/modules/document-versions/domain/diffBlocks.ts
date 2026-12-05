import { collectBlockClientIds, matchDocBlocks } from '@docs.plus/doc-diff'
import { TiptapTransformer } from '@hocuspocus/transformer'
import type { Node as PMNode } from '@tiptap/pm/model'

import {
  normalizeStoredDoc,
  parseDiffDoc,
  resolveDiffNodeType
} from '../../../lib/migration-extensions'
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
  blockClientIds: number[][] | null
}

/**
 * Decodes one snapshot into a tolerant ProseMirror diff doc and (for the newer side)
 * Yjs block clientIDs, destroying `ydoc` immediately after `fromYdoc` + `collectBlockClientIds`
 * so the 23x Y.Doc heap and ProseMirror node tree never overlap.
 */
const decodeSide = (snapshot: VersionSnapshot, withAuthors: boolean): DecodedSide => {
  const { json, rawClientIds } = withYdoc(snapshot.data, (ydoc) => {
    const raw = TiptapTransformer.fromYdoc(ydoc, 'default') as Record<string, unknown> | null
    if (raw == null) throw new Error('TiptapTransformer.fromYdoc returned null')

    const rawCount = Array.isArray(raw.content) ? raw.content.length : 0
    const clientIds = withAuthors ? collectBlockClientIds(ydoc, rawCount) : null
    return { json: raw, rawClientIds: clientIds }
  })

  const doc = parseDiffDoc(normalizeStoredDoc(json))
  // Legacy nested-to-flat flattening (or dropped malformed blocks) changes top-level
  // block count; yield unattributed rather than mis-attributing blocks.
  const blockClientIds =
    rawClientIds !== null && rawClientIds.length === doc.childCount ? rawClientIds : null
  return { doc, blockClientIds }
}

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
  const { matches, startsB, blocksBefore, blocksAfter, coarse } = matchDocBlocks(
    beforeSide?.doc ?? null,
    afterSide.doc
  )

  const changes: BlockChange[] = []
  let totalChanges = 0

  for (const match of matches) {
    if (match.kind === 'unchanged') continue
    totalChanges += 1
    if (changes.length >= MAX_DIFF_CHANGES) continue

    if (match.kind === 'removed') {
      if (!beforeSide) continue
      const node = beforeSide.doc.child(match.a)
      changes.push({
        kind: 'removed',
        index: match.a,
        nodeType: resolveDiffNodeType(node),
        before: preview(node),
        clientIds: []
      })
      continue
    }

    const node = afterSide.doc.child(match.b)
    const from = startsB[match.b]
    changes.push({
      kind: match.kind,
      index: match.b,
      nodeType: resolveDiffNodeType(node),
      from,
      to: from + node.nodeSize,
      ...(match.kind === 'changed' && beforeSide
        ? { before: preview(beforeSide.doc.child(match.a)) }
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
      blocksBefore,
      blocksAfter,
      changes,
      totalChanges,
      coarse,
      unattributed: blockClientIds === null
    }
  }
}
