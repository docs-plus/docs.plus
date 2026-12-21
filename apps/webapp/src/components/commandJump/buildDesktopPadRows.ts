import { Icons } from '@icons'
import { desktopPadGeometryActions, useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { selectDockedHeadingId, useChatWindowsStore } from '@stores'
import { SHORTCUTS } from '@utils/shortcuts'
import type { IconType } from 'react-icons'

import type { PlaceCategory, PlaceRow } from './types'

export const makePlaceRow = (
  category: PlaceCategory,
  id: string,
  label: string,
  icon: IconType,
  keywords: readonly string[],
  run: () => void,
  extra?: Partial<PlaceRow>
): PlaceRow => ({ id, label, icon, category, keywords, run, ...extra })

const row = makePlaceRow

/**
 * Desktop-only pad layout, chat dock, floating tray, and TOC rail rows for Command Jump.
 * Never captures a TipTap `Editor` instance inside any `run()` closure (#781).
 */
export function buildDesktopPadRows(docId: string | undefined): PlaceRow[] {
  const rows: PlaceRow[] = []
  const { effectiveLayout, canDockRight, inspectorOpen, effectiveTocIsRail } =
    useDesktopPadGeometry.getState()
  const isFullChat = effectiveLayout === 'full'
  const isChatOpen = Boolean(selectDockedHeadingId(useChatWindowsStore.getState()))

  for (const win of useChatWindowsStore.getState().floating) {
    const title =
      win.headingPath.at(-1)?.text?.trim() ||
      (win.headingId === docId ? 'Document chat' : 'Section chat')
    const stateLabel = win.shaded ? 'Collapsed' : 'Open'
    rows.push(
      row(
        'place',
        `tray-room-${win.headingId}`,
        `Active in tray: ${title} (${stateLabel})`,
        Icons.chatroom,
        ['tray', 'floating', 'chat', stateLabel.toLowerCase(), title],
        () => {
          const liveWidth = useDesktopPadGeometry.getState().editorWidth
          useChatWindowsStore.getState().shadeFloating(win.id, false, liveWidth)
          useChatWindowsStore.getState().focusFloating(win.id)
        }
      )
    )
  }

  rows.push(
    row(
      'command',
      'chat-toggle',
      isChatOpen ? 'Close chat' : 'Toggle chat',
      Icons.chatroom,
      ['chat', 'toggle', 'open', 'close', 'comments', 'discussion'],
      () => {
        if (selectDockedHeadingId(useChatWindowsStore.getState())) headingChat.close('interactive')
        else headingChat.open({ kind: 'heading', layout: 'preferred', focusComposer: true })
      },
      { shortcut: SHORTCUTS.chatToggle }
    )
  )

  if (isFullChat) {
    rows.push(
      row(
        'command',
        'chat-back-to-doc',
        'Back to document',
        Icons.minimize2,
        ['exit', 'full', 'chat', 'dock', 'doc'],
        () => headingChat.setLayout('reveal-document'),
        { shortcut: SHORTCUTS.chatFull }
      ),
      row(
        'command',
        'chat-toggle-details',
        inspectorOpen ? 'Hide channel details' : 'Toggle channel details',
        Icons.panelRight,
        ['details', 'inspector', 'section', 'people', 'media', 'sidebar'],
        () => desktopPadGeometryActions.toggleInspector(),
        { shortcut: SHORTCUTS.chatDetails }
      )
    )
  } else {
    rows.push(
      row(
        'command',
        'chat-full-mode',
        'Full chat mode',
        Icons.maximize2,
        ['chat', 'channels', 'expand', 'fullscreen', 'slack'],
        () => headingChat.setLayout('full', { openIfClosed: true }),
        { shortcut: SHORTCUTS.chatFull }
      )
    )
  }

  if (effectiveLayout !== 'closed') {
    rows.push(
      row(
        'command',
        'chat-pop-out-floating',
        'Pop out as floating chat',
        Icons.floatingWindow,
        ['pop out', 'float', 'floating', 'window', 'tray'],
        () => headingChat.popOutToFloating()
      )
    )
  }

  if (canDockRight && effectiveLayout !== 'right') {
    rows.push(
      row(
        'command',
        'chat-dock-right',
        'Dock chat right',
        Icons.panelRight,
        ['chat', 'side', 'split', 'right'],
        () => headingChat.setLayout('right', { openIfClosed: true })
      )
    )
  }

  if (effectiveLayout !== 'bottom') {
    rows.push(
      row(
        'command',
        'chat-dock-bottom',
        'Dock chat bottom',
        Icons.panelBottom,
        ['chat', 'bottom', 'dock'],
        () => headingChat.setLayout('bottom', { openIfClosed: true })
      )
    )
  }

  rows.push(
    row(
      'command',
      'toc-toggle-rail',
      effectiveTocIsRail ? 'Show wide TOC' : 'Collapse TOC to tick rail',
      Icons.tableOfContents,
      ['toc', 'table of contents', 'sidebar', 'rail', 'tick', 'collapse', 'expand'],
      () => desktopPadGeometryActions.toggleTocRail()
    )
  )

  return rows
}
