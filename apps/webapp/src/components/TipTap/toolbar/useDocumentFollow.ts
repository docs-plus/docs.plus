import { getDocumentFollowState, setDocumentFollow } from '@api'
import * as toast from '@components/toast'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'react'

export const documentFollowKey = (documentId: string) => ['document-follow', documentId] as const

/**
 * Follow state for one document. The read answers `null` when the caller has no
 * membership row. `typeof data === 'boolean'` treats that null and a still-pending
 * read alike, so the caller gates the read on membership, not on sign-in.
 */
export function useDocumentFollow(args: { documentId: string; enabled: boolean }) {
  const { documentId, enabled } = args
  const queryClient = useQueryClient()
  const [optimistic, setOptimistic] = useState<boolean | null>(null)
  const [saving, setSaving] = useState(false)

  const { data, isLoading } = useQuery({
    queryKey: documentFollowKey(documentId),
    // Both follow RPCs are revoked from `anon`, so an unguarded read 403s.
    enabled: enabled && Boolean(documentId),
    staleTime: 30_000,
    queryFn: async () => {
      const res = await getDocumentFollowState({ documentId })
      if (res.error) throw res.error
      return res.data
    }
  })

  const isMember = typeof data === 'boolean'
  // A passive join writes `follow_state = 'none'`, so a pending or `null` read paints "off".
  const following = optimistic ?? (isMember ? data : false)

  const toggle = useCallback(async () => {
    const previous = following
    const next = !previous
    setOptimistic(next)
    setSaving(true)
    const res = await setDocumentFollow({ documentId, follow: next })
    setSaving(false)
    // The write returns `found`: no membership row answers `false`, not an error.
    if (res.error || !res.data) {
      setOptimistic(previous)
      toast.Error('Could not change the follow setting')
      return
    }
    // The panel unmounts on close, so the cache — not local state — carries the flip.
    queryClient.setQueryData(documentFollowKey(documentId), next)
  }, [documentId, following, queryClient])

  // In flight only: a disabled or paused read is not loading, so no caller waits on it forever.
  return { following, canToggle: isMember && !saving, toggle, readPending: isLoading }
}
