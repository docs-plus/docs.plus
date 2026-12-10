import type { SectionLookupResult, SectionRanges } from '@components/pages/history/types'
import type { Node as PMNode } from '@tiptap/pm/model'

export type { SectionLookupResult, SectionRanges }

export interface TopLevelHeading {
  index: number
  pos: number
  endPos: number
  level: number
  id: string | null
  text: string
}

const topLevelHeadingsCache = new WeakMap<PMNode, readonly TopLevelHeading[]>()

export function topLevelHeadingsOf(doc: PMNode): readonly TopLevelHeading[] {
  const cached = topLevelHeadingsCache.get(doc)
  if (cached) return cached

  const headings: TopLevelHeading[] = []
  let offset = 0
  for (let i = 0; i < doc.childCount; i += 1) {
    const child = doc.child(i)
    const pos = offset
    const endPos = pos + child.nodeSize
    offset = endPos
    if (child.type.name !== 'heading') continue
    const rawId = child.attrs?.['toc-id']
    headings.push({
      index: i,
      pos,
      endPos,
      level: Number(child.attrs?.level) || 1,
      id: typeof rawId === 'string' && rawId.length > 0 ? rawId : null,
      text: child.textContent.trim() || 'Untitled section'
    })
  }

  topLevelHeadingsCache.set(doc, headings)
  return headings
}

/** Duplicate `toc-id`s return `{ status: 'duplicate' }`, matching server section-print uniqueness rules. */
export function lookupUniqueSectionRanges(doc: PMNode, tocId: string): SectionLookupResult {
  if (!tocId) return { status: 'missing' }

  const headings = topLevelHeadingsOf(doc)
  let matchIdx = -1
  let matchCount = 0

  for (let i = 0; i < headings.length; i += 1) {
    if (headings[i].id === tocId) {
      matchIdx = i
      matchCount += 1
    }
  }

  if (matchCount === 0) return { status: 'missing' }
  if (matchCount > 1) return { status: 'duplicate' }

  const target = headings[matchIdx]
  const nextHeading = headings[matchIdx + 1]
  const flatEnd = nextHeading ? nextHeading.pos : doc.content.size

  let nestedEnd = doc.content.size
  for (let i = matchIdx + 1; i < headings.length; i += 1) {
    if (headings[i].level <= target.level) {
      nestedEnd = headings[i].pos
      break
    }
  }

  return {
    status: 'found',
    ranges: {
      headingPos: target.pos,
      headingEndPos: target.endPos,
      headingLevel: target.level,
      headingText: target.text,
      flat: { from: target.pos, to: flatEnd },
      nested: { from: flatEnd, to: nestedEnd },
      hasSubheadings: nestedEnd > flatEnd
    }
  }
}

export function findUniqueSectionRanges(doc: PMNode, tocId: string): SectionRanges | null {
  const result = lookupUniqueSectionRanges(doc, tocId)
  return result.status === 'found' ? result.ranges : null
}

export function getActiveSectionSpan(
  ranges: SectionRanges,
  includeSubheadings: boolean
): { from: number; to: number } {
  return includeSubheadings ? { from: ranges.flat.from, to: ranges.nested.to } : ranges.flat
}

export function collectDescendantHeadingTocIds(doc: PMNode, ranges: SectionRanges): string[] {
  if (!ranges.hasSubheadings || ranges.nested.to <= ranges.nested.from) return []

  const ids: string[] = []
  const seen = new Set<string>()
  for (const heading of topLevelHeadingsOf(doc)) {
    if (heading.pos >= ranges.nested.to) break
    if (heading.pos >= ranges.nested.from && heading.id && !seen.has(heading.id)) {
      seen.add(heading.id)
      ids.push(heading.id)
    }
  }

  return ids
}
