import { outlineOf } from '@components/toc/utils/outline'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'

export type HeadingSectionMatch = {
  pos: number
  level: number
  sectionTo: number
  /** End of direct body blocks under the heading, before any child heading. */
  directContentEnd: number
}

/** Prefer the current chatroom window's heading (Floating cards own theirs) over docked state. */
export function resolveActiveHeadingId(
  ctxHeadingId: string | null | undefined,
  dockedHeadingId: string | null | undefined
): string | undefined {
  return ctxHeadingId || dockedHeadingId || undefined
}

/** Locate a heading in the cached `outlineOf(doc)` walk and return its section bounds. */
export function findHeadingSection(
  doc: ProseMirrorNode,
  headingId: string
): HeadingSectionMatch | null {
  const outline = outlineOf(doc)
  const idx = outline.findIndex((entry) => entry.id === headingId)
  if (idx === -1) return null

  const entry = outline[idx]
  const nextEntry = outline[idx + 1]
  return {
    pos: entry.pos,
    level: entry.level,
    sectionTo: entry.sectionTo,
    directContentEnd: nextEntry && nextEntry.pos < entry.sectionTo ? nextEntry.pos : entry.sectionTo
  }
}
