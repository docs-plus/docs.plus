import { documentFollowKey } from '@components/settings/documentsQueryKey'
import * as toast from '@components/toast'
import { useOptionalQueryClient } from '@hooks/useOptionalQueryClient'
import { useAuthStore } from '@stores'
import { type QueryClient, useMutation, useQuery } from '@tanstack/react-query'
import { selectCallerUserId } from '@utils/documentAccessPolicy'
import { useCallback } from 'react'

/**
 * Seeds the cached follow state for one document (e.g. after `?follow=1` succeeds in `usePadSession`)
 * so `DocumentSettingsPanel`, `DocumentTitleMenu`, `CommandJump`, and `DocumentRowMenu` reflect the update immediately.
 */
export function setDocumentFollowCached(
  queryClient: QueryClient,
  args: { documentId: string; userId: string; follow: boolean }
): void {
  const { documentId, userId, follow } = args
  if (!documentId || !userId) return
  queryClient.setQueryData(documentFollowKey(userId, documentId), follow)
}

/**
 * Optimistically writes a document's follow state with `cancelQueries` + rollback.
 * Lazily imports `@api` so importing this module never eagerly initializes Supabase.
 * Used by cross-feature callers such as `notifications` (`'unfollow-doc'`).
 */
export async function updateDocumentFollow(
  queryClient: QueryClient,
  args: { documentId: string; userId: string; follow: boolean }
): Promise<void> {
  const { documentId, userId, follow } = args
  if (!documentId || !userId) throw new Error('Missing document or user')

  const key = documentFollowKey(userId, documentId)
  await queryClient.cancelQueries({ queryKey: key })
  const previous = queryClient.getQueryData<boolean | null>(key)
  queryClient.setQueryData(key, follow)

  try {
    const { setDocumentFollow } = await import('@api')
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
 * Follow state for one document. Lazily imports `@api` inside `queryFn` / `updateDocumentFollow`
 * so self-hosted installs and tests without `NEXT_PUBLIC_SUPABASE_URL` stay safe at import time.
 * The read answers `null` when the caller has no membership row. `typeof data === 'boolean'`
 * treats that null and a still-pending read alike, so the caller gates the read on membership,
 * not on sign-in.
 */
export function useDocumentFollow(args: {
  documentId: string
  enabled: boolean
  userId?: string | null
}) {
  const { documentId, enabled } = args
  const authUserId = useAuthStore(selectCallerUserId)
  const userId = args.userId !== undefined ? args.userId : (authUserId ?? null)
  const { queryClient, contextClient, hasProvider } = useOptionalQueryClient()

  const { data, isLoading } = useQuery(
    {
      queryKey: documentFollowKey(userId ?? 'anon', documentId),
      // Both follow RPCs are revoked from `anon`, so an unguarded read 403s.
      enabled: hasProvider && enabled && Boolean(documentId) && Boolean(userId),
      staleTime: 30_000,
      queryFn: async () => {
        const { getDocumentFollowState } = await import('@api')
        const res = await getDocumentFollowState({ documentId })
        if (res.error) throw res.error
        return res.data
      }
    },
    queryClient
  )

  const isMember = typeof data === 'boolean'
  // A passive join writes `follow_state = 'none'`, so a pending or `null` read paints "off".
  const following = isMember ? data : false

  const mutation = useMutation<void, Error, boolean>(
    {
      mutationFn: async (next) => {
        if (!contextClient || !userId || !documentId) return
        await updateDocumentFollow(contextClient, { documentId, userId, follow: next })
      },
      onError: () => {
        toast.Error('Could not change the follow setting')
      }
    },
    queryClient
  )

  const { mutateAsync, isPending } = mutation

  const toggle = useCallback(async () => {
    if (!contextClient || !userId || !documentId || !isMember || isPending) return
    try {
      await mutateAsync(!following)
    } catch {
      // Rollback and toast are owned by `onError`.
    }
  }, [contextClient, userId, documentId, isMember, isPending, following, mutateAsync])

  // In flight only: a disabled or paused read is not loading, so no caller waits on it forever.
  return {
    following,
    isMember,
    canToggle: hasProvider && isMember && !isPending,
    toggle,
    readPending: isLoading
  }
}
