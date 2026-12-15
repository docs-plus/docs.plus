import {
  ContextMenuDivider,
  ContextMenuRow,
  type ContextMenuRowVariant,
  MenuItem,
  useContextMenuContext
} from '@components/ui/ContextMenu'
import { Icons } from '@icons'
import { channelUnread, useChannelUnread } from '@services/channelUnread'
import { selectDesktopEditorEditable } from '@services/desktopReadingMode'
import { headingChat } from '@services/headingChat'
import { useSectionChanges } from '@services/sectionChanges'
import {
  armCompareSection,
  selectDocumentId,
  useAuthStore,
  useChatWindowsStore,
  useStore
} from '@stores'
import { selectCallerUserId } from '@utils/documentAccessPolicy'
import { arriveAtHeading } from '@utils/padHeadingNavigation'
import { Fragment, type ReactNode } from 'react'
import type { IconType } from 'react-icons'

import { canDeleteSection, tocActions } from './hooks'
import { useTocSurface } from './TocSurfaceContext'
import { findHeadingText } from './utils/findHeadingText'

interface TocContextMenuProps {
  headingId: string | null
  isOpen: boolean
  isWorkspaceRoot?: boolean
  hasChildren?: boolean
}

type TocMenuGroup = 'interact' | 'reference' | 'danger'

interface MenuEntry {
  key: string
  group: TocMenuGroup
  title: string
  icon: IconType
  variant?: ContextMenuRowVariant
  disabled?: boolean
  trailing?: ReactNode
  srSuffix?: string
  onClick: () => void
}

function shouldSeparateGroups(
  prevGroup: TocMenuGroup,
  nextGroup: TocMenuGroup,
  groupCounts: Record<TocMenuGroup, number>
): boolean {
  if (prevGroup === nextGroup) return false
  // Destructive actions always sit isolated behind a hairline; non-danger groups only
  // separate when both adjacent clusters hold >= 2 items (prevents 1-item noise groups).
  if (nextGroup === 'danger') return true
  return groupCounts[prevGroup] >= 2 && groupCounts[nextGroup] >= 2
}

function TocContextMenuBody({
  headingId,
  isOpen,
  isWorkspaceRoot = false,
  hasChildren = true
}: Omit<TocContextMenuProps, 'headingId'> & { headingId: string }) {
  const { setIsOpen } = useContextMenuContext()
  const { isFullChat, onToggle } = useTocSurface()
  const editor = useStore((s) => s.settings.editor.instance)
  const profileId = useAuthStore(selectCallerUserId)
  const canEdit = useStore((s) => selectDesktopEditorEditable(s.settings, profileId))
  const isChatOpen = useChatWindowsStore(
    (s) => s.docked?.headingId === headingId && s.mobilePaneMode !== 'closed'
  )
  const hasSectionChange = useSectionChanges(
    (s) => !isWorkspaceRoot && s.changedTocIds.has(headingId)
  )
  const { unreadCount } = useChannelUnread({
    headingId: isFullChat && profileId ? headingId : ''
  })

  const closeMenu = () => setIsOpen(false)

  const liveHeadingText = findHeadingText(editor, headingId)

  // Omit "Fold" when editor is absent/destroyed or an open heading has 0 body blocks; keep "Unfold".
  const canFold = Boolean(
    editor && !editor.isDestroyed && (!isOpen || editor.can().toggleFold(headingId))
  )
  const canDelete = !isFullChat && canEdit && canDeleteSection(editor, headingId)

  const foldItem: MenuEntry = {
    key: 'fold',
    group: 'interact',
    title: isOpen ? 'Fold' : 'Unfold',
    icon: isOpen ? Icons.collapseSection : Icons.expandSection,
    onClick: () => onToggle(headingId)
  }

  const sectionHistoryItem: MenuEntry = {
    key: 'section-history',
    group: 'reference',
    title: 'Section history',
    icon: Icons.history,
    trailing: hasSectionChange ? (
      <span className="bg-info size-1.5 rounded-full" aria-hidden />
    ) : undefined,
    srSuffix: hasSectionChange ? ', changed since you left' : undefined,
    onClick: () => {
      const state = useStore.getState()
      void armCompareSection({
        tocId: headingId,
        headingText: findHeadingText(state.settings.editor.instance, headingId),
        documentId: selectDocumentId(state),
        ...(isFullChat ? { returnToHeadingChat: true } : {})
      })
    }
  }

  const entries: MenuEntry[] = isFullChat
    ? [
        ...(profileId && unreadCount > 0
          ? [
              {
                key: 'mark-read',
                group: 'interact' as const,
                title: 'Mark as read',
                icon: Icons.checkDouble,
                onClick: () => void channelUnread.markAsRead(headingId)
              }
            ]
          : []),
        {
          key: 'view-in-doc',
          group: 'interact',
          title: 'View in document',
          icon: Icons.fileText,
          onClick: () =>
            headingChat.setLayout('reveal-document', {
              focusMain: 'always',
              afterReveal: () => {
                if (isWorkspaceRoot) tocActions.navigateToDocTitle({ openChat: false })
                else arriveAtHeading(headingId)
              }
            })
        },
        ...(!isWorkspaceRoot && hasChildren && canFold ? [foldItem] : []),
        {
          key: 'copy-chat-link',
          group: 'reference',
          title: 'Copy chat link',
          icon: Icons.link,
          onClick: () => void tocActions.copyLink(headingId, 'chat')
        },
        ...(!isWorkspaceRoot ? [sectionHistoryItem] : [])
      ]
    : [
        {
          key: 'chat',
          group: 'interact',
          title: isChatOpen ? 'Close chat' : 'Open chat',
          icon: Icons.chatroom,
          onClick: () =>
            headingChat.open({ kind: 'heading', headingId, toggle: true, scrollToHeading: true })
        },
        ...(canFold ? [foldItem] : []),
        {
          key: 'focus-section',
          group: 'interact',
          title: 'Focus section',
          icon: Icons.focusSection,
          disabled: !liveHeadingText,
          onClick: () => tocActions.focusSection(headingId)
        },
        {
          key: 'copy-link',
          group: 'reference',
          title: 'Copy link',
          icon: Icons.link,
          onClick: () => void tocActions.copyLink(headingId, 'heading')
        },
        sectionHistoryItem,
        ...(canDelete
          ? [
              {
                key: 'delete-section',
                group: 'danger' as const,
                title: 'Delete section',
                icon: Icons.trash,
                variant: 'danger' as const,
                onClick: () => tocActions.deleteSection(headingId)
              }
            ]
          : [])
      ]

  const groupCounts: Record<TocMenuGroup, number> = { interact: 0, reference: 0, danger: 0 }
  for (const entry of entries) {
    groupCounts[entry.group] += 1
  }

  return (
    <>
      {entries.map((entry, idx) => {
        const showDivider =
          idx > 0 && shouldSeparateGroups(entries[idx - 1].group, entry.group, groupCounts)
        const Icon = entry.icon
        return (
          <Fragment key={entry.key}>
            {showDivider && <ContextMenuDivider />}
            <MenuItem
              disabled={entry.disabled}
              onClick={() => {
                if (entry.disabled) return
                entry.onClick()
                closeMenu()
              }}>
              <ContextMenuRow
                icon={<Icon size={16} className="stroke-[1.75]" aria-hidden />}
                variant={entry.variant}
                disabled={entry.disabled}
                trailing={entry.trailing}>
                {entry.title}
                {entry.srSuffix ? <span className="sr-only">{entry.srSuffix}</span> : null}
              </ContextMenuRow>
            </MenuItem>
          </Fragment>
        )
      })}
    </>
  )
}

export function TocContextMenu(props: TocContextMenuProps) {
  if (!props.headingId) return null
  return <TocContextMenuBody {...props} headingId={props.headingId} />
}
