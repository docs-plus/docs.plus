import { decodeHistorySnapshot } from '@components/pages/history/historyDecodeCache'
import type { HistoryAuthorship } from '@components/pages/history/types'
import { buildAuthorRoster } from '@components/pages/history/utils/authorRoster'
import { useHistoryStore } from '@stores'
import { useMemo } from 'react'

export const useHistoryAuthorship = (): HistoryAuthorship => {
  const active = useHistoryStore((state) => state.active)
  const clientAuthors = useHistoryStore((state) => state.clientAuthors)

  const version = active?.version
  const data = active?.data

  // Keyed on the bytes, not on the bindings. A `document:saved` silent refresh
  // replaces `clientAuthors` while the tab is open; single-pass `decodeHistorySnapshot`
  // hits the cache from editor apply with 0 extra Y.applyUpdate calls.
  const walk = useMemo(() => {
    if (data == null || version == null) return null
    const decoded = decodeHistorySnapshot(version, data)
    if (!decoded || decoded.clientIds === null || decoded.blockTypes === null) return null

    return {
      clientIds: decoded.clientIds,
      types: decoded.blockTypes
    }
  }, [version, data])

  const roster = useMemo(
    () => (walk ? buildAuthorRoster(walk.clientIds, clientAuthors) : null),
    [walk, clientAuthors]
  )

  return useMemo(() => {
    if (data == null) return { status: 'pending' }
    if (!walk || !roster) return { status: 'unaligned' }
    return { status: 'ready', roster, types: [...walk.types] }
  }, [data, roster, walk])
}
