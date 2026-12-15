import {
  SectionPreviewBody,
  SectionPreviewHeading,
  SectionPreviewMediaWell
} from '@components/toc/components/SectionPreviewParts'
import { popoverPanelClassName } from '@components/ui/Popover'
import UnreadBadge from '@components/ui/UnreadBadge'
import { useOverlayTransition } from '@components/ui/useOverlayTransition'
import {
  autoUpdate,
  flip,
  FloatingPortal,
  limitShift,
  offset,
  shift,
  useFloating,
  useMergeRefs
} from '@floating-ui/react'
import { Icons } from '@icons'
import { useChannelUnread } from '@services/channelUnread'
import { armCompareSection, useChatWindowsStore, useStore } from '@stores'
import { formatCappedCount } from '@utils/formatCappedCount'
import { twMerge } from '@utils/twMerge'
import { type MouseEvent, type RefObject, useLayoutEffect, useState } from 'react'

import { TOC_DOM } from '../tocDom'
import { findHeadingText } from '../utils/findHeadingText'
import { buildSectionPreview, type SectionPreview } from '../utils/sectionPreviewClone'
import type { RailPreviewApi } from './useRailPreview'

function PreviewChatAction({
  headingId,
  label,
  onClick
}: {
  headingId: string
  label: string
  onClick: RailPreviewApi['openChat']
}) {
  const { unreadCount } = useChannelUnread({ headingId })
  // Never the ancestor-mapped chat tick: only this exact heading's open room counts.
  const isActive = useChatWindowsStore(
    (s) => s.docked?.headingId === headingId && s.mobilePaneMode !== 'closed'
  )

  return (
    <button
      type="button"
      data-toc-rail-preview-chat=""
      // The name replaces the badge, so it carries the count a keyboard user would miss.
      aria-label={
        isActive
          ? 'Close chatroom'
          : unreadCount > 0
            ? `Open chatroom for ${label}, ${formatCappedCount(unreadCount)} unread`
            : `Open chatroom for ${label}`
      }
      className="btn btn-ghost btn-sm btn-square -mt-1.5 -mr-1.5 shrink-0"
      onClick={onClick}>
      {unreadCount > 0 ? (
        <UnreadBadge count={unreadCount} size="sm" variant="error" />
      ) : (
        <Icons.chatroom
          size={20}
          aria-hidden
          className={twMerge(isActive && TOC_DOM.chatIconActive)}
        />
      )}
    </button>
  )
}

export function TocSectionPreview({
  headingId,
  label,
  sectionEdited = false,
  fullRead = false,
  referenceEl,
  api,
  cardRef
}: {
  headingId: string | null
  label: string
  sectionEdited?: boolean
  fullRead?: boolean
  referenceEl: HTMLElement | null
  api: RailPreviewApi
  cardRef: RefObject<HTMLElement | null>
}) {
  const open = headingId != null && referenceEl != null
  const { refs, floatingStyles, context } = useFloating({
    placement: 'right',
    strategy: 'fixed',
    transform: false,
    open,
    middleware: [
      offset(6),
      flip({ padding: 8 }),
      shift({ padding: 8, limiter: limitShift({ offset: 16 }) })
    ],
    whileElementsMounted: autoUpdate
  })
  // closeMs 0: a scrub closes the old card at once, so it never lingers beside the next one.
  const { isMounted, styles: transitionStyles } = useOverlayTransition(context, { closeMs: 0 })
  const floatingRef = useMergeRefs([refs.setFloating, cardRef])
  const [previewState, setPreviewState] = useState<{
    headingId: string
    data: SectionPreview
  } | null>(null)

  useLayoutEffect(() => {
    refs.setReference(referenceEl)
  }, [referenceEl, refs])

  useLayoutEffect(() => {
    if (!isMounted || !headingId) {
      setPreviewState(null)
      return
    }
    const built = buildSectionPreview(headingId)
    setPreviewState(built ? { headingId, data: built } : null)
  }, [headingId, isMounted, label])

  if (!isMounted || !headingId) return null

  const preview = previewState?.headingId === headingId ? previewState.data : null

  const handleViewChanges = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.stopPropagation()
    api.dismiss()
    const liveEditor = useStore.getState().settings.editor.instance
    const headingText =
      liveEditor && !liveEditor.isDestroyed
        ? findHeadingText(liveEditor, headingId)
        : label.trim() || null
    void armCompareSection({ tocId: headingId, headingText })
  }

  return (
    // `useRailPreview` owns Tab order; FloatingPortal's default `preserveTabOrder` sets `tabindex="-1"` on focusout.
    <FloatingPortal preserveTabOrder={false}>
      <div
        ref={floatingRef}
        role="dialog"
        aria-label={label}
        data-toc-rail-preview={headingId}
        style={{ ...floatingStyles, ...transitionStyles }}
        className={twMerge(
          popoverPanelClassName,
          'w-80 max-w-[min(20rem,calc(100vw-3rem))] overflow-hidden p-0'
        )}
        onFocus={api.cardFocus}
        onBlur={api.cardBlur}
        onKeyDown={api.cardKeyDown}>
        <div className="flex flex-col gap-1 p-3">
          <div className="flex items-start gap-2">
            <SectionPreviewHeading
              node={preview?.heading ?? null}
              fallback={label}
              className="flex-1"
            />
            {!fullRead && (
              <PreviewChatAction headingId={headingId} label={label} onClick={api.openChat} />
            )}
          </div>
          {!fullRead && sectionEdited && (
            <button
              type="button"
              data-toc-preview-edited=""
              aria-label="Section edited, view changes"
              onClick={handleViewChanges}
              className="group rounded-field hover:bg-info/10 active:bg-info/15 focus-visible:outline-primary -mx-1.5 inline-flex max-w-[calc(100%+0.75rem)] cursor-pointer flex-wrap items-center gap-x-1.5 gap-y-0.5 self-start px-1.5 py-1 text-left text-xs font-medium text-[var(--info-ink)] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2">
              <span className="bg-info size-1.5 shrink-0 rounded-full" aria-hidden="true" />
              <span>Section edited</span>
              <span className="text-base-content/50" aria-hidden="true">
                ·
              </span>
              <span className="font-semibold whitespace-nowrap group-hover:underline group-focus-visible:underline">
                View changes
              </span>
            </button>
          )}
          {preview?.body && <SectionPreviewBody node={preview.body} />}
        </div>
        {preview?.media && <SectionPreviewMediaWell media={preview.media} />}
      </div>
    </FloatingPortal>
  )
}
