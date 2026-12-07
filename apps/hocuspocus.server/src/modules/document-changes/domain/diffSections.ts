import { blockText, canonicalSection, diffDocRanges, sectionNodes } from '@docs.plus/doc-diff'

import { nodesToDiffDoc } from '../../../lib/migration-extensions'
import {
  countWords,
  hasVisibleText,
  normalizeVisibleText,
  sanitizePlainText
} from '../../../lib/sanitizePlainText'
import type {
  QuantifiedSection,
  Section,
  SectionChange,
  SectionPair,
  SectionStatus
} from '../types'
import { EXCERPT_MAX_CHARS, WHOLE_SECTION_RUN_MAX_CHARS } from '../types'
import { capRuns, runsAround } from './buildChangeRuns'
import { classifyChanges } from './classifyChanges'
import { extractDisplayAndCountText } from './extractReadableText'

const NOTHING: QuantifiedSection = { magnitude: null, excerpt: '', removedExcerpt: '', runs: [] }

/** Synthetic label for pre-heading Preamble content (`level === 0`). */
export const PREAMBLE_SECTION_LABEL = 'Introduction'

/** A whole section arrived or went, so every word counts and no diff is needed. */
const wholeSection = (section: Section, status: 'added' | 'removed'): QuantifiedSection => {
  const nodes = sectionNodes(section)
  const headingWords = section.heading ? countWords(section.headingText) : 0
  let display = ''
  let countText = ''
  if (section.nodes.length > 0) {
    try {
      const body = nodesToDiffDoc(section.nodes)
      ;({ display, countText } = extractDisplayAndCountText(body, 0, body.content.size))
    } catch {
      display = blockText(section.nodes, ' ')
      countText = display
    }
  }
  const words = headingWords + countWords(countText)
  return {
    magnitude:
      status === 'added'
        ? { wordsAdded: words, wordsRemoved: 0, blocksBefore: 0, blocksAfter: nodes.length }
        : { wordsAdded: 0, wordsRemoved: words, blocksBefore: nodes.length, blocksAfter: 0 },
    excerpt: status === 'added' ? display : '',
    removedExcerpt: status === 'removed' ? display : '',
    runs: capRuns([{ kind: status, text: display.trim() }], WHOLE_SECTION_RUN_MAX_CHARS)
  }
}

/**
 * Word and block deltas for a section already called modified.
 * Heading text is diffed apart from body `section.nodes` so heading renames do
 * not duplicate into body `runs`. Uses `@docs.plus/doc-diff`'s block-sharded
 * `diffDocRanges` with its built-in token encoder so fast block fingerprints run;
 * formatting-only mark/attr edits stay `status: 'modified'` with `magnitude: null`,
 * while media, embed, diagram, divider, checklist, and custom extension edits
 * always surface readable runs.
 */
const quantify = (baseline: Section, head: Section): QuantifiedSection => {
  let wordsAdded = 0
  let wordsRemoved = 0
  let hasVisibleChange = false

  const headingSyntheticLabels: string[] = []
  if (baseline.heading !== null || head.heading !== null) {
    const headingDocA = nodesToDiffDoc(baseline.heading ? [baseline.heading] : [])
    const headingDocB = nodesToDiffDoc(head.heading ? [head.heading] : [])
    const headingDiff = diffDocRanges(headingDocA, headingDocB)
    for (const entry of classifyChanges(headingDocA, headingDocB, headingDiff.changes)) {
      hasVisibleChange = true
      if (entry.kind === 'synthetic') {
        if (!headingSyntheticLabels.includes(entry.label)) {
          headingSyntheticLabels.push(entry.label)
        }
      } else {
        wordsAdded += countWords(entry.addedCountText)
        wordsRemoved += countWords(entry.removedCountText)
      }
    }
  }

  const bodyDocA = nodesToDiffDoc(baseline.nodes)
  const bodyDocB = nodesToDiffDoc(head.nodes)
  const bodyDiff = diffDocRanges(bodyDocA, bodyDocB)
  const bodyClassified = classifyChanges(bodyDocA, bodyDocB, bodyDiff.changes)

  let widest = ''
  let widestRemoved = ''

  for (const entry of bodyClassified) {
    hasVisibleChange = true
    if (entry.kind === 'synthetic') {
      if (entry.label.length > widest.length) widest = entry.label
    } else {
      wordsAdded += countWords(entry.addedCountText)
      wordsRemoved += countWords(entry.removedCountText)
      if (entry.addedDisplay.length > widest.length) widest = entry.addedDisplay
      if (entry.removedDisplay.length > widestRemoved.length) widestRemoved = entry.removedDisplay
    }
  }

  if (!hasVisibleChange) return NOTHING

  const runs =
    bodyClassified.length > 0
      ? runsAround(bodyDocB, bodyClassified)
      : headingSyntheticLabels.length > 0
        ? capRuns([{ kind: 'added', text: headingSyntheticLabels.join(', ') }])
        : []

  if (!widest && headingSyntheticLabels.length > 0) {
    widest = headingSyntheticLabels.join(', ')
  }

  return {
    magnitude: {
      wordsAdded,
      wordsRemoved,
      blocksBefore: (baseline.heading ? 1 : 0) + bodyDocA.childCount,
      blocksAfter: (head.heading ? 1 : 0) + bodyDocB.childCount
    },
    excerpt: widest,
    removedExcerpt: widestRemoved,
    runs
  }
}

/**
 * Status and magnitude per pair, in the order pairing produced. `onError` sees a
 * quantifier that threw, which reads the same as an unquantifiable edit in the
 * response and must not be confused with one in the logs. It carries the section
 * id, not its text, so the log never holds document content.
 */
export const diffSections = (
  pairs: SectionPair[],
  onError?: (error: unknown, tocId: string | null) => void,
  moved: ReadonlySet<string> = new Set(),
  getCanonical: (section: Section) => string = canonicalSection
): SectionChange[] =>
  pairs.map((pair) => {
    // Branch on the pair, never on a status computed elsewhere: the narrowing is
    // what lets both sides be read without a cast. Classification cannot throw,
    // so only the measurement sits inside the guard.
    const section = pair.head ?? pair.baseline
    const status: SectionStatus =
      pair.baseline === null
        ? 'added'
        : pair.head === null
          ? 'removed'
          : getCanonical(pair.baseline) === getCanonical(pair.head)
            ? pair.baseline.tocId !== null && moved.has(pair.baseline.tocId)
              ? 'moved'
              : 'unchanged'
            : 'modified'

    let quantified = NOTHING
    try {
      if (pair.baseline === null) quantified = wholeSection(pair.head, 'added')
      else if (pair.head === null) quantified = wholeSection(pair.baseline, 'removed')
      else if (status === 'modified') quantified = quantify(pair.baseline, pair.head)
    } catch (error) {
      onError?.(error, section.tocId)
    }

    // A passage with no green or red word is grey text only, so the runs and
    // both excerpts go together.
    const shown = quantified.runs.some(
      (run) => (run.kind === 'added' || run.kind === 'removed') && hasVisibleText(run.text)
    )
    const runs = shown ? quantified.runs : []
    const visible = (value: string): string => {
      const clean = sanitizePlainText(value, EXCERPT_MAX_CHARS)
      return shown && hasVisibleText(clean) ? clean : ''
    }
    const excerpt = visible(quantified.excerpt)
    const removedExcerpt = visible(quantified.removedExcerpt)
    // The level is part of the canonical form, so a level change is always modified.
    const previousLevel =
      pair.baseline !== null && pair.head !== null && pair.baseline.level !== pair.head.level
        ? pair.baseline.level
        : null
    const previousText =
      pair.baseline !== null &&
      pair.head !== null &&
      pair.baseline.level > 0 &&
      pair.head.level > 0 &&
      hasVisibleText(pair.baseline.headingText) &&
      normalizeVisibleText(pair.baseline.headingText) !==
        normalizeVisibleText(pair.head.headingText)
        ? pair.baseline.headingText
        : null
    const text =
      section.level === 0 && section.headingText.length === 0
        ? PREAMBLE_SECTION_LABEL
        : section.headingText
    return {
      tocId: section.tocId,
      text,
      level: section.level,
      status,
      magnitude: quantified.magnitude,
      ...(previousLevel !== null ? { previousLevel } : {}),
      ...(previousText !== null ? { previousText } : {}),
      ...(excerpt.length > 0 ? { excerpt } : {}),
      ...(removedExcerpt.length > 0 ? { removedExcerpt } : {}),
      ...(runs.length > 0 ? { runs } : {})
    }
  })
