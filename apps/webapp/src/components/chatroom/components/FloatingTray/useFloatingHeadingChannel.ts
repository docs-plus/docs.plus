import { resolveHeadingChannel } from '@components/chatroom/hooks/useHeadingChannel'
import { channelUnread } from '@services/channelUnread'
import { selectDocumentId, useAuthStore, useFloatingWindowsStore, useStore } from '@stores'
import { selectCallerUserId, selectCanComment } from '@utils/documentAccessPolicy'
import { useLayoutEffect, useState } from 'react'

/**
 * Per-window heading -> channel row resolver for Floating Chat Cards.
 * Writes directly to `useFloatingWindowsStore` (never mutating `useChatStore.chatRoom`).
 */
export function useFloatingHeadingChannel(
  headingId: string,
  existingChannelId?: string | null
): { channelId: string | null | undefined; error: unknown } {
  const workspaceId = useStore(selectDocumentId)
  const uid = useAuthStore(selectCallerUserId) ?? ''
  const canComment = useStore((state) => selectCanComment(state.settings, uid || undefined))
  const joinedWorkspace = useStore((state) => state.settings.workspaceJoin === 'joined')
  const canWrite = Boolean(uid && joinedWorkspace && canComment)

  const [resolvedId, setResolvedId] = useState<string | null | undefined>(existingChannelId)
  const [error, setError] = useState<unknown>(null)

  useLayoutEffect(() => {
    if (typeof existingChannelId === 'string' && existingChannelId.length > 0) {
      setResolvedId(existingChannelId)
      return
    }
    setError(null)
    if (!headingId || !workspaceId) return

    let cancelled = false
    resolveHeadingChannel(workspaceId, headingId, uid, canWrite)
      .then((found) => {
        if (cancelled) return
        setResolvedId(found)
        useFloatingWindowsStore.getState().syncWindowChannelId(headingId, found)
        if (found) {
          channelUnread.syncServer({
            kind: 'upsert-channel',
            channel: { id: found, heading_id: headingId } as never
          })
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err)
      })

    return () => {
      cancelled = true
    }
  }, [canWrite, existingChannelId, headingId, uid, workspaceId])

  return { channelId: resolvedId, error }
}
