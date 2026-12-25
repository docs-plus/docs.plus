/**
 * Pure, zero-dependency scope prefix parsing, multi-field ranked search adapter, and
 * session-recent memory for Command Jump (`Mod+Shift+K` / context-smart `Mod+K`).
 */

import {
  type FuzzySearchField,
  type MatchRange,
  type RankedFuzzyItem,
  rankFuzzyItems,
  scoreMultiFieldMatch
} from '@utils/fuzzySearch'
import { createSessionRecents } from '@utils/sessionRecents'

import type {
  CommandJumpMatchResult,
  CommandJumpScopePrefix,
  CommandJumpSearchTarget,
  JumpItem,
  ParsedCommandJumpQuery
} from './types'

export type {
  CommandJumpMatchResult,
  CommandJumpScopePrefix,
  CommandJumpSearchTarget,
  MatchRange,
  ParsedCommandJumpQuery
}

const SCOPE_PREFIX_MAP: Record<string, CommandJumpScopePrefix> = {
  '#': 'headings',
  '@': 'channels',
  '>': 'commands',
  '?': 'filter'
}

const recentKeys = createSessionRecents(3)

export const recordCommandJumpRecent = (key: string): void => recentKeys.record(key)
export const getCommandJumpRecents = (): readonly string[] => recentKeys.list()
export const resetCommandJumpRecents = (): void => recentKeys.reset()

export function resolveCommandJumpRecents(
  pool: readonly JumpItem[]
): (JumpItem & { sourceKey: string })[] {
  const recents = recentKeys.list()
  if (recents.length === 0) return []
  const lookup = new Map<string, JumpItem>()
  for (const item of pool) {
    if (!lookup.has(item.key)) lookup.set(item.key, item)
  }
  return recents
    .map((key) => lookup.get(key))
    .filter((item): item is JumpItem => Boolean(item))
    .map((item) => ({ ...item, key: `recent:${item.key}`, sourceKey: item.key }))
}

export function parseCommandJumpQuery(input: string): ParsedCommandJumpQuery {
  const trimmed = input.trim()
  if (trimmed.length === 0) return { scope: 'all', query: '' }
  const scope = SCOPE_PREFIX_MAP[trimmed[0]]
  return scope ? { scope, query: trimmed.slice(1).trim() } : { scope: 'all', query: trimmed }
}

export function targetToFuzzyFields(target: CommandJumpSearchTarget): FuzzySearchField[] {
  const fields: FuzzySearchField[] = [
    { text: target.label, penalty: 0, highlight: true, fuzzy: true }
  ]
  if (target.slug) fields.push({ text: target.slug, penalty: 60, fuzzy: true })
  if (target.keywords) {
    for (const keyword of target.keywords) fields.push({ text: keyword, penalty: 70 })
  }
  if (target.subtitle) fields.push({ text: target.subtitle, penalty: 85 })
  return fields
}

/** Multi-field Command Jump matcher backed by `@utils/fuzzySearch` (unified Q3=A precedence). */
export const scoreCommandJumpMatch = (
  query: string,
  target: CommandJumpSearchTarget
): CommandJumpMatchResult | null => scoreMultiFieldMatch(query, targetToFuzzyFields(target))

export function rankCommandJumpEntries<T>(
  entries: readonly T[],
  query: string,
  getTarget: (entry: T) => CommandJumpSearchTarget,
  toItem: (entry: T, ranges?: readonly MatchRange[]) => JumpItem,
  compare?: (a: RankedFuzzyItem<T>, b: RankedFuzzyItem<T>) => number
): JumpItem[] {
  if (query === '') return entries.map((entry) => toItem(entry))
  return rankFuzzyItems(entries, query, (entry) => targetToFuzzyFields(getTarget(entry)), {
    compare
  }).map(({ item, ranges }) => toItem(item, ranges))
}
