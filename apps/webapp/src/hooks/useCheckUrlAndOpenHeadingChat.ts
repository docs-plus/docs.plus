import { openChatFromLink } from '@services/openChatFromLink'
import { padUrl } from '@services/padUrl'
import { selectDocumentId, useAuthStore, useChatStore, useStore } from '@stores'
import { arriveAtHeading } from '@utils/arriveAtHeading'
import { useRouter } from 'next/router'
import { useEffect, useRef } from 'react'

/** Cold-load chat link: ?chatroom=&msg_id=, the legacy ?act=ch form, or the sign-in return. */
const readChatDeepLink = (): {
  linkId: string
  fetchMsgsFromId?: string
  headingId?: string
} | null => {
  const pad = padUrl.read()
  if (pad?.signInChat) {
    const msgId =
      pad.chat?.messageId ??
      (typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search).get('msg_id') || undefined
        : undefined)
    return {
      linkId: pad.signInChat,
      fetchMsgsFromId: msgId,
      headingId: pad.headingId ?? undefined
    }
  }
  if (!pad?.chat) return null
  return {
    linkId: pad.chat.linkId,
    fetchMsgsFromId: pad.chat.messageId,
    headingId: pad.headingId ?? undefined
  }
}

const useCheckUrlAndOpenHeadingChat = () => {
  const { slugs } = useRouter().query
  const user = useAuthStore((state) => state.profile)
  const workspaceId = useStore(selectDocumentId)
  const editor = useStore((state) => state.settings.editor.instance)
  const editorLoading = useStore((state) => state.settings.editor.loading)
  const providerSyncing = useStore((state) => state.settings.editor.providerSyncing)
  const handledRef = useRef<string | null>(null)

  useEffect(() => {
    // Wait for the synced editor or the chat opens over an empty doc and the
    // heading scroll has nothing to target. workspaceId-gated, never profile-gated.
    if (!workspaceId || !editor || editorLoading || providerSyncing) return

    const intent = readChatDeepLink()
    if (!intent) return

    // Deps re-fire on auth transition (anon → signed in). Open each link once
    // per mount; openChatFromLink never toggles a room closed.
    const key = `${workspaceId}:${intent.linkId}:${intent.fetchMsgsFromId ?? ''}`
    if (handledRef.current === key) return

    let frame = 0
    let cancelled = false

    const openWhenReady = () => {
      if (cancelled || handledRef.current === key) return
      // One frame lets TOC and heading decorations mount after Tiptap's `create` event.
      frame = requestAnimationFrame(() => {
        if (cancelled || handledRef.current === key) return
        handledRef.current = key
        // Unfold manually folded or filter-folded sections when arriving at a target heading.
        const targetHeadingId =
          intent.headingId ??
          useChatStore.getState().channels.get(intent.linkId)?.heading_id ??
          intent.linkId
        if (targetHeadingId) {
          arriveAtHeading(targetHeadingId)
        }
        void openChatFromLink(intent.linkId, {
          fetchMsgsFromId: intent.fetchMsgsFromId,
          scroll2Heading: !targetHeadingId
        })
      })
    }

    if (editor.isInitialized) {
      openWhenReady()
      return () => {
        cancelled = true
        if (frame) cancelAnimationFrame(frame)
      }
    }

    editor.on('create', openWhenReady)
    return () => {
      cancelled = true
      editor.off('create', openWhenReady)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [editor, editorLoading, providerSyncing, slugs, workspaceId, user])
}

export default useCheckUrlAndOpenHeadingChat
