import { ProsemirrorTransformer } from '@hocuspocus/transformer'
import { HistoryItem } from '@types'
import * as Y from 'yjs'

import type { GroupedByDay, VersionSession } from './types'

const SESSION_GAP_MS = 2 * 60 * 1000

export const decodeHistoryYdoc = (content: string | undefined): Y.Doc | null => {
  if (content == null || content === '') return null
  const ydoc = new Y.Doc()
  try {
    const update = Uint8Array.from(atob(content), (c) => c.charCodeAt(0))
    Y.applyUpdate(ydoc, update)
    return ydoc
  } catch {
    ydoc.destroy()
    return null
  }
}

/** Safe for network payloads — returns `null` on bad base64 / corrupt Yjs. */
export const tryGetProsemirrorFromHistoryYdoc = (content: string | undefined): unknown | null => {
  const ydoc = decodeHistoryYdoc(content)
  if (!ydoc) return null
  try {
    return ProsemirrorTransformer.fromYdoc(ydoc).default
  } catch {
    return null
  } finally {
    ydoc.destroy()
  }
}

export const formatTime = (date: Date | string): string => {
  return new Date(date).toLocaleTimeString(navigator.language, {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  })
}

const formatDateHeader = (date: Date | string): string => {
  const d = new Date(date)
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const yesterday = new Date(today.getTime() - 86400000)
  const dateOnly = new Date(d.getFullYear(), d.getMonth(), d.getDate())

  if (dateOnly.getTime() === today.getTime()) return 'Today'
  if (dateOnly.getTime() === yesterday.getTime()) return 'Yesterday'

  return d.toLocaleDateString(navigator.language, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined
  })
}

const groupVersionsIntoSessions = (versions: HistoryItem[]): VersionSession[] => {
  if (versions.length === 0) return []

  const sorted = [...versions].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  )

  const sessions: VersionSession[] = []
  let currentSession: HistoryItem[] = [sorted[0]]

  for (let i = 1; i < sorted.length; i++) {
    const current = new Date(sorted[i].createdAt).getTime()
    const prev = new Date(sorted[i - 1].createdAt).getTime()

    if (prev - current <= SESSION_GAP_MS) {
      currentSession.push(sorted[i])
    } else {
      sessions.push(createSession(currentSession, sessions.length === 0))
      currentSession = [sorted[i]]
    }
  }

  if (currentSession.length > 0) {
    sessions.push(createSession(currentSession, sessions.length === 0))
  }

  return sessions
}

const createSession = (versions: HistoryItem[], isLatest: boolean): VersionSession => {
  const times = versions.map((v) => new Date(v.createdAt).getTime())
  return {
    id: `session-${versions[0].version}`,
    versions,
    startTime: new Date(Math.min(...times)),
    endTime: new Date(Math.max(...times)),
    isLatest
  }
}

export const groupSessionsByDay = (history: HistoryItem[]): GroupedByDay => {
  const sessions = groupVersionsIntoSessions(history)

  return sessions.reduce((groups, session) => {
    const dayKey = formatDateHeader(session.endTime)

    if (!groups[dayKey]) {
      groups[dayKey] = []
    }
    groups[dayKey].push(session)
    return groups
  }, {} as GroupedByDay)
}

export const dayContainsVersion = (sessions: VersionSession[], version: number): boolean => {
  return sessions.some((session) => session.versions.some((v) => v.version === version))
}

export const sessionContainsVersion = (session: VersionSession, version: number): boolean => {
  return session.versions.some((v) => v.version === version)
}

export const formatVersionDate = (date: Date | string) => {
  const dateObj = new Date(date)
  return {
    date: dateObj.toLocaleDateString(navigator.language, {
      month: 'long',
      day: 'numeric'
    }),
    time: dateObj.toLocaleTimeString(navigator.language, {
      hour: 'numeric',
      minute: '2-digit'
    })
  }
}

export const isSameCalendarDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate()

export function formatCompareDay(date: Date): string {
  const now = new Date()
  return date.toLocaleDateString(navigator.language, {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined
  })
}

/** Visible pair for the compare strip. Same day keeps times only. Cross-day adds a short date. */
export function formatCompareRange(from: Date | string, to: Date | string) {
  const a = new Date(from)
  const b = new Date(to)
  const includeDate = !isSameCalendarDay(a, b)
  const fromTime = formatTime(a)
  const toTime = formatTime(b)
  const fromStamp = formatVersionDate(a)
  const toStamp = formatVersionDate(b)
  return {
    fromLabel: includeDate ? `${formatCompareDay(a)}, ${fromTime}` : fromTime,
    toLabel: includeDate ? `${formatCompareDay(b)}, ${toTime}` : toTime,
    ariaLabel: `Comparing ${fromStamp.date} at ${fromStamp.time} to ${toStamp.date} at ${toStamp.time}`
  }
}

/**
 * Versions saved after `version`. Null means the active version is not in the list, a
 * real state after row eviction. The caller must not report that null as "none".
 */
export const countVersionsAfter = (
  list: HistoryItem[],
  version: number | undefined
): number | null => {
  if (version == null) return null
  const index = list.findIndex((item) => item.version === version)
  return index < 0 ? null : index
}
