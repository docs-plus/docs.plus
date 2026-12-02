import {
  getCachedProsemirrorAndBlockClientIds,
  isPmDocWithContent
} from '@components/pages/history/historyDecodeCache'
import type { HistoryAuthorship } from '@components/pages/history/types'
import { buildAuthorRoster } from '@components/pages/history/utils/authorRoster'
import { useStore } from '@stores'
import { useMemo } from 'react'

export const useHistoryAuthorship = (): HistoryAuthorship => {
  const activeHistory = useStore((state) => state.activeHistory)
  const clientAuthors = useStore((state) => state.clientAuthors)

  const version = activeHistory?.version
  const data = activeHistory?.data

  // Keyed on the bytes, not on the bindings. A `document:saved` silent refresh
  // replaces `clientAuthors` while the tab is open, and re-running Y.applyUpdate
  // over a whole snapshot for that would be wasted work.
  const walk = useMemo(() => {
    if (data == null || version == null) return null
    const decoded = getCachedProsemirrorAndBlockClientIds(version, data)
    if (!decoded || decoded.clientIds === null || !isPmDocWithContent(decoded.doc)) return null

    return {
      clientIds: decoded.clientIds,
      types: decoded.doc.content.map((node) => node?.type ?? '')
    }
  }, [version, data])

  const roster = useMemo(
    () => (walk ? buildAuthorRoster(walk.clientIds, clientAuthors) : null),
    [walk, clientAuthors]
  )

  // Fresh object per render would recompute block ranges and dispatch every render.
  // Three arms: a list row has no `data` until watch lands. Calling that gap
  // unaligned would show a zero-coverage roster for content we simply lack.
  return useMemo(() => {
    if (data == null) return { status: 'pending' }
    if (!walk || !roster) return { status: 'unaligned' }
    return { status: 'ready', roster, types: walk.types }
  }, [data, roster, walk])
}
