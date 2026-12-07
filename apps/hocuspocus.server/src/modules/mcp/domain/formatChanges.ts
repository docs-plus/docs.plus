import { clampChangeWindowStart } from '../../../lib/email/digest'
import { padLink } from '../../../lib/padLink'
import type { ProfileLite } from '../../../lib/profiles'
import { sanitizePlainText } from '../../../lib/sanitizePlainText'
import type { SectionNode } from '../../document-changes/types'
import {
  type FormatChangesInput,
  MAX_CHANGE_SECTIONS,
  MAX_READ_CHARS,
  type ProjectedChangedSection,
  type ResolveChangesSinceInput,
  type ResolvedChangesSince
} from '../types'
import { capLines } from './capLines'
import { replaceLineBreaks } from './replaceLineBreaks'

const MAX_DISPLAY_NAME_CHARS = 80
const MAX_CONTRIBUTOR_NAMES = 20

/**
 * Resolves and clamps the `get_changes` window start using the digest's own
 * `clampChangeWindowStart` rule. `fromLastLeft` is true only when Last left was
 * used and the clamp did not move it.
 */
export const resolveChangesSince = (input: ResolveChangesSinceInput): ResolvedChangesSince => {
  if (input.explicitSince !== undefined) {
    const since = clampChangeWindowStart(
      new Date(input.explicitSince),
      input.now,
      input.retentionDays
    )
    return { ok: true, since, fromLastLeft: false }
  }
  if (!input.lastLeft) return { ok: false, reason: 'missing-last-left' }
  const since = clampChangeWindowStart(input.lastLeft, input.now, input.retentionDays)
  return { ok: true, since, fromLastLeft: since.getTime() === input.lastLeft.getTime() }
}

/**
 * Flattens changed sections in document order and caps output at 50 entries.
 * Removed sections and Preamble lack a live heading, so both link to the document URL.
 */
export const projectChangedSections = (
  tree: readonly SectionNode[],
  { slug, appUrl }: { slug: string; appUrl: string }
): { sections: ProjectedChangedSection[]; total: number } => {
  const docUrl = padLink(slug, { kind: 'document' }, appUrl)
  const sections: ProjectedChangedSection[] = []
  let total = 0

  const walk = (nodes: readonly SectionNode[]): void => {
    for (const node of nodes) {
      const heading = replaceLineBreaks(node.text, ' ').trim()
      if (node.status !== 'unchanged' && heading.length > 0) {
        total += 1
        if (sections.length < MAX_CHANGE_SECTIONS) {
          const isRemoved = node.status === 'removed'
          const sectionId = !isRemoved && node.tocId ? node.tocId : null
          const url = sectionId
            ? padLink(slug, { kind: 'heading', headingId: sectionId }, appUrl)
            : docUrl
          const excerpt =
            !isRemoved && node.excerpt ? replaceLineBreaks(node.excerpt, ' ').trim() : undefined
          const removedExcerpt = node.removedExcerpt
            ? replaceLineBreaks(node.removedExcerpt, ' ').trim()
            : undefined
          sections.push({
            status: node.status,
            heading,
            sectionId,
            url,
            wordsAdded: node.magnitude ? node.magnitude.wordsAdded : null,
            wordsRemoved: node.magnitude ? node.magnitude.wordsRemoved : null,
            ...(node.previousLevel !== undefined ? { previousLevel: node.previousLevel } : {}),
            ...(excerpt ? { excerpt } : {}),
            ...(removedExcerpt ? { removedExcerpt } : {})
          })
        }
      }
      if (node.children.length > 0) walk(node.children)
    }
  }

  walk(tree)
  return { sections, total }
}

/**
 * Lists up to 20 editors once by `display_name` only. The caller shows as "you";
 * unnamed or extra editors fold into "and N other(s)".
 */
export const formatContributorsLine = (
  contributors: readonly ProfileLite[],
  callerSub: string
): string | null => {
  if (contributors.length === 0) return null
  const seen = new Set<string>()
  const names: string[] = []
  let othersCount = 0

  for (const person of contributors) {
    if (seen.has(person.id)) continue
    seen.add(person.id)
    if (names.length >= MAX_CONTRIBUTOR_NAMES) {
      othersCount += 1
      continue
    }
    if (person.id === callerSub) {
      names.push('you')
      continue
    }
    const clean = person.display_name
      ? sanitizePlainText(person.display_name, MAX_DISPLAY_NAME_CHARS)
      : ''
    if (clean) names.push(clean)
    else othersCount += 1
  }

  if (names.length === 0 && othersCount === 0) return null
  const others = othersCount === 1 ? '1 other' : `${othersCount} others`
  if (names.length === 0) return `People who edited in this window: ${others}.`
  if (othersCount === 0) return `People who edited in this window: ${names.join(', ')}.`
  return `People who edited in this window: ${names.join(', ')} and ${others}.`
}

const renderSectionLine = (section: ProjectedChangedSection): string => {
  const statusTag =
    section.previousLevel !== undefined
      ? `${section.status}, was level ${section.previousLevel}`
      : section.status
  const meta: string[] = []
  if (section.wordsAdded !== null && section.wordsRemoved !== null) {
    meta.push(`+${section.wordsAdded} / -${section.wordsRemoved} words`)
  }
  if (section.sectionId) meta.push(`section_id: ${section.sectionId}`)
  meta.push(`url: ${section.url}`)

  let snippet = ''
  if (section.status === 'removed' && section.removedExcerpt) {
    snippet = ` — removed: "${section.removedExcerpt}"`
  } else if (section.excerpt) {
    snippet = ` — "${section.excerpt}"`
  } else if (section.removedExcerpt) {
    snippet = ` — removed: "${section.removedExcerpt}"`
  }

  return `- [${statusTag}] ${section.heading} (${meta.join(', ')})${snippet}`
}

/**
 * Renders text-only `get_changes` output (no `structuredContent`, zero `documentId`).
 * All headings, excerpts, and contributor display names sit inside `frameDocumentText`;
 * window metadata, cap notes, and guidance sit outside it.
 */
export const formatChanges = ({
  slug,
  owned,
  appUrl,
  since,
  fromLastLeft,
  result,
  callerSub,
  frameDocumentText,
  maxChars = MAX_READ_CHARS
}: FormatChangesInput): string => {
  const docUrl = padLink(slug, { kind: 'document' }, appUrl)
  const headerLines = [
    `since: ${since.toISOString()}`,
    `from_last_left: ${fromLastLeft}`,
    `url: ${docUrl}`
  ]

  if (!result.head) {
    return `${headerLines.join('\n')}\n\nNo saved versions exist for this document yet. Call read_document for live text.`
  }

  const tailLine = `Up to the last save at ${result.head.createdAt.toISOString()}. Call read_document for live text.`

  if (!result.changed) {
    return `${headerLines.join('\n')}\n\nNo sections changed in this window. ${tailLine}`
  }

  const { summary } = result
  headerLines.push(
    `summary: ${summary.sectionsAdded} added, ${summary.sectionsRemoved} removed, ${summary.sectionsModified} modified, ${summary.sectionsMoved} moved; +${summary.wordsAdded} / -${summary.wordsRemoved} words across ${summary.versions} version(s)`
  )

  const projected = projectChangedSections(result.sections ?? [], { slug, appUrl })
  if (projected.total === 0) {
    return `${headerLines.join('\n')}\n\nThis document changed, but no named sections matched. ${tailLine}`
  }

  const contributorsLine = formatContributorsLine(summary.contributors, callerSub)
  const prefix = contributorsLine ? `${contributorsLine}\n\n` : ''
  const sectionBudget = Math.max(0, maxChars - prefix.length)
  const capped = capLines(projected.sections.map(renderSectionLine), sectionBudget)
  const body = `${prefix}${capped.lines.join('\n')}`
  const framed = frameDocumentText(slug, owned, body)

  const omitted = projected.total - capped.kept
  const footerLines: string[] = []
  if (omitted > 0) {
    footerLines.push(
      `[Truncated: showing ${capped.kept} of ${projected.total} changed sections (${omitted} left out). Call read_document with section_id to inspect a section.]`
    )
  } else if (capped.truncated) {
    footerLines.push(
      `[Truncated: showing ${capped.kept} of ${projected.total} changed sections. Call read_document with section_id to inspect a section.]`
    )
  }
  footerLines.push(tailLine)

  return `${headerLines.join('\n')}\n\n${framed}\n\n${footerLines.join('\n')}`
}
