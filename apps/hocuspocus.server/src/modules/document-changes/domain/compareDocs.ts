import { canonicalSection } from '@docs.plus/doc-diff'

import {
  hasLegacyMediaNodes,
  isOldSchema,
  type PMNode as LegacyPMNode,
  renameMediaNodes,
  transformNestedToFlat
} from '../../../lib/schema-migration'
import type { TiptapDocJson } from '../../document-content/types'
import type { Section, SectionChange, SectionChangeCounts } from '../types'
import { diffSections } from './diffSections'
import { movedTocIds, pairSections } from './pairSections'
import { segmentSections } from './segmentSections'

/** Normalizes pre-flat or pre-HyperMultimedia-2.0 snapshots without allocating on modern docs. */
const normalizeStoredDoc = (raw: TiptapDocJson): TiptapDocJson => {
  let doc = raw as unknown as LegacyPMNode
  if (isOldSchema(doc)) doc = transformNestedToFlat(doc)
  if (hasLegacyMediaNodes(doc)) doc = renameMediaNodes(doc)
  return doc as unknown as TiptapDocJson
}

/** A factory, so no caller can mutate a shared zero. */
export const noSectionChanges = (): SectionChangeCounts => ({
  sectionsAdded: 0,
  sectionsRemoved: 0,
  sectionsModified: 0,
  sectionsMoved: 0,
  wordsAdded: 0,
  wordsRemoved: 0
})

/**
 * Segment, pair, diff and tally two decoded docs. The change digest and the Version card
 * both call it, so their counts cannot drift. Decode and the byte-equal shortcut stay with
 * each caller: each has its own error policy, and the Version card decodes the head first.
 */
export const compareDocs = (
  baseline: TiptapDocJson | null,
  head: TiptapDocJson,
  onSectionError: (error: unknown, tocId: string | null) => void
): { sections: SectionChange[]; counts: SectionChangeCounts } => {
  const canonicalCache = new WeakMap<Section, string>()
  const getCanonical = (section: Section): string => {
    let cached = canonicalCache.get(section)
    if (cached === undefined) {
      cached = canonicalSection(section)
      canonicalCache.set(section, cached)
    }
    return cached
  }

  const baselineSections: Section[] = baseline ? segmentSections(normalizeStoredDoc(baseline)) : []
  const pairs = pairSections(
    baselineSections,
    segmentSections(normalizeStoredDoc(head)),
    getCanonical
  )
  const sections = diffSections(
    pairs,
    onSectionError,
    movedTocIds(baselineSections, pairs, getCanonical),
    getCanonical
  )
  const counts = noSectionChanges()
  for (const section of sections) {
    if (section.status === 'added') counts.sectionsAdded += 1
    else if (section.status === 'removed') counts.sectionsRemoved += 1
    else if (section.status === 'modified') counts.sectionsModified += 1
    else if (section.status === 'moved') counts.sectionsMoved += 1
    counts.wordsAdded += section.magnitude?.wordsAdded ?? 0
    counts.wordsRemoved += section.magnitude?.wordsRemoved ?? 0
  }
  return { sections, counts }
}
