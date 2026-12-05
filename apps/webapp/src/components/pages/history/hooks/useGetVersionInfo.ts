import { useHistoryStore } from '@stores'
import type { HistoryItem } from '@types'
import { useMemo } from 'react'

export type HistoryToolbarVersion = HistoryItem & { isLatestVersion: boolean }

export const useGetVersionInfo = () => {
  const activeHistory = useHistoryStore((state) => state.active)
  const historyList = useHistoryStore((state) => state.list)

  return useMemo(() => {
    if (!activeHistory || !historyList.length) return null
    const versionInfo = historyList.find((item) => item.version === activeHistory.version)
    if (!versionInfo) return null

    return {
      ...versionInfo,
      isLatestVersion: historyList[0]?.version === activeHistory.version
    } satisfies HistoryToolbarVersion
  }, [activeHistory, historyList])
}
