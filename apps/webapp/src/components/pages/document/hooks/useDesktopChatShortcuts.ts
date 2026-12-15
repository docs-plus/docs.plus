import { composerEditorRegistry } from '@components/chatroom/services/composerEditorRegistry'
import { isWithinTocRowOrHeader, tocFocusTarget } from '@components/toc/tocDom'
import {
  findNextUnreadChannelId,
  getVisibleChannelIds,
  stepChannelId
} from '@components/toc/utils/channelNavigation'
import { desktopPadGeometryActions, useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { padOverlays } from '@services/padOverlays'
import {
  DOCKED_WINDOW_ID,
  selectDockedHeadingId,
  selectDocumentId,
  useChatStore,
  useChatWindowsStore,
  useStore
} from '@stores'
import { isEditableShortcutTarget, matchesShortcut, SHORTCUTS } from '@utils/shortcuts'
import { useEffect } from 'react'

/**
 * Allowlist predicate for `isEditableShortcutTarget`: permits Alt/Option+Arrow channel stepping
 * ONLY inside an empty chat composer `.ProseMirror`, blocking native form controls, `DocTitle`,
 * the pad editor, and non-empty composer drafts.
 */
function isEmptyComposerHost(editableHost: Element): boolean {
  if (!editableHost.closest('[data-chatroom-editor]')) return false
  const windowEl = editableHost.closest<HTMLElement>('[data-chat-window-id]')
  const windowId = windowEl?.dataset.chatWindowId ?? DOCKED_WINDOW_ID
  const composer = composerEditorRegistry.get(windowId)
  return Boolean(composer && !composer.isDestroyed && composer.isEmpty)
}

/**
 * Collision-free international desktop chatroom shortcuts:
 * - `Mod + Shift + .` (`Period`): toggle chat open (in `preferredDock`) / closed
 * - `Mod + Shift + Enter` (`Enter`, capture phase ahead of TipTap HardBreak): toggle Full Chat Mode
 * - `Alt/Option + ↑/↓` & `Alt/Option + Shift + ↑/↓`: step visible / unread channels
 */
export function useDesktopChatShortcuts(): void {
  useEffect(() => {
    let focusRaf: number | null = null
    const cancelFocusRaf = () => {
      if (focusRaf !== null) {
        window.cancelAnimationFrame(focusRaf)
        focusRaf = null
      }
    }

    const onKeyDownCapture = (event: KeyboardEvent) => {
      if (event.isComposing || event.repeat) return

      // 1. Mod + Shift + . (Period): toggle chat open/closed (suppressed when a modal is open).
      if (matchesShortcut(event, SHORTCUTS.chatToggle)) {
        if (!padOverlays.canRun('chat-toggle')) return
        event.preventDefault()

        if (selectDockedHeadingId(useChatWindowsStore.getState())) {
          cancelFocusRaf()
          headingChat.close('interactive')
        } else {
          headingChat.open({ kind: 'heading', layout: 'preferred', focusComposer: true })
        }
        return
      }

      // 2. Mod + Shift + Enter (or NumpadEnter): capture ahead of TipTap HardBreak; toggle Full Chat Mode.
      if (matchesShortcut(event, SHORTCUTS.chatFull)) {
        if (!padOverlays.canRun('chat-layout')) return

        event.preventDefault()
        event.stopPropagation()

        const winState = useChatWindowsStore.getState()
        const activeFloat =
          useDesktopPadGeometry.getState().effectiveLayout === 'closed'
            ? (winState.floating.find((w) => w.id === winState.activeWindowId && !w.shaded) ??
              winState.floating.find((w) => !w.shaded))
            : null
        if (activeFloat) {
          headingChat.expandFloatToFullChat(activeFloat.headingId)
          return
        }

        headingChat.setLayout('toggle-full', { openIfClosed: true })
        return
      }

      // 2b. Mod + Shift + , (Comma): toggle Channel details in Full Chat Mode.
      if (matchesShortcut(event, SHORTCUTS.chatDetails)) {
        if (useDesktopPadGeometry.getState().effectiveLayout !== 'full') return
        if (!padOverlays.canRun('chat-layout')) return

        event.preventDefault()
        event.stopPropagation()
        desktopPadGeometryActions.toggleInspector()
        return
      }

      // 3. Alt/Option (+ Shift) + ArrowUp/ArrowDown: step visible or unread channels.
      const isUnreadStep = matchesShortcut(event, SHORTCUTS.channelStepUnread)
      if (isUnreadStep || matchesShortcut(event, SHORTCUTS.channelStep)) {
        const currentHeadingId = selectDockedHeadingId(useChatWindowsStore.getState())
        if (!currentHeadingId) return
        if (!padOverlays.canRun('channel-step')) return
        if (isEditableShortcutTarget(event.target, { allowContentEditable: isEmptyComposerHost })) {
          return
        }

        const editor = useStore.getState().settings.editor.instance
        if (!editor || editor.isDestroyed) return

        const chat = useChatStore.getState()
        const workspaceId = selectDocumentId(useStore.getState())
        const direction: 1 | -1 = event.key === 'ArrowDown' ? 1 : -1

        const nextId = isUnreadStep
          ? findNextUnreadChannelId(
              editor.state.doc,
              workspaceId,
              currentHeadingId,
              direction,
              chat
            )
          : stepChannelId(getVisibleChannelIds(editor, workspaceId), currentHeadingId, direction)

        if (!nextId || nextId === currentHeadingId) return

        const fromComposer =
          event.target instanceof Element && Boolean(event.target.closest('[data-chatroom-editor]'))
        const fromTocRow = isWithinTocRowOrHeader(event.target)

        event.preventDefault()
        headingChat.open({
          kind: 'heading',
          headingId: nextId,
          focusComposer: fromComposer,
          unfoldAncestors: isUnreadStep,
          syncUrl: 'replace'
        })

        if (fromTocRow) {
          cancelFocusRaf()
          focusRaf = window.requestAnimationFrame(() => {
            focusRaf = null
            if (selectDockedHeadingId(useChatWindowsStore.getState()) !== nextId) return
            tocFocusTarget(nextId, { isHeader: nextId === workspaceId })?.focus({
              preventScroll: true
            })
          })
        }
      }
    }

    const unsubscribeWindows = useChatWindowsStore.subscribe((state, prev) => {
      if (state.docked?.headingId !== prev.docked?.headingId) cancelFocusRaf()
    })

    window.addEventListener('keydown', onKeyDownCapture, true)
    return () => {
      unsubscribeWindows()
      cancelFocusRaf()
      window.removeEventListener('keydown', onKeyDownCapture, true)
    }
  }, [])
}
