import { useHistoryStore } from '@stores'
import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'

import { resolveVersionMetadata } from '../helpers'
import type { HistoryToolbarVersion } from '../types'

export const useGetVersionInfo = () => {
  const { activeHistory, historyList, timelineEntries } = useHistoryStore(
    useShallow((state) => ({
      activeHistory: state.active,
      historyList: state.list,
      timelineEntries: state.sectionScope.timelineEntries
    }))
  )

  return useMemo(() => {
    if (!activeHistory) return null
    if (!historyList.length && !timelineEntries.length) return null
    const versionInfo = resolveVersionMetadata(activeHistory, historyList, timelineEntries)
    if (!versionInfo) return null

    const headVersion = historyList[0]?.version ?? null
    return {
      ...versionInfo,
      isLatestVersion: headVersion != null && activeHistory.version === headVersion
    } satisfies HistoryToolbarVersion
  }, [activeHistory, historyList, timelineEntries])
}
