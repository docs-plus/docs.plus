import { selectActiveWindow, selectWindowById, useChatWindowsStore } from '@stores'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'

/**
 * Opens the shared sign-in dialog. Chat return lives on `returnTo`, not the current URL.
 * It carries the heading id (because a heading with no chat row has no channel id, #402)
 * and preserves `fetchMsgsFromId` so a deep-linked message still anchors after sign-in.
 */
export function openComposerSignIn(windowId?: string) {
  const state = useChatWindowsStore.getState()
  const win = windowId ? selectWindowById(state, windowId) : selectActiveWindow(state)
  const url = new URL(window.location.href)
  if (win?.headingId) url.searchParams.set('open_heading_chat', win.headingId)
  if (win?.fetchMsgsFromId) url.searchParams.set('msg_id', win.fetchMsgsFromId)
  openInlineSignInDialog({
    returnTo: `${url.pathname}${url.search}${url.hash}`
  })
}
