import {
  DIGEST_CHANNEL_LINES,
  type EmailFooter,
  renderPillHtml,
  renderRunsHtml,
  renderSectionCalloutHtml,
  splitRunGroups
} from './helpers'
import type {
  DigestChangedSection,
  DigestChangeRun,
  DigestDocument,
  DigestFrequency
} from './types'

export interface DigestFitParams {
  recipientName: string
  recipientAvatarUrl?: string
  frequency: DigestFrequency
  documents: DigestDocument[]
  /** The window's end, so the "ago" phrase matches on both surfaces. */
  periodEnd: string
  footer?: EmailFooter
  appUrl?: string
  supabaseUrl?: string
  year?: number
}

export interface FitDigestResult<TPrepared extends { html: string }> {
  documents: DigestDocument[]
  prepared: TPrepared
}

/** Reserve 12% quoted-printable expansion headroom so wire HTML stays under Gmail's 102 KB clip. */
export const DIGEST_QP_HEADROOM_RATIO = 0.88
export const DIGEST_FIT_MAX_RENDERS = 9

const PREVIEW_TIER1_CHARS = 160
const PREVIEW_TIER2_CHARS = 80
const CHANGE_RUN_CAP_CHARS = 120
const EDITED_PILL_BYTES = Buffer.byteLength(` ${renderPillHtml('neutral', 'Edited')}`, 'utf8')

function addToIndexSet(map: Map<string, Set<number>>, key: string, index: number): void {
  let set = map.get(key)
  if (!set) {
    set = new Set()
    map.set(key, set)
  }
  set.add(index)
}

function pushGap(runs: DigestChangeRun[]): void {
  if (runs[runs.length - 1]?.kind !== 'gap') runs.push({ kind: 'gap', text: '' })
}

/**
 * Code-point-safe word trim that emits `…` only when UTF-8 byte length strictly decreases.
 * Evaluates word boundaries and the 50% snap floor in code points (not UTF-16 code units).
 */
function trimTextAtWord(text: string, maxCodePoints: number, keepTrailSpace = false): string {
  const chars = [...text]
  if (chars.length <= maxCodePoints || maxCodePoints < 2) return text
  const trail = keepTrailSpace && /\s$/.test(text) ? ' ' : ''
  const bodyMax = maxCodePoints - 1 - trail.length
  if (bodyMax < 1) return text

  const nextChar = chars[bodyMax]
  let cutIndex = bodyMax
  if (nextChar && !/\s/.test(nextChar)) {
    let wsEnd = -1
    for (let i = bodyMax - 1; i >= 0; i--) {
      if (/\s/.test(chars[i]!)) {
        wsEnd = i
        break
      }
    }
    if (wsEnd >= Math.floor(bodyMax * 0.5)) {
      cutIndex = wsEnd
    }
  }
  const head = chars.slice(0, cutIndex).join('')
  const cleaned = head.trimEnd().replace(/[,;:\s]+$/, '')
  const fallback = chars.slice(0, bodyMax).join('').trimEnd()
  const candidate = `${cleaned || fallback}…${trail}`
  return Buffer.byteLength(candidate, 'utf8') < Buffer.byteLength(text, 'utf8') ? candidate : text
}

function trimChangeRuns(
  runs: readonly DigestChangeRun[],
  maxCodePoints: number,
  isWholeSection: boolean
): DigestChangeRun[] {
  return runs.map((run, idx) => {
    if (run.kind !== 'added' && run.kind !== 'removed') return run
    const next = runs[idx + 1]
    const keepTrail = !isWholeSection && next !== undefined && next.kind === 'same'
    return { ...run, text: trimTextAtWord(run.text, maxCodePoints, keepTrail) }
  })
}

/** Trims trailing context after the first sentence within each `gap`-separated edit group. */
function firstSentenceGroup(group: readonly DigestChangeRun[]): DigestChangeRun[] {
  let sawChange = false
  let cut = false
  const kept: DigestChangeRun[] = []
  for (const run of group) {
    if (run.kind !== 'same') {
      kept.push(run)
      sawChange = true
      continue
    }
    if (cut) {
      pushGap(kept)
      continue
    }
    const match = sawChange ? /[.!?](?:\s|$)/.exec(run.text) : null
    if (!match || match.index + match[0].length >= run.text.length) {
      kept.push(run)
      continue
    }
    const head = run.text.slice(0, match.index + 1).trimEnd()
    if (head) kept.push({ kind: run.kind, text: head })
    pushGap(kept)
    cut = true
  }
  while (kept[kept.length - 1]?.kind === 'gap') kept.pop()
  return kept
}

/**
 * Cuts trailing context at the first sentence per edit group so a long passage shrinks
 * without stripping context from later `gap`-separated hunks.
 */
function firstSentence(runs: readonly DigestChangeRun[]): DigestChangeRun[] {
  const groups = splitRunGroups(runs)
  const out: DigestChangeRun[] = []
  for (let i = 0; i < groups.length; i++) {
    if (i > 0) pushGap(out)
    for (const run of firstSentenceGroup(groups[i]!)) {
      if (run.kind === 'gap') pushGap(out)
      else out.push(run)
    }
  }
  while (out[out.length - 1]?.kind === 'gap') out.pop()
  return out
}

/**
 * Exact HTML byte footprint of a section's body runs (including the `Edited` pill that
 * `digestWalk` injects when a plain modified section drops its last visible run).
 * Guarantees every scheduled `set-runs` step strictly shrinks rendered HTML for binary search.
 */
function sectionBodyHtmlBytes(
  section: DigestChangedSection,
  runs: readonly DigestChangeRun[] | undefined
): number {
  if (runs && splitRunGroups(runs).length > 0) {
    if (section.status === 'added' || section.status === 'removed') {
      return Buffer.byteLength(renderSectionCalloutHtml(runs, section.status), 'utf8')
    }
    return Buffer.byteLength(renderRunsHtml(runs), 'utf8')
  }
  const trimmedText = section.text.trim()
  const rawPrev = section.previousText?.trim()
  const hasRename = Boolean(rawPrev && trimmedText && rawPrev !== trimmedText)
  if (section.status === 'modified' && section.previousLevel === undefined && !hasRename) {
    return EDITED_PILL_BYTES
  }
  return 0
}

function parseTimestampMs(raw: string): number {
  const ms = Date.parse(raw)
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms
}

function compareAtMs(a: number, b: number): number {
  return a < b ? -1 : a > b ? 1 : 0
}

type RemovalStep =
  | { kind: 'section-chat'; doc: number; section: number; chat: number; atMs: number }
  | { kind: 'channel-overflow'; doc: number; channel: number }
  | { kind: 'channel-notice'; doc: number; channel: number; notice: number; atMs: number }
  | {
      kind: 'set-runs'
      tier: 3 | 4 | 5 | 6
      doc: number
      section: number
      runs: DigestChangeRun[] | undefined
      savedBytes: number
    }

/**
 * Deterministic strictly-monotonic HTML-byte removal schedule:
 * 1. Oldest heading chats
 * 2. Channel overflows and oldest channel notices
 * 3. First-sentence context cuts (`same` runs)
 * 4. Added/removed section preview cap (160 chars)
 * 5. Added/removed run trims (120 chars on diffs, 80 chars on previews)
 * 6. Drop section body runs while keeping every changed heading intact
 */
function buildRemovalSchedule(documents: readonly DigestDocument[]): RemovalStep[] {
  const sectionChats: Array<Extract<RemovalStep, { kind: 'section-chat' }>> = []
  const channelOverflows: Array<Extract<RemovalStep, { kind: 'channel-overflow' }>> = []
  const channelNotices: Array<Extract<RemovalStep, { kind: 'channel-notice' }>> = []
  const runSteps: Array<Extract<RemovalStep, { kind: 'set-runs' }>> = []

  for (let docIndex = 0; docIndex < documents.length; docIndex++) {
    const doc = documents[docIndex]!
    const sections = doc.content_changes?.sections
    if (sections) {
      for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex++) {
        const section = sections[sectionIndex]!
        const chats = section.chats
        if (chats) {
          for (let chatIndex = 0; chatIndex < chats.length; chatIndex++) {
            const at = chats[chatIndex]?.created_at
            if (at !== undefined) {
              sectionChats.push({
                kind: 'section-chat',
                doc: docIndex,
                section: sectionIndex,
                chat: chatIndex,
                atMs: parseTimestampMs(at)
              })
            }
          }
        }

        const rawRuns = section.runs
        if (!rawRuns?.length || splitRunGroups(rawRuns).length === 0) continue

        // Track cumulative runs and true rendered HTML byte size so every scheduled step
        // strictly shrinks rendered HTML (never inverting binary search).
        let currentRuns: DigestChangeRun[] = rawRuns
        let currentBytes = sectionBodyHtmlBytes(section, currentRuns)
        const isWholeSection = section.status === 'added' || section.status === 'removed'

        const tryTier = (tier: 3 | 4 | 5 | 6, nextRuns: DigestChangeRun[] | undefined): void => {
          const nextBytes = sectionBodyHtmlBytes(section, nextRuns)
          if (nextBytes >= currentBytes) return
          runSteps.push({
            kind: 'set-runs',
            tier,
            doc: docIndex,
            section: sectionIndex,
            runs: nextRuns,
            savedBytes: currentBytes - nextBytes
          })
          if (nextRuns) currentRuns = nextRuns
          currentBytes = nextBytes
        }

        tryTier(3, firstSentence(currentRuns))
        if (isWholeSection) {
          tryTier(4, trimChangeRuns(currentRuns, PREVIEW_TIER1_CHARS, true))
          tryTier(5, trimChangeRuns(currentRuns, PREVIEW_TIER2_CHARS, true))
        } else {
          tryTier(5, trimChangeRuns(currentRuns, CHANGE_RUN_CAP_CHARS, false))
        }
        tryTier(6, undefined)
      }
    }

    for (let channelIndex = 0; channelIndex < doc.channels.length; channelIndex++) {
      const channel = doc.channels[channelIndex]!
      if (channel.notifications.length > DIGEST_CHANNEL_LINES) {
        channelOverflows.push({ kind: 'channel-overflow', doc: docIndex, channel: channelIndex })
      }
      const shownCount = Math.min(channel.notifications.length, DIGEST_CHANNEL_LINES)
      for (let noticeIndex = 0; noticeIndex < shownCount; noticeIndex++) {
        const at = channel.notifications[noticeIndex]?.created_at ?? ''
        channelNotices.push({
          kind: 'channel-notice',
          doc: docIndex,
          channel: channelIndex,
          notice: noticeIndex,
          atMs: parseTimestampMs(at)
        })
      }
    }
  }

  sectionChats.sort(
    (a, b) =>
      compareAtMs(a.atMs, b.atMs) || a.doc - b.doc || a.section - b.section || a.chat - b.chat
  )
  channelNotices.sort(
    (a, b) =>
      compareAtMs(a.atMs, b.atMs) || a.doc - b.doc || a.channel - b.channel || a.notice - b.notice
  )
  runSteps.sort(
    (a, b) =>
      a.tier - b.tier ||
      (a.tier === 3 ? 0 : b.savedBytes - a.savedBytes) ||
      a.doc - b.doc ||
      a.section - b.section
  )

  return [...sectionChats, ...channelOverflows, ...channelNotices, ...runSteps]
}

function applySchedule(
  baseDocuments: readonly DigestDocument[],
  schedule: readonly RemovalStep[],
  count: number
): DigestDocument[] {
  const droppedSectionChats = new Map<string, Set<number>>()
  const trimmedChannels = new Set<string>()
  const droppedChannelNotices = new Map<string, Set<number>>()
  const updatedRuns = new Map<string, DigestChangeRun[] | undefined>()

  const limit = Math.min(count, schedule.length)
  for (let i = 0; i < limit; i++) {
    const step = schedule[i]!
    if (step.kind === 'section-chat') {
      addToIndexSet(droppedSectionChats, `${step.doc}:${step.section}`, step.chat)
    } else if (step.kind === 'channel-overflow') {
      trimmedChannels.add(`${step.doc}:${step.channel}`)
    } else if (step.kind === 'channel-notice') {
      addToIndexSet(droppedChannelNotices, `${step.doc}:${step.channel}`, step.notice)
    } else {
      updatedRuns.set(`${step.doc}:${step.section}`, step.runs)
    }
  }

  return baseDocuments.map((doc, docIndex) => {
    const nextChannels = doc.channels.flatMap((channel, channelIndex) => {
      const key = `${docIndex}:${channelIndex}`
      const dropSet = droppedChannelNotices.get(key)
      const capOverflow = trimmedChannels.has(key) || dropSet !== undefined
      if (!capOverflow) return [channel]

      const source = channel.notifications.slice(0, DIGEST_CHANNEL_LINES)
      const notifications = dropSet ? source.filter((_, idx) => !dropSet.has(idx)) : source
      if (notifications.length === 0) return []
      return [{ ...channel, notifications }]
    })

    if (!doc.content_changes?.sections) {
      return { ...doc, channels: nextChannels }
    }

    const nextSections = doc.content_changes.sections.flatMap((section, sectionIndex) => {
      const key = `${docIndex}:${sectionIndex}`
      const dropChats = droppedSectionChats.get(key)
      const hasRunsOverride = updatedRuns.has(key)
      if (!dropChats && !hasRunsOverride) return [section]

      let chats = section.chats
      if (dropChats && chats) {
        const remaining = chats.filter((_, idx) => !dropChats.has(idx))
        chats = remaining.length > 0 ? remaining : undefined
        // Drop an unchanged heading once its last chat is gone; keep every changed heading.
        if (section.status === 'unchanged' && !chats) return []
      }

      const nextRuns = hasRunsOverride ? updatedRuns.get(key) : section.runs
      return [
        {
          ...section,
          chats,
          runs: nextRuns
        }
      ]
    })

    return {
      ...doc,
      channels: nextChannels,
      content_changes: {
        ...doc.content_changes,
        sections: nextSections
      }
    }
  })
}

/**
 * Package-internal seam retaining the winning prepared digest `{ html, ... }`
 * from render #1 or binary search so callers never run a trailing re-render.
 */
export function fitDigestDocumentsCore<TPrepared extends { html: string }>(
  params: DigestFitParams,
  maxBytes: number,
  render: (documents: DigestDocument[]) => TPrepared
): FitDigestResult<TPrepared> {
  const initialDocs = [...params.documents]
  const initialPrepared = render(initialDocs)
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    return { documents: initialDocs, prepared: initialPrepared }
  }

  const effectiveBudget = Math.floor(maxBytes * DIGEST_QP_HEADROOM_RATIO)
  if (Buffer.byteLength(initialPrepared.html, 'utf8') <= effectiveBudget) {
    return { documents: initialDocs, prepared: initialPrepared }
  }

  const schedule = buildRemovalSchedule(params.documents)
  if (schedule.length === 0) {
    return { documents: initialDocs, prepared: initialPrepared }
  }

  let lo = 1
  let hi = schedule.length
  let bestFit: FitDigestResult<TPrepared> | null = null
  let fullSchedule: FitDigestResult<TPrepared> | null = null
  let renders = 1

  while (lo <= hi && renders < DIGEST_FIT_MAX_RENDERS) {
    // If the final render budget arrives with no fitting probe yet, evaluate `schedule.length`
    // directly so even un-fittable schedules stay <= DIGEST_FIT_MAX_RENDERS with 0 trailing render.
    const mid =
      bestFit === null && renders === DIGEST_FIT_MAX_RENDERS - 1
        ? schedule.length
        : Math.floor((lo + hi) / 2)
    const candidate = applySchedule(params.documents, schedule, mid)
    renders++
    const prepared = render(candidate)
    const result: FitDigestResult<TPrepared> = { documents: candidate, prepared }
    if (mid === schedule.length) fullSchedule = result

    if (Buffer.byteLength(prepared.html, 'utf8') <= effectiveBudget) {
      bestFit = result
      hi = mid - 1
    } else {
      lo = mid + 1
    }
  }

  return bestFit ?? fullSchedule!
}
