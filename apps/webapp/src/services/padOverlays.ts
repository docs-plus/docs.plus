import { selectPadOwnsKeyboard } from '@components/chatroom/utils/selectPadOwnsKeyboard'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import {
  dismissTransient,
  hasLayer,
  type OverlayHandle,
  type OverlayLayer,
  register,
  usePadOverlay
} from '@services/overlayRegistry'
import { useChatStore, useSheetStore, useStore } from '@stores'

export { type OverlayHandle, type OverlayLayer, usePadOverlay }

export type PadActionScope =
  'chat-toggle' | 'chat-layout' | 'channel-step' | 'command-jump' | 'full-chat-exit' | 'pad-find'

function hasModal(): boolean {
  if (hasLayer('modal')) return true
  if (typeof document === 'undefined') return false
  // Narrow safety net evaluated only on matched shortcut/Escape keys when `modal` bucket is empty,
  // guarding any unregistered native `<dialog open>` or third-party `[aria-modal="true"]`.
  return document.querySelector('dialog[open], [aria-modal="true"]') !== null
}

function hasActiveComposerMemory(): boolean {
  const { chatRoom, workspaceSettings } = useChatStore.getState()
  // `useHandleEscKey` only runs inside a mounted `MessageComposer`; without an editor instance
  // (e.g. Can view, anonymous-view, join, or archive channels), stale memory cannot be cleared
  // by Escape and must not block `full-chat-exit`.
  if (!chatRoom.editorInstance) return false
  const { channelId, headingId } = chatRoom
  for (const key of [channelId, headingId]) {
    if (!key) continue
    const ch = workspaceSettings.channels.get(key)
    if (ch?.replyMessageMemory || ch?.editMessageMemory || ch?.commentMessageMemory) {
      return true
    }
  }
  return false
}

export const padOverlays = {
  /** Registers an open overlay; returns an idempotent unregister closure. */
  register,

  /** O(1) arbiter read (evaluated ONLY after shortcut key match — 0 work on typing). */
  canRun(scope: PadActionScope): boolean {
    switch (scope) {
      case 'chat-toggle':
        return !hasModal()
      case 'chat-layout':
      case 'channel-step':
        return !hasModal() && !hasLayer('menu', 'popover')
      case 'command-jump':
        return !hasModal() && !useSheetStore.getState().activeSheet
      case 'full-chat-exit':
        return !hasModal() && !hasLayer('menu', 'popover', 'passive') && !hasActiveComposerMemory()
      case 'pad-find': {
        if (hasModal()) return false
        if (useStore.getState().settings.editor.isMobile) {
          return selectPadOwnsKeyboard(useChatStore.getState())
        }
        return useDesktopPadGeometry.getState().effectiveLayout !== 'full'
      }
      default: {
        const _exhaustive: never = scope
        return _exhaustive
      }
    }
  },

  /**
   * Dismisses all registered `dismissOnLayoutSwitch` overlays and detached selection comment docks.
   * Never closes modals and never discards voice notes, drafts, uploads, or reply/edit/comment memory.
   */
  dismissTransient(): void {
    dismissTransient()
    if (typeof document !== 'undefined') {
      document.querySelectorAll('.ha-selection-comment-dock').forEach((el) => el.remove())
    }
  }
}
