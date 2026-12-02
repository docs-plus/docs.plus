import {
  changeWindowLine,
  contributorLine,
  DIGEST_CHANNEL_LINES,
  digestNotificationsUrl,
  safeHttpUrl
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

export function countDocumentItems(doc: DigestDocument): number {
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

export type DigestBlock =
  | {
      kind: 'sheet'
      name: string
      url: string
      badge: number
      recipientName: string
      notificationsUrl: string
      isFirst: boolean
    }
  | { kind: 'heading'; text: string; url: string; mark?: 'added' | 'removed'; label?: string }
  | { kind: 'note'; text: string }
  | { kind: 'notice'; notice: DigestNotification }
  | { kind: 'runs'; runs: DigestChangeRun[] }
  | { kind: 'more'; count: number }
  | { kind: 'status'; line: string; reviewChangesUrl?: string; showFooter: boolean }
  | { kind: 'home'; url: string }

function headingTags(
  section: DigestChangedSection,
  runs: DigestChangeRun[]
): { mark?: 'added' | 'removed'; label?: string } {
  const mark = section.status === 'added' || section.status === 'removed' ? section.status : null
  const label =
    section.previousLevel !== undefined
      ? 'Heading level changed'
      : section.status === 'moved'
        ? 'Moved'
        : section.status === 'modified' && runs.length === 0
          ? 'Edited'
          : null
  return { ...(mark ? { mark } : {}), ...(label ? { label } : {}) }
}

export function walkDigest(input: {
  documents: readonly DigestDocument[]
  frequency: DigestFrequency
  periodEnd: string
  recipientName: string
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
      const sectionUrl = safeHttpUrl(section.url) ?? docUrl
      blocks.push({
        kind: 'heading',
        text: section.text || 'Untitled heading',
        url: sectionUrl,
        ...headingTags(section, runs)
      })
      for (const notice of section.chats ?? []) {
        blocks.push({ kind: 'notice', notice: shownNotice(notice, sectionUrl) })
      }
      if (runs.length) blocks.push({ kind: 'runs', runs })
    }
    for (const channel of doc.channels) {
      const channelUrl = safeHttpUrl(channel.url) ?? docUrl
      blocks.push({ kind: 'heading', text: `# ${channel.name}`, url: channelUrl })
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
