import { type Dispatch, type SetStateAction, useCallback, useEffect, useRef, useState } from 'react'

import { sessionContainsVersion } from '../helpers'
import type { GroupedByDay } from '../types'

function toggleSetKey(setter: Dispatch<SetStateAction<Set<string>>>, key: string) {
  setter((prev) => {
    const next = new Set(prev)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })
}

function mergeSetKeys(prev: Set<string>, additions: ReadonlySet<string>): Set<string> {
  let hasMissing = false
  for (const key of additions) {
    if (!prev.has(key)) {
      hasMissing = true
      break
    }
  }
  return hasMissing ? new Set([...prev, ...additions]) : prev
}

export function useHistorySidebarCollapse(
  groupedByDay: GroupedByDay,
  activeVersion: number,
  compareBaseVersion?: number | null,
  options?: {
    targetVersions?: ReadonlySet<number> | readonly number[]
    fallbackToFirstDay?: boolean
  }
) {
  const [openDays, setOpenDays] = useState<Set<string>>(() => new Set())
  const [expandedSessions, setExpandedSessions] = useState<Set<string>>(() => new Set())
  // Tracks auto-expanded target versions by their (day, sessionId) so background `document:saved`
  // refreshes do not forcibly re-open a day or session the user manually collapsed.
  const autoExpandedRef = useRef<Map<number, { day: string; sessionId: string | null }>>(new Map())
  const fallbackDayRef = useRef<string | null>(null)
  const explicitTargets = options?.targetVersions
  const fallbackToFirstDay = Boolean(options?.fallbackToFirstDay)

  useEffect(() => {
    const targetVersions = new Set<number>()
    if (explicitTargets) {
      for (const v of explicitTargets) {
        if (v > 0) targetVersions.add(v)
      }
    } else {
      if (activeVersion > 0) targetVersions.add(activeVersion)
      if (compareBaseVersion != null && compareBaseVersion > 0) {
        targetVersions.add(compareBaseVersion)
      }
    }

    for (const trackedVersion of Array.from(autoExpandedRef.current.keys())) {
      if (!targetVersions.has(trackedVersion)) {
        autoExpandedRef.current.delete(trackedVersion)
      }
    }

    const daysToOpen = new Set<string>()
    const sessionsToExpand = new Set<string>()
    let matchedAnyTarget = false

    for (const [dayLabel, sessions] of Object.entries(groupedByDay)) {
      for (const version of targetVersions) {
        const containingSession = sessions.find((s) => sessionContainsVersion(s, version))
        if (!containingSession) continue
        matchedAnyTarget = true

        const prev = autoExpandedRef.current.get(version)
        const multiSessionId = containingSession.versions.length > 1 ? containingSession.id : null

        if (prev?.day !== dayLabel) daysToOpen.add(dayLabel)
        if (multiSessionId && prev?.sessionId !== multiSessionId) {
          sessionsToExpand.add(multiSessionId)
        }
        if (!prev || prev.day !== dayLabel || prev.sessionId !== multiSessionId) {
          autoExpandedRef.current.set(version, { day: dayLabel, sessionId: multiSessionId })
        }
      }
    }

    if (!fallbackToFirstDay || matchedAnyTarget) {
      fallbackDayRef.current = null
    } else {
      const firstDay = Object.keys(groupedByDay)[0] ?? null
      if (firstDay && fallbackDayRef.current !== firstDay) {
        daysToOpen.add(firstDay)
      }
      fallbackDayRef.current = firstDay
    }

    if (daysToOpen.size > 0) {
      setOpenDays((prev) => mergeSetKeys(prev, daysToOpen))
    }
    if (sessionsToExpand.size > 0) {
      setExpandedSessions((prev) => mergeSetKeys(prev, sessionsToExpand))
    }
  }, [activeVersion, compareBaseVersion, explicitTargets, fallbackToFirstDay, groupedByDay])

  const toggleDay = useCallback((dayKey: string) => toggleSetKey(setOpenDays, dayKey), [])
  const toggleSession = useCallback(
    (sessionId: string) => toggleSetKey(setExpandedSessions, sessionId),
    []
  )

  return { openDays, expandedSessions, toggleDay, toggleSession }
}
