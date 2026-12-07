import { DIGEST_CHANNEL_LINES, type EmailFooter } from './helpers'
import type { DigestChangeRun, DigestDocument, DigestFrequency } from './types'

export interface DigestFitParams {
  recipientName: string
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

function addToIndexSet(map: Map<string, Set<number>>, key: string, index: number): void {
  let set = map.get(key)
  if (!set) {
    set = new Set()
    map.set(key, set)
  }
  set.add(index)
}

function joined(runs: readonly DigestChangeRun[]): string {
  return runs.map((run) => run.text).join('')
}

function pushGap(runs: DigestChangeRun[]): void {
  if (runs[runs.length - 1]?.kind !== 'gap') runs.push({ kind: 'gap', text: '' })
}

/**
 * The first sentence, so a long passage can shrink without losing an edit.
 * Change runs stay whole; later context shrinks to an ellipsis.
 */
function firstSentence(runs: readonly DigestChangeRun[]): DigestChangeRun[] {
  let sawChange = false
  let cut = false
  const kept: DigestChangeRun[] = []
  for (const run of runs) {
    if (run.kind === 'gap') {
      pushGap(kept)
      continue
    }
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
  | { kind: 'passage'; doc: number; section: number; shortRuns: DigestChangeRun[] }

/**
 * Deterministic ordered removal schedule (monotonic HTML size reduction):
 * 1. Oldest heading chats (`content_changes.sections[*].chats`)
 * 2. Channel overflow (`+N more`) followed by oldest rendered channel notices (`channels[*]`)
 * 3. First-sentence passage cuts (`content_changes.sections[*].runs`)
 * Changed headings (`status !== 'unchanged'`) are never removed.
 */
function buildRemovalSchedule(documents: readonly DigestDocument[]): RemovalStep[] {
  const sectionChats: Array<Extract<RemovalStep, { kind: 'section-chat' }>> = []
  const channelOverflows: Array<Extract<RemovalStep, { kind: 'channel-overflow' }>> = []
  const channelNotices: Array<Extract<RemovalStep, { kind: 'channel-notice' }>> = []
  const passages: Array<Extract<RemovalStep, { kind: 'passage' }>> = []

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
        const runs = section.runs
        if (runs?.length) {
          const shortRuns = firstSentence(runs)
          if (joined(shortRuns).length < joined(runs).length) {
            passages.push({ kind: 'passage', doc: docIndex, section: sectionIndex, shortRuns })
          }
        }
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

  return [...sectionChats, ...channelOverflows, ...channelNotices, ...passages]
}

function applySchedule(
  baseDocuments: readonly DigestDocument[],
  schedule: readonly RemovalStep[],
  count: number
): DigestDocument[] {
  const droppedSectionChats = new Map<string, Set<number>>()
  const trimmedChannels = new Set<string>()
  const droppedChannelNotices = new Map<string, Set<number>>()
  const shortenedPassages = new Map<string, DigestChangeRun[]>()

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
      shortenedPassages.set(`${step.doc}:${step.section}`, step.shortRuns)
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
      const shortRuns = shortenedPassages.get(key)
      if (!dropChats && !shortRuns) return [section]

      let chats = section.chats
      if (dropChats && chats) {
        const remaining = chats.filter((_, idx) => !dropChats.has(idx))
        chats = remaining.length > 0 ? remaining : undefined
        // Drop an unchanged heading once its last chat is gone; keep every changed heading.
        if (section.status === 'unchanged' && !chats) return []
      }

      return [
        {
          ...section,
          chats,
          ...(shortRuns !== undefined ? { runs: shortRuns } : {})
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
  const effectiveBudget = Math.floor(maxBytes * DIGEST_QP_HEADROOM_RATIO)
  const initialDocs = [...params.documents]
  const initialPrepared = render(initialDocs)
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
