import { getDocumentFollowState, setDocumentFollow } from '@api'
import * as toast from '@components/toast'
import { useAuthStore } from '@stores'
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'

/** Private query key — never imported outside this module. */
const documentFollowKey = (documentId: string, userId: string) =>
  ['document-follow', userId, documentId] as const

/**
 * Seeds the cached follow state for one document (e.g. after `?follow=1` succeeds in `usePadSession`)
 * so `DocumentSettingsPanel` and `DocumentRowMenu` reflect the update immediately.
 */
export function setDocumentFollowCached(
  queryClient: QueryClient,
  args: { documentId: string; userId: string; follow: boolean }
): void {
  const { documentId, userId, follow } = args
  if (!documentId || !userId) return
  queryClient.setQueryData(documentFollowKey(documentId, userId), follow)
}

/**
 * Optimistically writes a document's follow state with `cancelQueries` + rollback.
 * Used by cross-feature callers such as `notifications` (`'unfollow-doc'`).
 */
export async function updateDocumentFollow(
  queryClient: QueryClient,
  args: { documentId: string; userId: string; follow: boolean }
): Promise<void> {
  const { documentId, userId, follow } = args
  if (!documentId || !userId) throw new Error('Missing document or user')

  const key = documentFollowKey(documentId, userId)
  await queryClient.cancelQueries({ queryKey: key })
  const previous = queryClient.getQueryData<boolean | null>(key)
  queryClient.setQueryData(key, follow)

  try {
    const res = await setDocumentFollow({ documentId, follow })
    // The write returns `found`: no membership row answers `false`, not an error.
    if (res.error || !res.data) {
      throw res.error ?? new Error('Follow update failed')
    }
  } catch (error) {
    if (previous !== undefined) {
      queryClient.setQueryData(key, previous)
    } else {
      queryClient.removeQueries({ queryKey: key, exact: true })
    }
    throw error
  }
}

/**
 * Follow state for one document. The read answers `null` when the caller has no
 * membership row. `typeof data === 'boolean'` treats that null and a still-pending
 * read alike, so the caller gates the read on membership, not on sign-in.
 */
export function useDocumentFollow(args: {
  documentId: string
  enabled: boolean
  userId?: string | null
}) {
  const { documentId, enabled } = args
  const authUserId = useAuthStore((s) => s.profile?.id)
  const userId = args.userId ?? authUserId ?? null
  const queryClient = useQueryClient()

  const { data, isLoading } = useQuery({
    queryKey: documentFollowKey(documentId, userId ?? 'anon'),
    // Both follow RPCs are revoked from `anon`, so an unguarded read 403s.
    enabled: enabled && Boolean(documentId) && Boolean(userId),
    staleTime: 30_000,
    queryFn: async () => {
      const res = await getDocumentFollowState({ documentId })
      if (res.error) throw res.error
      return res.data
    }
  })

  const isMember = typeof data === 'boolean'
  // A passive join writes `follow_state = 'none'`, so a pending or `null` read paints "off".
  const following = isMember ? data : false

  const mutation = useMutation<void, Error, boolean>({
    mutationFn: async (next) => {
      if (!userId || !documentId) return
      await updateDocumentFollow(queryClient, { documentId, userId, follow: next })
    },
    onError: () => {
      toast.Error('Could not change the follow setting')
    }
  })

  const toggle = useCallback(async () => {
    if (!userId || !documentId) return
    try {
      await mutation.mutateAsync(!following)
    } catch {
      // Rollback and toast are owned by `onError`.
    }
  }, [userId, documentId, following, mutation])

  // In flight only: a disabled or paused read is not loading, so no caller waits on it forever.
  return {
    following,
    isMember,
    canToggle: isMember && !mutation.isPending,
    toggle,
    readPending: isLoading
  }
}
