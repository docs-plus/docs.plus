import { MEDIA_INSERT_REGISTRY } from '@components/TipTap/mediaPopovers/mediaInsert'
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
import { useHeadingUnreadCount } from '@hooks/useUnreadCount'
import { Icons } from '@icons'
import { useChatStore } from '@stores'
import { formatCappedCount } from '@utils/formatCappedCount'
import { twMerge } from '@utils/twMerge'
import { type RefObject, useLayoutEffect, useRef, useState } from 'react'

import { TOC_CLASSES } from '../tocClasses'
import {
  buildSectionPreview,
  type PreviewMedia,
  type SectionPreview
} from '../utils/sectionPreviewClone'
import type { RailPreviewApi } from './useRailPreview'

/** Shows cloned DOM. `inert` keeps cloned links and controls out of reach; the card names the heading. */
function CloneHost({
  node,
  fallback,
  className
}: {
  node: HTMLElement | null
  fallback?: string
  className: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const host = ref.current
    if (!host) return
    if (node) host.replaceChildren(node)
    else host.textContent = fallback ?? ''
    return () => host.replaceChildren()
  }, [fallback, node])
  return <div ref={ref} inert aria-hidden className={className} />
}

function MediaWell({ media }: { media: PreviewMedia }) {
  if (media.kind === 'image') {
    return <CloneHost node={media.el} className="bg-base-200 h-24 w-full overflow-hidden" />
  }
  const { Icon } = MEDIA_INSERT_REGISTRY[media.type ?? 'video']
  return (
    <div
      aria-hidden
      data-toc-preview-tile={media.type ?? ''}
      className="bg-base-200 text-base-content/50 flex h-24 w-full items-center justify-center">
      <Icon size={24} />
    </div>
  )
}

function PreviewChatAction({
  headingId,
  label,
  actionRef,
  onClick
}: {
  headingId: string
  label: string
  actionRef: RefObject<HTMLButtonElement | null>
  onClick: RailPreviewApi['openChat']
}) {
  const unreadCount = useHeadingUnreadCount(headingId)
  // Never the ancestor-mapped chat tick: only this exact heading's open room counts.
  const isActive = useChatStore(
    (s) => s.chatRoom.headingId === headingId && s.chatRoom.paneMode !== 'closed'
  )

  return (
    <button
      ref={actionRef}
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
          className={twMerge(isActive && TOC_CLASSES.chatIconActive)}
        />
      )}
    </button>
  )
}

export function TocSectionPreview({
  headingId,
  label,
  sectionEdited = false,
  referenceEl,
  api,
  cardRef,
  actionRef
}: {
  headingId: string | null
  label: string
  sectionEdited?: boolean
  referenceEl: HTMLElement | null
  api: RailPreviewApi
  cardRef: RefObject<HTMLElement | null>
  actionRef: RefObject<HTMLButtonElement | null>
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

  return (
    <FloatingPortal>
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
            <CloneHost
              node={preview?.heading ?? null}
              fallback={label}
              className="tiptap ProseMirror text-base-content [&_a]:text-primary [&_:is(h1,h2,h3,h4,h5,h6)]:text-base-content! line-clamp-2 min-w-0 flex-1 text-sm leading-snug font-semibold [overflow-wrap:anywhere] [&_:is(h1,h2,h3,h4,h5,h6)]:m-0! [&_:is(h1,h2,h3,h4,h5,h6)]:pr-0! [&_:is(h1,h2,h3,h4,h5,h6)]:text-sm! [&_:is(h1,h2,h3,h4,h5,h6)]:leading-snug! [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold!"
            />
            <PreviewChatAction
              headingId={headingId}
              label={label}
              actionRef={actionRef}
              onClick={api.openChat}
            />
          </div>
          {sectionEdited && (
            <div
              data-toc-preview-edited=""
              className="flex items-center gap-1.5 text-xs font-medium text-[var(--success-ink)]">
              <span className="bg-success size-1.5 shrink-0 rounded-full" aria-hidden="true" />
              <span>Section edited</span>
            </div>
          )}
          {preview?.body && (
            <CloneHost
              node={preview.body}
              className="tiptap ProseMirror text-base-content/70 [&_a]:text-primary line-clamp-3 min-h-0 text-xs leading-relaxed [overflow-wrap:anywhere] [&_:is(h1,h2,h3,h4,h5,h6)]:m-0! [&_:is(h1,h2,h3,h4,h5,h6)]:pr-0! [&_:is(h1,h2,h3,h4,h5,h6)]:text-sm! [&_:is(h1,h2,h3,h4,h5,h6)]:leading-snug! [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold! [&_hr]:hidden [&_ol]:my-0.5 [&_p]:my-0! [&_pre]:p-1.5 [&_pre]:text-[10px] [&_ul]:my-0.5"
            />
          )}
        </div>
        {preview?.media && <MediaWell media={preview.media} />}
      </div>
    </FloatingPortal>
  )
}
