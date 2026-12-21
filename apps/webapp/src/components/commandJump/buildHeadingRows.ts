import { headingLabel } from '@components/TipTap/placeholders'
import { tocActions } from '@components/toc/hooks/tocActions'
import { outlineOf } from '@components/toc/utils/outline'
import { Icons } from '@icons'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { exitFullReadMode } from '@services/desktopReadingMode'
import { headingChat } from '@services/headingChat'
import {
  selectDockedHeadingId,
  selectDocumentId,
  useChatStore,
  useChatWindowsStore,
  useStore
} from '@stores'
import type { TocOutlineNode } from '@types'
import { arriveAtHeading } from '@utils/padHeadingNavigation'
import { resolveHeadingUnreadCount } from '@utils/unreadDisplay'

import type { HeadingJumpGroup, HeadingJumpRow, PlaceContext } from './types'

function buildParentBreadcrumb(
  node: TocOutlineNode,
  byId: ReadonlyMap<string, TocOutlineNode>
): string | undefined {
  const trail: string[] = []
  let parentId = node.parentId
  let guard = 0
  while (parentId && guard < 6) {
    guard += 1
    const parent = byId.get(parentId)
    if (!parent || parent.isTitle) break
    trail.push(headingLabel({ text: parent.text, level: parent.level }))
    parentId = parent.parentId
  }
  return trail.length > 0 ? trail.reverse().slice(-2).join(' › ') : undefined
}

function openChannel(headingId: string, unfoldAncestors: boolean): void {
  if (useStore.getState().settings.fullRead) {
    exitFullReadMode({ announce: false })
  }
  headingChat.open({
    kind: 'heading',
    headingId,
    focusComposer: true,
    unfoldAncestors,
    syncUrl: 'replace'
  })
}

/**
 * Builds the zero-RPC `Channels` (chat open) or `Headings` (chat closed) group for `CommandJump`
 * from cached `outlineOf(doc)` paired with live unread counts (floating unread rows first) and
 * parent heading breadcrumbs for nested headings.
 */
export function buildHeadingRows(ctx: PlaceContext): HeadingJumpGroup {
  // Destructure scalars and extract `doc` upfront so no returned closure ever captures `ctx` or `editor` (#781).
  const { surface, isHistory, isMobile, editor } = ctx
  const livePad = surface === 'pad' && !isHistory
  const doc = livePad && editor && !editor.isDestroyed ? editor.state.doc : null
  const state = useStore.getState()
  const isFullRead = !isMobile && Boolean(state.settings.fullRead)
  const chat = useChatStore.getState()
  const isChatOpen = !isFullRead && Boolean(selectDockedHeadingId(useChatWindowsStore.getState()))
  const label: 'Channels' | 'Headings' = isChatOpen ? 'Channels' : 'Headings'

  if (!doc) return { label, rows: [] }

  const workspaceId = selectDocumentId(state)
  const docTitle = state.settings.metadata?.title?.trim() || 'Document chat'
  const isFullChat =
    !isMobile && !isFullRead && useDesktopPadGeometry.getState().effectiveLayout === 'full'

  const rows: HeadingJumpRow[] = []

  if (workspaceId) {
    const openDocChannel = () => openChannel(workspaceId, false)
    rows.push({
      id: workspaceId,
      label: isChatOpen ? `${docTitle} — Document chat` : docTitle,
      icon: Icons.messagesSquare,
      unreadCount: resolveHeadingUnreadCount(workspaceId, chat),
      keywords: ['document chat', 'general', 'workspace'],
      openChannel: openDocChannel,
      run: () => {
        if (isFullChat) {
          openDocChannel()
          return
        }
        tocActions.navigateToDocTitle({ openChat: isChatOpen && !isMobile })
      }
    })
  }

  const tocNodes = outlineOf(doc)
  const byId = new Map<string, TocOutlineNode>()
  for (const node of tocNodes) byId.set(node.id, node)

  for (const node of tocNodes) {
    const headingId = node.id
    if (!headingId || headingId === workspaceId) continue
    const title = headingLabel({ text: node.text, level: node.level })
    const subtitle = buildParentBreadcrumb(node, byId)
    const openHeadingChannel = () => openChannel(headingId, true)

    rows.push({
      id: headingId,
      label: title,
      subtitle,
      icon: isChatOpen ? Icons.chatroom : Icons.heading,
      unreadCount: resolveHeadingUnreadCount(headingId, chat),
      keywords: subtitle ? [subtitle, `h${node.level}`] : [`h${node.level}`],
      openChannel: openHeadingChannel,
      run: () => {
        if (isFullChat) {
          openHeadingChannel()
          return
        }
        if (isChatOpen && !isMobile) {
          tocActions.navigateToHeading(headingId, { openChat: true })
          return
        }
        arriveAtHeading(headingId)
      }
    })
  }

  // Float unread channels/headings ahead of read items while preserving document order.
  const unreadRows = rows.filter((row) => row.unreadCount > 0)
  const readRows = rows.filter((row) => row.unreadCount === 0)

  return { label, rows: [...unreadRows, ...readRows] }
}
