import {
  findNextUnreadChannelId,
  getVisibleChannelIds,
  stepChannelId
} from '@components/toc/utils/channelNavigation'
import { desktopPadGeometryActions, useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { padOverlays } from '@services/padOverlays'
import { selectDocumentId, useChatStore, useFloatingWindowsStore, useStore } from '@stores'
import { isModCodeShortcut } from '@utils/platform'
import { useEffect } from 'react'

/**
 * Alt/Option+Arrow channel switcher guard: bail out on any native form control or
 * contenteditable surface (including `PadTitle`'s `DocTitle` and the pad editor),
 * allow-listing ONLY an empty chat composer `.ProseMirror`.
 */
function isEditableBlockingChannelStep(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (target.closest('input, textarea, select')) return true
  const editable = target.closest('[contenteditable="true"]')
  if (!editable) return false

  if (editable.closest('[data-chatroom-editor]')) {
    const composer = useChatStore.getState().chatRoom.editorInstance
    return !composer || composer.isDestroyed || !composer.isEmpty
  }

  return true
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
      if (isModCodeShortcut(event, 'Period', { shift: true })) {
        if (!padOverlays.canRun('chat-toggle')) return
        event.preventDefault()

        if (useChatStore.getState().chatRoom.headingId) {
          cancelFocusRaf()
          headingChat.close('interactive')
        } else {
          headingChat.open({ kind: 'heading', layout: 'preferred', focusComposer: true })
        }
        return
      }

      // 2. Mod + Shift + Enter (or NumpadEnter): capture ahead of TipTap HardBreak; toggle Full Chat Mode.
      if (
        isModCodeShortcut(event, 'Enter', { shift: true }) ||
        isModCodeShortcut(event, 'NumpadEnter', { shift: true })
      ) {
        if (!padOverlays.canRun('chat-layout')) return

        event.preventDefault()
        event.stopPropagation()

        const floatState = useFloatingWindowsStore.getState()
        const activeFloat =
          useDesktopPadGeometry.getState().effectiveLayout === 'closed'
            ? (floatState.floating.find((w) => w.id === floatState.activeWindowId && !w.shaded) ??
              floatState.floating.find((w) => !w.shaded))
            : null
        if (activeFloat) {
          headingChat.expandFloatToFullChat(activeFloat.headingId)
          return
        }

        headingChat.setLayout('toggle-full', { openIfClosed: true })
        return
      }

      // 2b. Mod + Shift + , (Comma): toggle Channel details in Full Chat Mode.
      if (isModCodeShortcut(event, 'Comma', { shift: true })) {
        if (useDesktopPadGeometry.getState().effectiveLayout !== 'full') return
        if (!padOverlays.canRun('chat-layout')) return

        event.preventDefault()
        event.stopPropagation()
        desktopPadGeometryActions.toggleInspector()
        return
      }

      // 3. Alt/Option (+ Shift) + ArrowUp/ArrowDown: step visible or unread channels.
      if (
        event.altKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        (event.key === 'ArrowUp' || event.key === 'ArrowDown')
      ) {
        const chat = useChatStore.getState()
        if (!chat.chatRoom.headingId) return
        if (!padOverlays.canRun('channel-step')) return
        if (isEditableBlockingChannelStep(event.target)) return

        const editor = useStore.getState().settings.editor.instance
        if (!editor || editor.isDestroyed) return

        const workspaceId = selectDocumentId(useStore.getState())
        const direction: 1 | -1 = event.key === 'ArrowDown' ? 1 : -1

        const nextId = event.shiftKey
          ? findNextUnreadChannelId(
              editor.state.doc,
              workspaceId,
              chat.chatRoom.headingId,
              direction,
              chat
            )
          : stepChannelId(
              getVisibleChannelIds(editor, workspaceId),
              chat.chatRoom.headingId,
              direction
            )

        if (!nextId || nextId === chat.chatRoom.headingId) return

        const fromComposer =
          event.target instanceof Element && Boolean(event.target.closest('[data-chatroom-editor]'))
        const fromTocRow =
          event.target instanceof Element &&
          Boolean(event.target.closest('.toc__row-link, .toc__header'))

        event.preventDefault()
        headingChat.open({
          kind: 'heading',
          headingId: nextId,
          focusComposer: fromComposer,
          unfoldAncestors: event.shiftKey,
          syncUrl: 'replace'
        })

        if (fromTocRow) {
          cancelFocusRaf()
          focusRaf = window.requestAnimationFrame(() => {
            focusRaf = null
            if (useChatStore.getState().chatRoom.headingId !== nextId) return
            const escaped =
              typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
                ? CSS.escape(nextId)
                : nextId
            const targetRow =
              nextId === workspaceId
                ? document.querySelector<HTMLElement>('.toc__header a, .toc__header button')
                : document.querySelector<HTMLElement>(`.toc__row-link[data-id="${escaped}"]`)
            targetRow?.focus({ preventScroll: true })
          })
        }
      }
    }

    const unsubscribeChat = useChatStore.subscribe((state, prev) => {
      if (state.chatRoom.headingId !== prev.chatRoom.headingId) cancelFocusRaf()
    })

    window.addEventListener('keydown', onKeyDownCapture, true)
    return () => {
      unsubscribeChat()
      cancelFocusRaf()
      window.removeEventListener('keydown', onKeyDownCapture, true)
    }
  }, [])
}
