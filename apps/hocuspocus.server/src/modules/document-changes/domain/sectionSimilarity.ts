import {
  blockText,
  canonicalHash,
  LEGACY_MEDIA_NODE_RENAMES,
  NON_TEXT_NODE_LABELS,
  readMediaSource
} from '@docs.plus/doc-diff'

import { isRecord } from '../../../lib/isRecord'
import type { Section, SectionBodyMetrics, WordBag } from '../types'

const MEDIA_BLOCK_WEIGHT = 40

/** Ancestor heading text paths for every section (used to disambiguate duplicate titles). */
export const computeParentPaths = (sections: readonly Section[]): string[] => {
  const paths: string[] = new Array(sections.length)
  const stack: Array<{ level: number; text: string }> = []
  for (let i = 0; i < sections.length; i += 1) {
    const section = sections[i]
    if (section.level === 0) {
      paths[i] = ''
      continue
    }
    while (stack.length > 0 && stack[stack.length - 1].level >= section.level) stack.pop()
    paths[i] = JSON.stringify(stack.map((item) => item.text))
    stack.push({ level: section.level, text: section.headingText })
  }
  return paths
}

const hasTrackedMediaWithSource = (root: Record<string, unknown>): boolean => {
  const stack: unknown[] = [root]
  while (stack.length > 0) {
    const node = stack.pop()
    if (!isRecord(node)) continue
    const rawType = typeof node.type === 'string' ? node.type : ''
    const canonical = LEGACY_MEDIA_NODE_RENAMES[rawType] ?? rawType
    if (canonical !== 'horizontalRule' && Object.hasOwn(NON_TEXT_NODE_LABELS, canonical)) {
      const attrs = isRecord(node.attrs) ? node.attrs : null
      if (readMediaSource(attrs).length > 0) return true
    }
    const children = node.content
    if (Array.isArray(children)) {
      for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i])
    }
  }
  return false
}

const blockWeight = (node: Record<string, unknown>): number => {
  if (node.type === 'horizontalRule') return 0
  const visible = blockText([node], ' ').replace(/\s+/g, ' ').trim()
  if (visible.length > 0) return visible.length
  return hasTrackedMediaWithSource(node) ? MEDIA_BLOCK_WEIGHT : 0
}

/** Builds weighted canonical block frequencies for one section body. */
export const buildBodyMetrics = (section: Section): SectionBodyMetrics => {
  const counts = new Map<string, { count: number; weight: number }>()
  let totalChars = 0

  for (const node of section.nodes) {
    const weight = blockWeight(node)
    if (weight <= 0) continue
    const hash = canonicalHash(node)
    totalChars += weight
    const prev = counts.get(hash)
    if (prev) prev.count += 1
    else counts.set(hash, { count: 1, weight })
  }

  return { totalChars, counts }
}

export const blockCharDice = (a: SectionBodyMetrics, b: SectionBodyMetrics): number => {
  if (a.totalChars === 0 || b.totalChars === 0) return 0
  const [smaller, larger] =
    a.counts.size <= b.counts.size ? [a.counts, b.counts] : [b.counts, a.counts]
  let shared = 0
  for (const [hash, entryA] of smaller) {
    const entryB = larger.get(hash)
    if (!entryB) continue
    shared += Math.min(entryA.count, entryB.count) * entryA.weight
  }
  return (2 * shared) / (a.totalChars + b.totalChars)
}

export const tokenizeWords = (section: Section): WordBag => {
  const tokens = blockText(section.nodes, ' ').toLowerCase().match(/\S+/g) ?? []
  const counts = new Map<string, number>()
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1)
  return { counts, total: tokens.length }
}

export const wordMultisetDice = (a: WordBag, b: WordBag): number => {
  if (a.total === 0 || b.total === 0) return 0
  const [smaller, larger] =
    a.counts.size <= b.counts.size ? [a.counts, b.counts] : [b.counts, a.counts]
  let shared = 0
  for (const [word, countA] of smaller) {
    const countB = larger.get(word)
    if (countB) shared += Math.min(countA, countB)
  }
  return (2 * shared) / (a.total + b.total)
}
