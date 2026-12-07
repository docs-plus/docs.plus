import {
  changeWindowLine,
  contributorLine,
  DIGEST_CHANNEL_LINES,
  digestNotificationsUrl,
  safeHttpUrl,
  splitRunGroups
} from './helpers'
import { resolveAppUrl } from './tokens'
import type {
  DigestChangedSection,
  DigestChangeRun,
  DigestDocument,
  DigestFrequency,
  DigestNotification
} from './types'

const CHANGED_NOTE = 'This document changed. Open it to see the edits.'

function shownNotice(notice: DigestNotification, fallbackUrl: string): DigestNotification {
  const message_preview = notice.message_preview.trim() || 'media'
  const action_url = safeHttpUrl(notice.action_url) ?? fallbackUrl
  if (message_preview === notice.message_preview && action_url === notice.action_url) return notice
  return { ...notice, message_preview, action_url }
}

export function countDocumentItems(
  doc: Pick<DigestDocument, 'channels' | 'content_changes'>
): number {
  return (
    doc.channels.reduce((sum, ch) => sum + ch.notifications.length, 0) +
    (doc.content_changes?.sections ?? []).reduce((sum, s) => sum + (s.chats?.length ?? 0), 0) +
    (doc.content_changes ? 1 : 0)
  )
}

function resolveReviewChangesUrl(doc: DigestDocument, safeDocUrl: string): string | undefined {
  if (doc.reviewChangesUrl !== undefined) return safeHttpUrl(doc.reviewChangesUrl)
  if (!doc.content_changes) return undefined
  const base = safeDocUrl.split('#')[0]?.split('?')[0] ?? safeDocUrl
  return `${base}#history?compare=since`
}

export interface DigestHeadingBadge {
  tone: 'added' | 'removed' | 'neutral'
  label: string
}

export type DigestBlock =
  | {
      kind: 'sheet'
      name: string
      url: string
      badge: number
      recipientName: string
      recipientAvatarUrl?: string
      notificationsUrl: string
      isFirst: boolean
    }
  | {
      kind: 'heading'
      text: string
      url: string
      status: DigestChangedSection['status']
      previousText?: string
      badge?: DigestHeadingBadge
      wordCount?: number
    }
  | { kind: 'note'; text: string }
  | { kind: 'notice'; notice: DigestNotification }
  | { kind: 'runs'; runs: DigestChangeRun[]; mode: 'diff' | 'added' | 'removed' }
  | { kind: 'more'; count: number }
  | { kind: 'status'; line: string; reviewChangesUrl?: string; showFooter: boolean }
  | { kind: 'home'; url: string }

function resolveHeadingMeta(
  section: DigestChangedSection,
  trimmedText: string,
  hasVisibleRuns: boolean
): {
  previousText?: string
  badge?: DigestHeadingBadge
  wordCount?: number
} {
  const rawPrev = section.previousText?.trim()
  // Never render `Old -> Untitled heading` when a heading was emptied.
  const previousText = rawPrev && trimmedText && rawPrev !== trimmedText ? rawPrev : undefined

  let badge: DigestHeadingBadge | undefined
  if (section.status === 'added') badge = { tone: 'added', label: 'Added' }
  else if (section.status === 'removed') badge = { tone: 'removed', label: 'Removed' }
  else if (section.previousLevel !== undefined)
    badge = { tone: 'neutral', label: 'Heading level changed' }
  else if (section.status === 'moved') badge = { tone: 'neutral', label: 'Moved' }
  else if (section.status === 'modified' && !hasVisibleRuns && !previousText)
    badge = { tone: 'neutral', label: 'Edited' }

  const rawWords =
    section.status === 'added'
      ? section.magnitude?.wordsAdded
      : section.status === 'removed'
        ? section.magnitude?.wordsRemoved
        : undefined
  const wordCount = typeof rawWords === 'number' && rawWords > 0 ? rawWords : undefined

  return {
    ...(previousText ? { previousText } : {}),
    ...(badge ? { badge } : {}),
    ...(wordCount !== undefined ? { wordCount } : {})
  }
}

export function walkDigest(input: {
  documents: readonly DigestDocument[]
  frequency: DigestFrequency
  periodEnd: string
  recipientName: string
  recipientAvatarUrl?: string
  appUrl?: string
}): DigestBlock[] {
  const fallback = resolveAppUrl(input.appUrl)
  const blocks: DigestBlock[] = []
  if (input.documents.length === 0) {
    blocks.push({ kind: 'home', url: fallback })
    return blocks
  }

  for (let i = 0; i < input.documents.length; i++) {
    const doc = input.documents[i]!
    const isLast = i === input.documents.length - 1
    const docUrl = safeHttpUrl(doc.url) ?? fallback
    blocks.push({
      kind: 'sheet',
      name: doc.name,
      url: docUrl,
      badge: doc.docUnreadCount ?? countDocumentItems(doc),
      recipientName: input.recipientName,
      ...(input.recipientAvatarUrl ? { recipientAvatarUrl: input.recipientAvatarUrl } : {}),
      notificationsUrl: digestNotificationsUrl([doc], input.appUrl),
      isFirst: i === 0
    })
    const sections = doc.content_changes?.sections ?? []
    // A Change digest block with no sections means no detail could be computed or placed.
    if (doc.content_changes && sections.length === 0) {
      blocks.push({ kind: 'note', text: CHANGED_NOTE })
    }
    for (const section of sections) {
      const runs = section.runs ?? []
      const hasVisibleRuns = splitRunGroups(runs).length > 0
      const sectionUrl = safeHttpUrl(section.url) ?? docUrl
      const trimmedText = section.text.trim()
      const displayText = trimmedText || 'Untitled heading'
      blocks.push({
        kind: 'heading',
        text: displayText,
        url: sectionUrl,
        status: section.status,
        ...resolveHeadingMeta(section, trimmedText, hasVisibleRuns)
      })
      for (const notice of section.chats ?? []) {
        blocks.push({ kind: 'notice', notice: shownNotice(notice, sectionUrl) })
      }
      if (hasVisibleRuns) {
        const mode =
          section.status === 'added' ? 'added' : section.status === 'removed' ? 'removed' : 'diff'
        blocks.push({ kind: 'runs', runs, mode })
      }
    }
    for (const channel of doc.channels) {
      const channelUrl = safeHttpUrl(channel.url) ?? docUrl
      blocks.push({
        kind: 'heading',
        text: `# ${channel.name}`,
        url: channelUrl,
        status: 'unchanged'
      })
      const shown = channel.notifications.slice(0, DIGEST_CHANNEL_LINES)
      for (const notice of shown) {
        blocks.push({ kind: 'notice', notice: shownNotice(notice, channelUrl) })
      }
      const extra = channel.notifications.length - shown.length
      if (extra > 0) blocks.push({ kind: 'more', count: extra })
    }
    const changes = doc.content_changes
    const windowLine = changes
      ? changeWindowLine(changes.since, changes.fromLastLeft, input.frequency, input.periodEnd)
      : ''
    const contributors = changes ? contributorLine(changes.contributorCount) : ''
    blocks.push({
      kind: 'status',
      line: [windowLine, contributors].filter(Boolean).join(' '),
      reviewChangesUrl: resolveReviewChangesUrl(doc, docUrl),
      showFooter: isLast
    })
  }
  return blocks
}
