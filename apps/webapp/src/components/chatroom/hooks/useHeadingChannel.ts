import { getChannelIdForHeading, upsertChannel } from '@api'
import { channelUnread } from '@services/channelUnread'
import {
  selectDocumentId,
  selectWindowById,
  useAuthStore,
  useChatStore,
  useChatWindowsStore,
  useStore
} from '@stores'
import { selectCallerUserId, selectCanComment } from '@utils/documentAccessPolicy'
import { useLayoutEffect, useState } from 'react'
import slugify from 'slugify'

export type UseHeadingChannelArgs = {
  windowId: string
  headingId: string | undefined
  channelId: string | null | undefined
  documentId: string | undefined
}

export const resolveHeadingChannel = async (
  workspaceId: string,
  headingId: string,
  uid: string,
  canWrite: boolean
): Promise<string | null> => {
  const found = await getChannelIdForHeading(workspaceId, headingId)
  if (found || !canWrite) return found
  const slug = slugify(headingId, { strict: true, lower: true })
  try {
    await upsertChannel({
      workspace_id: workspaceId,
      heading_id: headingId,
      created_by: uid,
      name: slug,
      slug: 'c' + slug
    })
  } catch {
    // A refused create is not an error, and another tab may have won the race.
    // The read below decides what the chat shows.
  }
  return getChannelIdForHeading(workspaceId, headingId)
}

/** headingChat keys a pending comment by heading id; the composer reads it by channel id. */
const adoptChannel = (windowId: string, headingId: string, channelId: string | null) => {
  const win = selectWindowById(useChatWindowsStore.getState(), windowId)
  if (!win || win.headingId !== headingId) return

  const chatStore = useChatStore.getState()
  const comment = chatStore.workspaceSettings.channels.get(headingId)?.commentMessageMemory
  if (channelId && channelId !== headingId && comment) {
    chatStore.setCommentMessageMemory(channelId, { ...comment, channel_id: channelId })
    chatStore.setCommentMessageMemory(headingId, null)
  }
  // channel_info carries no heading_id, so the TOC badge learns the pair here.
  if (channelId) {
    channelUnread.syncServer({
      kind: 'upsert-channel',
      channel: { id: channelId, heading_id: headingId } as never
    })
  }
  useChatWindowsStore.getState().setWindowChannelId(windowId, headingId, channelId)
}

/**
 * The one place that maps an open window's heading (docked, Full Chat, mobile Chat pane, or
 * floating card) to its channel row in this document (#402).
 * Writes wait for the workspace join, because their RLS needs it. A missing row is tried
 * again once writes open. Returns the read error, which the feed shows.
 */
export const useHeadingChannel = ({
  windowId,
  headingId,
  channelId: propChannelId,
  documentId: propDocumentId
}: UseHeadingChannelArgs): unknown => {
  const workspaceId = useStore(selectDocumentId)
  const uid = useAuthStore(selectCallerUserId) ?? ''
  const canComment = useStore((state) => selectCanComment(state.settings, uid || undefined))
  const joinedWorkspace = useStore((state) => state.settings.workspaceJoin === 'joined')
  const canWrite = Boolean(uid && joinedWorkspace && canComment)
  const [error, setError] = useState<unknown>(null)

  // A layout effect, so a retry's undefined write lands before paint. Otherwise the
  // composer paints one null frame between the join and the retry.
  useLayoutEffect(() => {
    setError(null)
    if (!headingId || !workspaceId) return
    const liveWin = selectWindowById(useChatWindowsStore.getState(), windowId)
    const currentChannelId = liveWin?.headingId === headingId ? liveWin.channelId : propChannelId
    const currentDocId =
      (liveWin?.headingId === headingId ? liveWin.documentId : propDocumentId) ?? propDocumentId
    // A resolved row never changes for its heading.
    if (typeof currentChannelId === 'string') return
    // DocumentPage closes the chat on a document switch. As a second line, never
    // resolve against the workspace of another document.
    if (currentDocId && currentDocId !== workspaceId) return
    // A retry that may create the row is a resolve again, so the chat loads until it ends.
    if (canWrite && currentChannelId === null) {
      useChatWindowsStore.getState().setWindowChannelId(windowId, headingId, undefined)
    }
    let cancelled = false
    resolveHeadingChannel(workspaceId, headingId, uid, canWrite)
      .then((resolved) => {
        if (!cancelled) adoptChannel(windowId, headingId, resolved)
      })
      .catch((err) => {
        if (!cancelled) setError(err)
      })
    return () => {
      cancelled = true
    }
    // Intentionally omit `propChannelId` so the `null -> undefined` retry reset above never
    // cancels and doubles the in-flight RPC.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowId, headingId, workspaceId, uid, canWrite])

  return error
}
