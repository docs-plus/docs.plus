import { type BlockKey, canonicalHash, canonicalSection, matchBlocks } from '@docs.plus/doc-diff'

import type { Section, SectionBodyMetrics, SectionPair, WordBag } from '../types'
import {
  blockCharDice,
  buildBodyMetrics,
  computeParentPaths,
  tokenizeWords,
  wordMultisetDice
} from './sectionSimilarity'

const CROSS_PARENT_BODY_SIM_FLOOR = 0.25
const MAX_WORD_DICE_BUCKET_PAIRS = 256
const MAX_TITLE_BUCKET_PAIRS = 4_096
const MAX_OVERLAP_POOL_SIZE = 500
const BOILERPLATE_SECTION_FREQ = 3
const RENAME_MIN_SHARED_CHARS = 40
const RENAME_MIN_DICE_CHARS = 0.5
const RENAME_ALT_MIN_BLOCKS = 2
const RENAME_ALT_MIN_SHARED_CHARS = 80
const RENAME_ALT_MIN_OVERLAP = 0.6

const pushBucket = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

const countHeadingTitles = (sections: readonly Section[]): Map<string, number> => {
  const counts = new Map<string, number>()
  for (const sec of sections) {
    if (sec.level > 0 && sec.headingText !== '') {
      counts.set(sec.headingText, (counts.get(sec.headingText) ?? 0) + 1)
    }
  }
  return counts
}

/** Legacy positional zip applies only when at least one side has no toc-id. */
const zippable = (before: Section, after: Section): boolean =>
  (before.tocId === null || after.tocId === null) &&
  before.level === after.level &&
  before.level > 0

const sectionKey = (section: Section, getCanonical: (section: Section) => string): BlockKey => ({
  hash: getCanonical(section),
  nodeType: 'section'
})

interface BestOverlap {
  other: number
  diceChars: number
  sharedChars: number
  tied: boolean
}

const recordMutualBest = (
  map: Map<number, BestOverlap>,
  key: number,
  other: number,
  diceChars: number,
  sharedChars: number
): void => {
  const prev = map.get(key)
  if (
    !prev ||
    diceChars > prev.diceChars ||
    (diceChars === prev.diceChars && sharedChars > prev.sharedChars)
  ) {
    map.set(key, { other, diceChars, sharedChars, tied: false })
  } else if (diceChars === prev.diceChars && sharedChars === prev.sharedChars) {
    prev.tied = true
  }
}

/**
 * Ordered pairs in head order, each removed run kept behind the last baseline
 * section that paired. Pairs by Preamble, exact `toc-id`, exact canonical match,
 * re-keyed heading title, and high non-boilerplate body overlap before unstamped zip.
 */
export const pairSections = (
  baseline: Section[],
  head: Section[],
  getCanonical: (section: Section) => string = canonicalSection
): SectionPair[] => {
  const headOf = new Array<number>(baseline.length).fill(-1)
  const baseOf = new Array<number>(head.length).fill(-1)
  let remainingBase = 0
  let remainingHead = 0
  for (const sec of baseline) if (sec.level > 0) remainingBase += 1
  for (const sec of head) if (sec.level > 0) remainingHead += 1

  const pair = (b: number, h: number): void => {
    headOf[b] = h
    baseOf[h] = b
    if (baseline[b].level > 0) remainingBase -= 1
    if (head[h].level > 0) remainingHead -= 1
  }

  // Pass 1: Preamble carries no toc-id and no title, so position is its only identity.
  if (baseline[0]?.level === 0 && head[0]?.level === 0) pair(0, 0)

  // Pass 2: Exact toc-id. First occurrence wins; duplicates fall to later passes.
  const byTocId = new Map<string, number>()
  baseline.forEach((section, index) => {
    if (headOf[index] !== -1 || section.level === 0 || section.tocId === null) return
    if (!byTocId.has(section.tocId)) byTocId.set(section.tocId, index)
  })
  head.forEach((section, index) => {
    if (baseOf[index] !== -1 || section.level === 0 || section.tocId === null) return
    const match = byTocId.get(section.tocId)
    if (match === undefined || headOf[match] !== -1) return
    pair(match, index)
  })

  const collectLeftovers = (): { leftBase: number[]; leftHead: number[] } => {
    const leftBase: number[] = []
    const leftHead: number[] = []
    for (let b = 0; b < baseline.length; b += 1) {
      if (headOf[b] === -1 && baseline[b].level > 0) leftBase.push(b)
    }
    for (let h = 0; h < head.length; h += 1) {
      if (baseOf[h] === -1 && head[h].level > 0) leftHead.push(h)
    }
    return { leftBase, leftHead }
  }

  // Fast exit: when every heading already paired by toc-id, skip Passes 3–6 entirely.
  if (remainingBase > 0 && remainingHead > 0) {
    // Pass 3: Exact canonical-section LCS over leftovers.
    {
      const { leftBase, leftHead } = collectLeftovers()
      const { matches } = matchBlocks(
        leftBase.map((b) => sectionKey(baseline[b], getCanonical)),
        leftHead.map((h) => sectionKey(head[h], getCanonical))
      )
      for (const match of matches) {
        if (match.kind === 'unchanged') pair(leftBase[match.a], leftHead[match.b])
      }
    }

    // Pass 3b: Moved exact canonical leftovers (re-keyed + reordered with zero content edits).
    if (remainingBase > 0 && remainingHead > 0) {
      const { leftBase, leftHead } = collectLeftovers()
      const byHash = new Map<string, number[]>()
      const cursorByHash = new Map<string, number>()
      for (const b of leftBase) {
        const sec = baseline[b]
        if (sec.headingText === '' && sec.nodes.length === 0) continue
        pushBucket(byHash, getCanonical(sec), b)
      }
      for (const h of leftHead) {
        const sec = head[h]
        if (sec.headingText === '' && sec.nodes.length === 0) continue
        const hash = getCanonical(sec)
        const list = byHash.get(hash)
        if (!list) continue
        const idx = cursorByHash.get(hash) ?? 0
        if (idx >= list.length) continue
        cursorByHash.set(hash, idx + 1)
        pair(list[idx], h)
      }
    }

    // Lazy per-section caches shared across Passes 4 and 5.
    const metricsCache = new WeakMap<Section, SectionBodyMetrics>()
    const getMetrics = (section: Section): SectionBodyMetrics => {
      let cached = metricsCache.get(section)
      if (!cached) {
        cached = buildBodyMetrics(section)
        metricsCache.set(section, cached)
      }
      return cached
    }

    const wordsCache = new WeakMap<Section, WordBag>()
    const getWords = (section: Section): WordBag => {
      let cached = wordsCache.get(section)
      if (!cached) {
        cached = tokenizeWords(section)
        wordsCache.set(section, cached)
      }
      return cached
    }

    // Pass 4: Title-match tiers over remaining non-empty heading leftovers.
    if (remainingBase > 0 && remainingHead > 0) {
      const basePaths = computeParentPaths(baseline)
      const headPaths = computeParentPaths(head)
      const fullBaseTitleCount = countHeadingTitles(baseline)
      const fullHeadTitleCount = countHeadingTitles(head)

      const runTitleTier = (
        keyOf: (sec: Section, path: string) => string,
        requireCrossParentGuard: boolean
      ): void => {
        if (remainingBase === 0 || remainingHead === 0) return
        const { leftBase, leftHead } = collectLeftovers()
        const baseBuckets = new Map<string, number[]>()
        for (const b of leftBase) {
          if (baseline[b].headingText === '') continue
          pushBucket(baseBuckets, keyOf(baseline[b], basePaths[b]), b)
        }
        const headBuckets = new Map<string, number[]>()
        for (const h of leftHead) {
          if (head[h].headingText === '') continue
          pushBucket(headBuckets, keyOf(head[h], headPaths[h]), h)
        }

        for (const [key, bList] of baseBuckets) {
          const hList = headBuckets.get(key)
          if (!hList || hList.length === 0) continue

          const pairCount = bList.length * hList.length
          if (pairCount > MAX_TITLE_BUCKET_PAIRS) {
            if (!requireCrossParentGuard) {
              const limit = Math.min(bList.length, hList.length)
              for (let i = 0; i < limit; i += 1) pair(bList[i], hList[i])
            }
            continue
          }

          const allowWords = pairCount <= MAX_WORD_DICE_BUCKET_PAIRS
          const candidates: Array<{ b: number; h: number; blockScore: number; sim: number }> = []

          for (const b of bList) {
            const bSec = baseline[b]
            const bMetrics = getMetrics(bSec)
            for (const h of hList) {
              const hSec = head[h]
              const hMetrics = getMetrics(hSec)
              const blockScore = blockCharDice(bMetrics, hMetrics)
              const sim = allowWords
                ? Math.max(blockScore, wordMultisetDice(getWords(bSec), getWords(hSec)))
                : blockScore

              if (requireCrossParentGuard) {
                const uniqueEmpty =
                  fullBaseTitleCount.get(bSec.headingText) === 1 &&
                  fullHeadTitleCount.get(hSec.headingText) === 1 &&
                  bMetrics.totalChars === 0 &&
                  hMetrics.totalChars === 0
                if (!uniqueEmpty && sim < CROSS_PARENT_BODY_SIM_FLOOR) continue
              }
              candidates.push({ b, h, blockScore, sim })
            }
          }

          // Highest overall similarity first, then exact block overlap, then document order.
          candidates.sort(
            (x, y) => y.sim - x.sim || y.blockScore - x.blockScore || x.b - y.b || x.h - y.h
          )
          for (const c of candidates) {
            if (headOf[c.b] === -1 && baseOf[c.h] === -1) pair(c.b, c.h)
          }
        }
      }

      runTitleTier((sec, path) => JSON.stringify([sec.level, sec.headingText, path]), false)
      runTitleTier((sec, path) => JSON.stringify([sec.headingText, path]), false)
      runTitleTier((sec) => JSON.stringify([sec.level, sec.headingText]), true)
      runTitleTier((sec) => sec.headingText, true)
    }

    // Pass 5: Renamed + re-keyed sections with strong non-boilerplate canonical block overlap.
    if (remainingBase > 0 && remainingHead > 0) {
      const { leftBase, leftHead } = collectLeftovers()
      if (leftBase.length <= MAX_OVERLAP_POOL_SIZE && leftHead.length <= MAX_OVERLAP_POOL_SIZE) {
        const eligibleBase = leftBase.filter(
          (b) => getMetrics(baseline[b]).totalChars >= RENAME_MIN_SHARED_CHARS
        )
        const eligibleHead = leftHead.filter(
          (h) => getMetrics(head[h]).totalChars >= RENAME_MIN_SHARED_CHARS
        )

        if (eligibleBase.length > 0 && eligibleHead.length > 0) {
          // Intersect leftover block hashes first so unrelated add+remove exits with zero full-doc work.
          const headHashSet = new Set<string>()
          for (const h of eligibleHead) {
            for (const hash of getMetrics(head[h]).counts.keys()) headHashSet.add(hash)
          }
          const sharedHashes = new Set<string>()
          for (const b of eligibleBase) {
            for (const hash of getMetrics(baseline[b]).counts.keys()) {
              if (headHashSet.has(hash)) sharedHashes.add(hash)
            }
          }

          if (sharedHashes.size > 0) {
            const boilerplate = new Set<string>()
            const markBoilerplate = (sections: readonly Section[]): void => {
              const freq = new Map<string, number>()
              for (const sec of sections) {
                if (boilerplate.size === sharedHashes.size) break
                const metrics = getMetrics(sec)
                for (const hash of metrics.counts.keys()) {
                  if (!sharedHashes.has(hash) || boilerplate.has(hash)) continue
                  const next = (freq.get(hash) ?? 0) + 1
                  freq.set(hash, next)
                  if (next >= BOILERPLATE_SECTION_FREQ) boilerplate.add(hash)
                }
              }
            }
            markBoilerplate(baseline)
            markBoilerplate(head)

            // Postings list carries count per head section (at most BOILERPLATE_SECTION_FREQ - 1 entries).
            const headByBlock = new Map<string, Array<{ h: number; count: number }>>()
            for (const h of eligibleHead) {
              for (const [hash, entry] of getMetrics(head[h]).counts) {
                if (!sharedHashes.has(hash) || boilerplate.has(hash)) continue
                pushBucket(headByBlock, hash, { h, count: entry.count })
              }
            }

            const bestForBase = new Map<number, BestOverlap>()
            const bestForHead = new Map<number, BestOverlap>()

            for (const b of eligibleBase) {
              const bMetrics = getMetrics(baseline[b])
              const accum = new Map<number, { sharedChars: number; sharedBlocks: number }>()
              for (const [hash, entryB] of bMetrics.counts) {
                const postings = headByBlock.get(hash)
                if (!postings) continue
                for (const { h, count: countH } of postings) {
                  const matched = Math.min(entryB.count, countH)
                  const prev = accum.get(h)
                  if (prev) {
                    prev.sharedBlocks += matched
                    prev.sharedChars += matched * entryB.weight
                  } else {
                    accum.set(h, {
                      sharedBlocks: matched,
                      sharedChars: matched * entryB.weight
                    })
                  }
                }
              }

              for (const [h, { sharedChars, sharedBlocks }] of accum) {
                if (sharedChars < RENAME_MIN_SHARED_CHARS) continue
                const hMetrics = getMetrics(head[h])
                const diceChars = (2 * sharedChars) / (bMetrics.totalChars + hMetrics.totalChars)
                const overlapMin = sharedChars / Math.min(bMetrics.totalChars, hMetrics.totalChars)
                const qualifies =
                  diceChars >= RENAME_MIN_DICE_CHARS ||
                  (sharedBlocks >= RENAME_ALT_MIN_BLOCKS &&
                    sharedChars >= RENAME_ALT_MIN_SHARED_CHARS &&
                    overlapMin >= RENAME_ALT_MIN_OVERLAP)
                if (!qualifies) continue
                recordMutualBest(bestForBase, b, h, diceChars, sharedChars)
                recordMutualBest(bestForHead, h, b, diceChars, sharedChars)
              }
            }

            // Strict unique mutual-best pairs are mathematically disjoint and order-independent.
            for (const [b, bBest] of bestForBase) {
              if (bBest.tied) continue
              const hBest = bestForHead.get(bBest.other)
              if (hBest && !hBest.tied && hBest.other === b) pair(b, bBest.other)
            }
          }
        }
      }
    }

    // Pass 6: Legacy unstamped positional zip over actual post-Pass-5 leftovers.
    if (remainingBase > 0 && remainingHead > 0) {
      const { leftBase, leftHead } = collectLeftovers()
      const { matches } = matchBlocks(
        leftBase.map((b) => sectionKey(baseline[b], getCanonical)),
        leftHead.map((h) => sectionKey(head[h], getCanonical))
      )
      for (const match of matches) {
        if (match.kind !== 'changed') continue
        const b = leftBase[match.a]
        const h = leftHead[match.b]
        if (zippable(baseline[b], head[h])) pair(b, h)
      }
    }
  }

  const removedAfter = new Map<number, number[]>()
  let lastPairedHead = -1
  headOf.forEach((h, b) => {
    if (h !== -1) {
      lastPairedHead = h
      return
    }
    pushBucket(removedAfter, lastPairedHead, b)
  })

  const pairs: SectionPair[] = []
  const emitRemoved = (after: number): void => {
    for (const b of removedAfter.get(after) ?? []) pairs.push({ baseline: baseline[b], head: null })
  }

  emitRemoved(-1)
  head.forEach((section, index) => {
    pairs.push({ baseline: baseOf[index] === -1 ? null : baseline[baseOf[index]], head: section })
    emitRemoved(index)
  })

  return pairs
}

/**
 * Sections that kept their content, but not their place.
 * Tracks unique baseline toc-ids across unchanged pairs, including re-keyed moves.
 */
export function movedTocIds(
  baseline: Section[],
  pairs: SectionPair[],
  getCanonical: (section: Section) => string = canonicalSection
): ReadonlySet<string> {
  const unchanged = pairs.filter(
    (pair): pair is { baseline: Section & { tocId: string }; head: Section } =>
      pair.baseline !== null &&
      pair.head !== null &&
      pair.baseline.tocId !== null &&
      getCanonical(pair.baseline) === getCanonical(pair.head)
  )
  const idCounts = new Map<string, number>()
  for (const pair of unchanged) {
    idCounts.set(pair.baseline.tocId, (idCounts.get(pair.baseline.tocId) ?? 0) + 1)
  }
  const same = unchanged.filter((pair) => idCounts.get(pair.baseline.tocId) === 1)
  const pos = new Map(baseline.map((section, index) => [section, index]))
  const beforeIds = [...same]
    .sort((a, b) => (pos.get(a.baseline) ?? 0) - (pos.get(b.baseline) ?? 0))
    .map((pair) => pair.baseline.tocId)
  const afterIds = same.map((pair) => pair.baseline.tocId)
  return idsOutsideLcs(beforeIds, afterIds)
}

function idsOutsideLcs(beforeIds: string[], afterIds: string[]): Set<string> {
  const toKey = (id: string): BlockKey => ({ hash: id, nodeType: 'section' })
  const { matches, coarse } = matchBlocks(beforeIds.map(toKey), afterIds.map(toKey))
  // Above the cell cap, skip move detection; sections still pair by id.
  if (coarse) return new Set()
  const kept = new Set<string>()
  for (const match of matches) {
    if (match.kind === 'unchanged') kept.add(beforeIds[match.a])
  }
  const moved = new Set<string>()
  for (const id of beforeIds) if (!kept.has(id)) moved.add(id)
  return moved
}

const blockKey = (node: Record<string, unknown>): BlockKey => ({
  hash: canonicalHash(node),
  nodeType: typeof node.type === 'string' ? node.type : ''
})

/**
 * Body nodes that only changed owning section because a heading was deleted or
 * inserted. Matches strictly inside one run (a paired section plus trailing
 * added/removed pairs; a leading run may start unpaired) and returns the matched
 * body node objects by identity so `diffSections` can strip them before
 * `nodeFromJSON` drops JSON identity.
 */
export function reparentedBlocks(
  pairs: readonly SectionPair[]
): ReadonlySet<Record<string, unknown>> {
  const reparented = new Set<Record<string, unknown>>()
  let runStart = 0

  const processRun = (start: number, end: number): void => {
    let hasUnpaired = false
    for (let i = start; i < end; i += 1) {
      if (pairs[i].baseline === null || pairs[i].head === null) {
        hasUnpaired = true
        break
      }
    }
    if (!hasUnpaired) return

    const baseNodes: Array<{ pairIndex: number; node: Record<string, unknown> }> = []
    const headNodes: Array<{ pairIndex: number; node: Record<string, unknown> }> = []
    for (let i = start; i < end; i += 1) {
      const pair = pairs[i]
      if (pair.baseline) {
        for (const node of pair.baseline.nodes) baseNodes.push({ pairIndex: i, node })
      }
      if (pair.head) {
        for (const node of pair.head.nodes) headNodes.push({ pairIndex: i, node })
      }
    }
    if (baseNodes.length === 0 || headNodes.length === 0) return

    const { matches } = matchBlocks(
      baseNodes.map((item) => blockKey(item.node)),
      headNodes.map((item) => blockKey(item.node))
    )
    for (const match of matches) {
      if (match.kind !== 'unchanged') continue
      const before = baseNodes[match.a]
      const after = headNodes[match.b]
      if (before.pairIndex !== after.pairIndex) {
        reparented.add(before.node)
        reparented.add(after.node)
      }
    }
  }

  for (let i = 0; i < pairs.length; i += 1) {
    if (i > runStart && pairs[i].baseline !== null && pairs[i].head !== null) {
      processRun(runStart, i)
      runStart = i
    }
  }
  if (runStart < pairs.length) processRun(runStart, pairs.length)

  return reparented
}
