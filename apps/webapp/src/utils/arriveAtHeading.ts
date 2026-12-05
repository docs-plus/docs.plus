import {
  foldedSectionsAt,
  type HeadingFoldMeta,
  headingFoldPluginKey
} from '@components/TipTap/extensions/heading-fold'
import { outlineOf } from '@components/toc/utils/outline'
import { useStore } from '@stores'

import { scrollToHeading } from './scrollToHeading'

/**
 * Session-only unfold of every folded ancestor hiding `headingId` (never mutates saved folds).
 * Shared by in-document heading links and Full Chat channel jumps (unread shortcut, CommandJump,
 * notifications, bookmarks, deep links). Returns `true` when at least one ancestor was revealed.
 */
export function revealHeadingAncestors(headingId: string): boolean {
  const editor = useStore.getState().settings.editor.instance
  if (!editor || editor.isDestroyed || !headingId) return false

  const { doc } = editor.state
  // `toc-id` is on links and tables too; the outline holds top-level headings only.
  const headingPos = outlineOf(doc).find((n) => n.id === headingId)?.pos
  if (headingPos === undefined) return false

  const foldedIds = headingFoldPluginKey.getState(editor.state)?.foldedIds
  const hiding = foldedIds ? foldedSectionsAt(doc, headingPos, foldedIds) : []
  if (hiding.length === 0) return false

  const ids = new Set(hiding.map((section) => section.id))
  const { tr } = editor.state
  editor.view.dispatch(
    tr.setMeta(headingFoldPluginKey, { type: 'reveal', ids } satisfies HeadingFoldMeta)
  )
  return true
}

/**
 * Session-only unfold of `headingId` itself plus every folded ancestor hiding it
 * (never mutates saved folds). Used when landing inside a section's body
 * (comment anchors, Copy-to-doc "View in doc").
 */
export function revealHeadingSection(headingId: string): boolean {
  const editor = useStore.getState().settings.editor.instance
  if (!editor || editor.isDestroyed || !headingId) return false

  const { doc } = editor.state
  const headingPos = outlineOf(doc).find((n) => n.id === headingId)?.pos
  if (headingPos === undefined) return false

  const foldedIds = headingFoldPluginKey.getState(editor.state)?.foldedIds
  if (!foldedIds || foldedIds.size === 0) return false

  const ids = new Set(foldedSectionsAt(doc, headingPos, foldedIds).map((section) => section.id))
  if (foldedIds.has(headingId)) ids.add(headingId)
  if (ids.size === 0) return false

  const { tr } = editor.state
  editor.view.dispatch(
    tr.setMeta(headingFoldPluginKey, { type: 'reveal', ids } satisfies HeadingFoldMeta)
  )
  return true
}

/**
 * A heading link lands here, from a click or a cold `?id=`. It opens only the folds that
 * hide the heading, for this session, then scrolls the heading to the top of the pad.
 */
export function arriveAtHeading(headingId: string, options?: { unfoldSelf?: boolean }): void {
  const editor = useStore.getState().settings.editor.instance
  if (!editor || editor.isDestroyed) return

  if (options?.unfoldSelf) revealHeadingSection(headingId)
  else revealHeadingAncestors(headingId)
  scrollToHeading(headingId, { block: 'start' })
}
