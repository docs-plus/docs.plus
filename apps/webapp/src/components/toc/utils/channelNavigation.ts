import { foldedSectionsAt, headingFoldPluginKey } from '@components/TipTap/extensions/heading-fold'
import type { Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { TocItem } from '@types'
import { resolveHeadingUnreadCount, type UnreadCountSource } from '@utils/unreadDisplay'

import type { NestedTocNode } from './buildNestedToc'
import { outlineOf } from './outline'

/** Flattens all descendant heading ids beneath a TOC item (excludes the item itself). */
export function collectDescendantHeadingIds(nodes: readonly NestedTocNode<TocItem>[]): string[] {
  if (nodes.length === 0) return []
  const ids: string[] = []
  const walk = (list: readonly NestedTocNode<TocItem>[]) => {
    for (const node of list) {
      ids.push(node.item.id)
      if (node.nodes.length > 0) walk(node.nodes)
    }
  }
  walk(nodes)
  return ids
}

/** Ordered list of all document chat channels: Document chat (`workspaceId`) followed by TOC headings. */
export function getOrderedChannelIds(doc: PMNode, workspaceId: string | undefined): string[] {
  const ids: string[] = []
  if (workspaceId) ids.push(workspaceId)
  for (const heading of outlineOf(doc)) {
    if (heading.id && heading.id !== workspaceId) ids.push(heading.id)
  }
  return ids
}

/** Visible channels in TOC order (skips headings hidden inside a currently folded ancestor). */
export function getVisibleChannelIds(editor: Editor, workspaceId: string | undefined): string[] {
  const { doc } = editor.state
  const foldedIds = headingFoldPluginKey.getState(editor.state)?.foldedIds
  const ids: string[] = []
  if (workspaceId) ids.push(workspaceId)

  for (const heading of outlineOf(doc)) {
    if (!heading.id || heading.id === workspaceId) continue
    if (
      foldedIds &&
      foldedIds.size > 0 &&
      foldedSectionsAt(doc, heading.pos, foldedIds).length > 0
    ) {
      continue
    }
    ids.push(heading.id)
  }

  return ids
}

/** Circularly steps through an ordered list of channel ids from `currentId`. */
export function stepChannelId(
  ids: readonly string[],
  currentId: string | undefined,
  direction: 1 | -1
): string | null {
  if (ids.length === 0) return null
  const currentIndex = currentId ? ids.indexOf(currentId) : -1
  if (currentIndex < 0) {
    return direction === 1 ? (ids[0] ?? null) : (ids[ids.length - 1] ?? null)
  }
  const nextIndex = (currentIndex + direction + ids.length) % ids.length
  return ids[nextIndex] ?? null
}

/**
 * Circularly picks the next unread channel in TOC order (preferring a channel other than
 * `currentId`). Returns `null` when no other unread channel exists.
 */
export function findNextUnreadChannelId(
  doc: PMNode,
  workspaceId: string | undefined,
  currentId: string | undefined,
  direction: 1 | -1,
  source: UnreadCountSource
): string | null {
  const ordered = getOrderedChannelIds(doc, workspaceId)
  if (ordered.length === 0) return null

  const startIndex = currentId ? ordered.indexOf(currentId) : -1
  const total = ordered.length

  for (let step = 1; step <= total; step++) {
    const idx =
      startIndex < 0
        ? direction === 1
          ? (step - 1) % total
          : (total - step) % total
        : (startIndex + direction * step + total) % total
    const candidate = ordered[idx]
    if (!candidate || candidate === currentId) continue
    if (resolveHeadingUnreadCount(candidate, source) > 0) return candidate
  }

  return null
}
