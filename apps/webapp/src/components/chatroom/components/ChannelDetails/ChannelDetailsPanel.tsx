import Button from '@components/ui/Button'
import { PanelTabBar, type PanelTabOption } from '@components/ui/PanelTabBar'
import { Icons } from '@icons'
import { desktopPadGeometryActions, useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { usePadOverlay } from '@services/overlayRegistry'
import { selectDocumentId, useChatWindowsStore, useStore } from '@stores'
import type { ChannelDetailsTab, FullChatInspectorMode } from '@utils/resolveDesktopPadGeometry'
import { twMerge } from '@utils/twMerge'
import { useCallback, useEffect, useId, useMemo, useRef } from 'react'

import { useOptionalChatroomContext } from '../../chatroomContextBase'
import { MediaDetailsTab, useChannelMediaSummary } from './MediaDetailsTab'
import { PeopleDetailsTab, useChannelPeopleGroups } from './PeopleDetailsTab'
import { SectionDetailsTab } from './SectionDetailsTab'

export const PAD_CHAT_DETAILS_ID = 'pad-chat-details'

type Props = {
  mode: Exclude<FullChatInspectorMode, 'closed'>
  width: number
  onClose: () => void
}

function restoreDetailsToggleFocus(): void {
  if (typeof document === 'undefined') return
  const toggle = document.querySelector<HTMLElement>('[data-chat-details-toggle]')
  toggle?.focus({ preventScroll: true })
}

export const ChannelDetailsPanel = ({ mode, width, onClose }: Props) => {
  const chatroomCtx = useOptionalChatroomContext()
  const storeChannelId = useChatWindowsStore((state) => state.docked?.channelId ?? '')
  const storeHeadingId = useChatWindowsStore((state) => state.docked?.headingId ?? '')
  const channelId = chatroomCtx?.channelId || storeChannelId
  const headingId = chatroomCtx?.headingId || storeHeadingId
  const workspaceId = useStore(selectDocumentId)
  const activeTab = useDesktopPadGeometry((g) => g.inspectorTab)
  const asideRef = useRef<HTMLElement>(null)
  const tabIdPrefix = useId()
  const panelId = `${tabIdPrefix}-panel`

  const isOverlay = mode === 'overlay'
  const isWorkspaceChat = Boolean(headingId && workspaceId && headingId === workspaceId)
  const sectionTabLabel = isWorkspaceChat ? 'Document' : 'Section'

  const peopleGroups = useChannelPeopleGroups(channelId, headingId)
  const mediaSummary = useChannelMediaSummary()

  const closeAndRestoreFocus = useCallback(() => {
    onClose()
    window.requestAnimationFrame(restoreDetailsToggleFocus)
  }, [onClose])

  // Overlay (< 1180px) joins overlayRegistry as a popover so 1st Escape dismisses it
  // ahead of Full Chat exit. Docked (>= 1180px) skips overlayRegistry and only intercepts
  // Escape when focus is inside `#pad-chat-details`.
  usePadOverlay(isOverlay, {
    layer: 'popover',
    dismissOnLayoutSwitch: true,
    dismiss: onClose
  })

  useEffect(() => {
    const onKeyDownCapture = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return

      if (isOverlay) {
        if (document.querySelector('dialog[open], [aria-modal="true"]')) return
        event.preventDefault()
        event.stopPropagation()
        closeAndRestoreFocus()
        return
      }

      if (asideRef.current && asideRef.current.contains(document.activeElement)) {
        event.preventDefault()
        event.stopPropagation()
        closeAndRestoreFocus()
      }
    }

    window.addEventListener('keydown', onKeyDownCapture, true)
    return () => window.removeEventListener('keydown', onKeyDownCapture, true)
  }, [closeAndRestoreFocus, isOverlay])

  const tabs = useMemo<readonly PanelTabOption<string>[]>(
    () => [
      { label: sectionTabLabel },
      { label: 'People', count: peopleGroups.totalCount },
      { label: 'Media', count: mediaSummary.totalCount }
    ],
    [mediaSummary.totalCount, peopleGroups.totalCount, sectionTabLabel]
  )

  const activeTabLabel =
    activeTab === 'section' ? sectionTabLabel : activeTab === 'people' ? 'People' : 'Media'

  const handleSelectTab = useCallback((label: string) => {
    const next: ChannelDetailsTab =
      label === 'People' ? 'people' : label === 'Media' ? 'media' : 'section'
    desktopPadGeometryActions.setInspectorTab(next)
  }, [])

  const activeTabIndex = activeTab === 'section' ? 0 : activeTab === 'people' ? 1 : 2

  return (
    <aside
      ref={asideRef}
      id={PAD_CHAT_DETAILS_ID}
      aria-label="Channel details"
      data-inspector-mode={mode}
      style={{ width }}
      className={twMerge(
        'border-base-300 flex min-h-0 flex-col border-l-[length:var(--border,1px)] border-solid',
        isOverlay
          ? 'bg-base-100 absolute top-12 right-0 bottom-0 z-[44] max-w-[calc(100%-16px)] shadow-[var(--shadow-overlay)] pointer-coarse:top-[52px]'
          : 'bg-base-200/50 relative z-[41] h-full shrink-0'
      )}>
      <div className="border-base-300 flex h-12 shrink-0 items-center justify-between border-b-[length:var(--border,1px)] border-solid px-4 pointer-coarse:h-[52px]">
        <h2 className="text-base-content text-sm font-semibold">Channel details</h2>
        <Button
          variant="ghost"
          shape="square"
          size="sm"
          startIcon={Icons.close}
          iconSize={16}
          aria-label="Close channel details"
          tooltip="Close channel details"
          onClick={closeAndRestoreFocus}
          className="text-base-content/70 hover:text-base-content hover:bg-base-300 rounded-field size-8 min-h-8 min-w-8 p-0 pointer-coarse:size-9 pointer-coarse:min-h-9 pointer-coarse:min-w-9"
        />
      </div>

      <PanelTabBar
        variant="underline"
        tabs={tabs}
        activeTab={activeTabLabel}
        onSelect={handleSelectTab}
        idPrefix={tabIdPrefix}
        panelId={panelId}
      />

      <div
        id={panelId}
        role="tabpanel"
        aria-labelledby={`${tabIdPrefix}-tab-${activeTabIndex}`}
        className="flex min-h-0 flex-1 flex-col">
        {activeTab === 'section' && <SectionDetailsTab />}
        {activeTab === 'people' && <PeopleDetailsTab groups={peopleGroups} />}
        {activeTab === 'media' && (
          <MediaDetailsTab
            summary={mediaSummary}
            onJump={isOverlay ? closeAndRestoreFocus : undefined}
          />
        )}
      </div>
    </aside>
  )
}
