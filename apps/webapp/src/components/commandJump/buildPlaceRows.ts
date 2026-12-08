import { selectPadOwnsKeyboard } from '@components/chatroom/utils/selectPadOwnsKeyboard'
import type { TabType } from '@components/settings/types'
import { NEW_PAD_LINK } from '@components/TipTap/hyperlinkPopovers/internalDocumentLink'
import { headingLabel } from '@components/TipTap/placeholders'
import { filterOpenRequest } from '@components/TipTap/toolbar/desktop/popoverOpenRequest'
import { tocActions } from '@components/toc/hooks/tocActions'
import { outlineOf } from '@components/toc/utils/outline'
import { openOverlayHash } from '@hooks/useHashOverlay'
import { Icons } from '@icons'
import { desktopPadGeometryActions, useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import {
  selectDocumentId,
  useChatStore,
  useFloatingWindowsStore,
  useSheetStore,
  useStore
} from '@stores'
import type { Editor } from '@tiptap/core'
import { arriveAtHeading, revealHeadingAncestors } from '@utils/arriveAtHeading'
import { resolveHeadingUnreadCount } from '@utils/unreadDisplay'
import type { IconType } from 'react-icons'

export type CommandJumpSurface = 'home' | 'pad'

export type PlaceRow = {
  id: string
  label: string
  icon: IconType
  keywords?: readonly string[]
  run: () => void
}

export type HeadingJumpRow = {
  id: string
  label: string
  icon: IconType
  unreadCount: number
  keywords?: readonly string[]
  run: () => void
}

export type HeadingJumpGroup = {
  label: 'Channels' | 'Headings'
  rows: HeadingJumpRow[]
}

type PlaceContext = {
  surface: CommandJumpSurface
  signedIn: boolean
  isHistory: boolean
  isMobile: boolean
  editor: Editor | null
  navigate: (path: string) => void
}

const settingsRow = (id: string, label: string, icon: IconType, tab?: TabType): PlaceRow => ({
  id,
  label,
  icon,
  run: () => openOverlayHash('settings', tab)
})

/**
 * Builds the zero-RPC `Channels` (chat open) or `Headings` (chat closed) group for `CommandJump`
 * from cached `outlineOf(doc)` paired with live unread counts.
 */
export function buildHeadingRows(ctx: PlaceContext): HeadingJumpGroup {
  const livePad = ctx.surface === 'pad' && !ctx.isHistory
  const editor = livePad && ctx.editor && !ctx.editor.isDestroyed ? ctx.editor : null
  const chat = useChatStore.getState()
  const isChatOpen = Boolean(chat.chatRoom.headingId)
  const label: 'Channels' | 'Headings' = isChatOpen ? 'Channels' : 'Headings'

  if (!editor) return { label, rows: [] }

  const state = useStore.getState()
  const workspaceId = selectDocumentId(state)
  const docTitle = state.settings.metadata?.title?.trim() || 'Document chat'
  const isFullChat = !ctx.isMobile && useDesktopPadGeometry.getState().effectiveLayout === 'full'

  const rows: HeadingJumpRow[] = []

  if (workspaceId) {
    rows.push({
      id: workspaceId,
      label: isChatOpen ? `${docTitle} — Document chat` : docTitle,
      icon: Icons.messagesSquare,
      unreadCount: resolveHeadingUnreadCount(workspaceId, chat),
      keywords: ['document chat', 'general', 'workspace'],
      run: () => {
        if (isFullChat) {
          headingChat.open({
            kind: 'heading',
            headingId: workspaceId,
            focusComposer: true,
            unfoldAncestors: false,
            syncUrl: 'replace'
          })
          return
        }
        tocActions.navigateToDocTitle({ openChat: isChatOpen && !ctx.isMobile })
      }
    })
  }

  for (const node of outlineOf(editor.state.doc)) {
    if (!node.id || node.id === workspaceId) continue
    const title = headingLabel({ text: node.text, level: node.level })
    rows.push({
      id: node.id,
      label: title,
      icon: isChatOpen ? Icons.chatroom : Icons.fileText,
      unreadCount: resolveHeadingUnreadCount(node.id, chat),
      run: () => {
        if (isFullChat) {
          headingChat.open({
            kind: 'heading',
            headingId: node.id,
            focusComposer: true,
            unfoldAncestors: true,
            syncUrl: 'replace'
          })
          return
        }
        if (isChatOpen && !ctx.isMobile) {
          revealHeadingAncestors(node.id)
          tocActions.navigateToHeading(node.id, { openChat: true })
          return
        }
        arriveAtHeading(node.id)
      }
    })
  }

  return { label, rows }
}

/**
 * Place rows for the route, in the #254 order. Read once per open, because the Filter
 * request and the chat pane state are not reactive. The history view mounts no pad
 * title, so no hash reader runs there and only the route rows stay.
 */
export function buildPlaceRows(ctx: PlaceContext): PlaceRow[] {
  const rows: PlaceRow[] = []
  const livePad = ctx.surface === 'pad' && !ctx.isHistory
  const editor = livePad && ctx.editor && !ctx.editor.isDestroyed ? ctx.editor : null
  const hasSettings = ctx.signedIn && (ctx.surface === 'home' || livePad)

  if (livePad && !ctx.isMobile) {
    const { effectiveLayout, canDockRight, inspectorOpen, editorWidth } =
      useDesktopPadGeometry.getState()
    const isFullChat = effectiveLayout === 'full'
    const floatingRooms = useFloatingWindowsStore.getState().floating

    // Pin active and collapsed floating tray rooms at the top of CommandJump.
    for (const win of floatingRooms) {
      const title =
        win.headingPath.at(-1)?.text?.trim() ||
        (win.headingId === selectDocumentId(useStore.getState()) ? 'Document chat' : 'Section chat')
      rows.push({
        id: `tray-room-${win.headingId}`,
        label: `Active in tray: ${title} (${win.shaded ? 'Collapsed' : 'Open'})`,
        icon: Icons.chatroom,
        keywords: ['tray', 'floating', 'chat', win.shaded ? 'collapsed' : 'open', title],
        run: () => {
          useFloatingWindowsStore.getState().shadeFloating(win.id, false, editorWidth)
          useFloatingWindowsStore.getState().focusFloating(win.id)
        }
      })
    }

    if (isFullChat) {
      rows.push(
        {
          id: 'chat-back-to-doc',
          label: 'Back to document',
          icon: Icons.minimize2,
          keywords: ['exit', 'full', 'chat', 'dock', 'doc'],
          run: () => headingChat.setLayout('reveal-document')
        },
        {
          id: 'chat-pop-out-floating',
          label: 'Pop out as floating chat',
          icon: Icons.chatroom,
          keywords: ['pop out', 'float', 'floating', 'window', 'tray'],
          run: () => headingChat.popOutToFloating()
        },
        {
          id: 'chat-toggle-details',
          label: inspectorOpen ? 'Hide channel details' : 'Toggle channel details',
          icon: Icons.panelRight,
          keywords: ['details', 'inspector', 'section', 'people', 'media', 'sidebar'],
          run: () => desktopPadGeometryActions.toggleInspector()
        }
      )
    } else {
      rows.push({
        id: 'chat-full-mode',
        label: 'Full chat mode',
        icon: Icons.maximize2,
        keywords: ['chat', 'channels', 'expand', 'fullscreen', 'slack'],
        run: () => headingChat.setLayout('full', { openIfClosed: true })
      })
      if (effectiveLayout !== 'closed') {
        rows.push({
          id: 'chat-pop-out-floating',
          label: 'Pop out as floating chat',
          icon: Icons.chatroom,
          keywords: ['pop out', 'float', 'floating', 'window', 'tray'],
          run: () => headingChat.popOutToFloating()
        })
      }
    }

    if (canDockRight && effectiveLayout !== 'right') {
      rows.push({
        id: 'chat-dock-right',
        label: 'Dock chat right',
        icon: Icons.panelRight,
        keywords: ['chat', 'side', 'split', 'right'],
        run: () => headingChat.setLayout('right', { openIfClosed: true })
      })
    }

    if (effectiveLayout !== 'bottom') {
      rows.push({
        id: 'chat-dock-bottom',
        label: 'Dock chat bottom',
        icon: Icons.panelBottom,
        keywords: ['chat', 'bottom', 'dock'],
        run: () => headingChat.setLayout('bottom', { openIfClosed: true })
      })
    }
  }

  if (livePad) {
    rows.push({
      id: 'history',
      label: 'History',
      icon: Icons.history,
      run: () => (window.location.hash = 'history')
    })
  }

  if (hasSettings) {
    rows.push(
      settingsRow('documents', 'Documents', Icons.documents, 'documents'),
      settingsRow('profile', 'Profile', Icons.user, 'profile'),
      settingsRow('appearance', 'Appearance', Icons.sun, 'appearance'),
      settingsRow('security', 'Security', Icons.lock, 'security'),
      settingsRow('settings', 'Settings', Icons.settings)
    )
  }

  if (editor && (ctx.isMobile || filterOpenRequest.canRequest())) {
    rows.push({
      id: 'filter',
      label: 'Filter',
      icon: Icons.filter,
      run: () => {
        if (ctx.isMobile) useSheetStore.getState().openSheet('filters')
        else
          headingChat.setLayout('reveal-document', {
            afterReveal: () => filterOpenRequest.request()
          })
      }
    })
  }

  // The phone find bar yields to an open chat pane, so it would close at once.
  // On desktop, keep "Find in document" available in Full Chat to step down & open Find.
  if (editor && (!ctx.isMobile || selectPadOwnsKeyboard(useChatStore.getState()))) {
    rows.push({
      id: 'find',
      label: 'Find in document',
      icon: Icons.search,
      run: () => {
        if (ctx.isMobile) editor.commands.openCaretFind()
        else
          headingChat.setLayout('reveal-document', {
            afterReveal: () => editor.commands.openCaretFind()
          })
      }
    })
  }

  if (livePad && ctx.signedIn) {
    rows.push({
      id: 'notifications',
      label: 'Notifications',
      icon: Icons.notifications,
      run: () => openOverlayHash('notifications')
    })
  }

  rows.push(
    {
      id: 'new',
      label: NEW_PAD_LINK.label,
      icon: NEW_PAD_LINK.icon,
      run: () => ctx.navigate('/new')
    },
    { id: 'demo', label: 'Demo', icon: Icons.fileOpen, run: () => ctx.navigate('/demo') },
    {
      id: 'mcp',
      label: 'Connect AI app (MCP)',
      icon: Icons.plug,
      keywords: ['claude', 'chatgpt', 'cursor', 'codex', 'agent', 'llm'],
      run: () => ctx.navigate('/mcp')
    }
  )

  return rows
}
