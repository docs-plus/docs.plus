import { useChatroomContext } from '@components/chatroom/ChatroomContext'
import { useChatPaneMode } from '@components/chatroom/hooks/useChatPaneMode'
import { CHAT_PANE_SELECTOR } from '@components/chatroom/utils/chatPaneGeometry'
import { findHeadingText } from '@components/toc/utils/findHeadingText'
import Button from '@components/ui/Button'
import { sectionChanges, useSectionChanges } from '@services/sectionChanges'
import {
  armCompareSection,
  selectDocumentId,
  selectWindowById,
  useChatStore,
  useChatWindowsStore,
  useStore
} from '@stores'
import { trackEvent } from '@utils/analytics'
import { formatRelativeTime } from '@utils/formatTime'
import { twMerge } from '@utils/twMerge'
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'

/** Minimum mobile ChatPane height to display the line above `CHAT_PANE_FLOOR_PX = 160`. */
export const MOBILE_SECTION_CHANGE_MIN_PANE_HEIGHT_PX = 220

type WorkspaceScopedChannel = { workspace_id?: string | null } | null | undefined

/**
 * Duplicate-pad guard: show only when the channel row's `workspace_id` matches `documentId`
 * or no row exists yet. Missing `workspace_id` hides.
 */
export function passesDuplicateWorkspaceGuard(
  channels: ReadonlyMap<string, WorkspaceScopedChannel>,
  { channelId, headingId, documentId }: { channelId: string; headingId: string; documentId: string }
): boolean {
  const row = (channelId ? channels.get(channelId) : undefined) ?? channels.get(headingId)
  if (!row) return true
  return typeof row.workspace_id === 'string' && row.workspace_id === documentId
}

/** Opens History at a Section from Heading chat, popping phone pane markers before `#history`. */
export async function openSectionHistoryFromHeadingChat({
  documentId,
  tocId,
  since,
  headingText,
  variant
}: {
  documentId: string
  tocId: string
  since: string
  headingText?: string | null
  variant: 'desktop' | 'mobile'
}): Promise<void> {
  trackEvent('section_change_line_view', { surface: variant })
  await armCompareSection({
    documentId,
    tocId,
    headingText,
    since,
    returnToHeadingChat: true,
    fromMobileChat: variant === 'mobile'
  })
}

export interface SectionChangeLineProps {
  paneContainerRef?: RefObject<HTMLDivElement | null>
}

export function SectionChangeLine({ paneContainerRef }: SectionChangeLineProps) {
  const documentId = useStore(selectDocumentId)
  const { channelId, variant, isFeedReady, windowId, headingId } = useChatroomContext()
  const isMobile = variant === 'mobile'

  const hasComposerFocusRequest = useChatWindowsStore((s) => {
    const win = selectWindowById(s, windowId)
    return Boolean(headingId && win?.composerFocusRequest?.headingId === headingId)
  })

  const { hasOpenComment, hasPins, passesDuplicateGuard } = useChatStore(
    useShallow((s) => ({
      hasOpenComment: Boolean(
        (channelId && s.workspaceSettings.channels.get(channelId)?.commentMessageMemory) ||
        (headingId && s.workspaceSettings.channels.get(headingId)?.commentMessageMemory)
      ),
      hasPins: (s.pinnedMessages.get(channelId)?.size ?? 0) > 0,
      passesDuplicateGuard: Boolean(
        documentId &&
        headingId &&
        passesDuplicateWorkspaceGuard(s.channels, { channelId, headingId, documentId })
      )
    }))
  )
  const paneMode = useChatPaneMode()
  const { lastLeft, lastLeftStatus, isViewed, headingStatus } = useSectionChanges(
    useShallow((s) => ({
      lastLeft: s.lastLeft,
      lastLeftStatus: s.lastLeftStatus,
      isViewed: Boolean(headingId && s.viewedTocIds.has(headingId)),
      headingStatus: headingId ? s.headingStatusByTocId.get(headingId) : undefined
    }))
  )

  // Latch feed reveal once per open so late replies never pop in and shift the feed.
  const [missedForHeading, setMissedForHeading] = useState<string | null>(null)
  const revealedHeadingRef = useRef<string | undefined>(undefined)

  useLayoutEffect(() => {
    if (revealedHeadingRef.current !== headingId) {
      revealedHeadingRef.current = undefined
      setMissedForHeading((prev) => (prev === null ? prev : null))
    }
    if (isFeedReady && revealedHeadingRef.current !== headingId) {
      revealedHeadingRef.current = headingId
      if (!(headingStatus?.status === 'changed' && passesDuplicateGuard)) {
        setMissedForHeading(headingId ?? null)
      }
    }
  }, [headingId, isFeedReady, headingStatus?.status, passesDuplicateGuard])

  const missedReveal = Boolean(headingId && missedForHeading === headingId)
  const watchMobileCalm =
    isMobile && headingStatus?.status === 'changed' && !isViewed && !missedReveal

  // Phone-only calm observers: local `.chatPane` height (<220 px) + composer focus gate.
  const [isPaneTooShort, setIsPaneTooShort] = useState(false)
  const [isComposerFocused, setIsComposerFocused] = useState(false)

  useEffect(() => {
    if (!watchMobileCalm) {
      setIsPaneTooShort(false)
      setIsComposerFocused(false)
      return
    }

    const paneEl = paneContainerRef?.current?.closest<HTMLElement>(CHAT_PANE_SELECTOR) ?? null
    let observer: ResizeObserver | null = null
    if (paneEl && typeof ResizeObserver !== 'undefined') {
      const updateHeight = (height: number) => {
        if (height <= 0) return
        const tooShort = height < MOBILE_SECTION_CHANGE_MIN_PANE_HEIGHT_PX
        setIsPaneTooShort((prev) => (prev === tooShort ? prev : tooShort))
      }
      updateHeight(paneEl.getBoundingClientRect().height)
      observer = new ResizeObserver((entries) => {
        updateHeight(entries[0]?.contentRect.height ?? paneEl.getBoundingClientRect().height)
      })
      observer.observe(paneEl)
    }

    let disposed = false
    const syncFocused = (el: Element | null) => {
      if (disposed) return
      const focused = Boolean(el?.closest('.channel-composer, [data-chat-composer-surface]'))
      setIsComposerFocused((prev) => (prev === focused ? prev : focused))
    }
    const onFocusIn = (e: FocusEvent) => syncFocused(e.target instanceof Element ? e.target : null)
    const onFocusOut = (e: FocusEvent) => {
      if (e.relatedTarget instanceof Element) syncFocused(e.relatedTarget)
      else queueMicrotask(() => syncFocused(document.activeElement))
    }

    syncFocused(document.activeElement)
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('focusout', onFocusOut)
    return () => {
      disposed = true
      observer?.disconnect()
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', onFocusOut)
    }
  }, [watchMobileCalm, paneContainerRef])

  useEffect(() => {
    if (
      !headingId ||
      lastLeftStatus !== 'resolved' ||
      !lastLeft ||
      isViewed ||
      (isMobile && hasComposerFocusRequest)
    ) {
      return
    }
    sectionChanges.probeHeading(headingId)
  }, [headingId, lastLeftStatus, lastLeft, isViewed, isMobile, hasComposerFocusRequest])

  // Clear transient status only when no open (non-shaded) window still holds `headingId`
  // (preserves status across `#402` channel-resolve remounts and Dock <-> Float / Full handoffs).
  useEffect(() => {
    if (!headingId) return
    return () => {
      const st = useChatWindowsStore.getState()
      const stillOpen =
        st.docked?.headingId === headingId ||
        st.floating.some((w) => w.headingId === headingId && !w.shaded)
      if (!stillOpen) {
        sectionChanges.clearHeading(headingId)
      }
    }
  }, [headingId])

  const openingHeadingRef = useRef<string | null>(null)
  useEffect(() => {
    openingHeadingRef.current = null
  }, [headingId])

  const handleViewChanges = useCallback(() => {
    if (!documentId || !headingId || !headingStatus?.since) return
    if (openingHeadingRef.current === headingId) return
    openingHeadingRef.current = headingId
    const path = selectWindowById(useChatWindowsStore.getState(), windowId)?.headingPath ?? []
    const lastPathNode = path[path.length - 1]
    const pathHeadingText = lastPathNode?.id === headingId ? lastPathNode.text.trim() || null : null
    const liveEditor = useStore.getState().settings.editor.instance
    const headingText = pathHeadingText ?? findHeadingText(liveEditor, headingId)
    void openSectionHistoryFromHeadingChat({
      documentId,
      tocId: headingId,
      headingText,
      since: headingStatus.since,
      variant
    }).finally(() => {
      if (openingHeadingRef.current === headingId) {
        openingHeadingRef.current = null
      }
    })
  }, [documentId, headingId, headingStatus?.since, variant, windowId])

  const hiddenOnMobile =
    isMobile &&
    (isPaneTooShort ||
      isComposerFocused ||
      hasOpenComment ||
      hasComposerFocusRequest ||
      (paneMode === 'half' && hasPins))

  if (
    headingStatus?.status !== 'changed' ||
    missedReveal ||
    isViewed ||
    !passesDuplicateGuard ||
    hiddenOnMobile
  ) {
    return null
  }

  const relativeTime = headingStatus.changedAt ? formatRelativeTime(headingStatus.changedAt) : ''

  return (
    <Button
      variant="quiet"
      onClick={handleViewChanges}
      data-testid="section-change-line"
      className={twMerge(
        'group border-base-300 bg-base-100 hover:bg-base-200 text-base-content focus-visible:ring-primary my-0 flex w-full shrink-0 items-center rounded-none border-b px-3.5 text-left text-sm leading-5 font-normal no-underline group-data-[chat-layout=full]/chat:px-6 hover:no-underline focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset',
        isMobile ? 'min-h-11 py-2.5' : 'py-2'
      )}>
      <span className="flex w-full flex-wrap items-center justify-start gap-x-1.5 gap-y-0.5">
        <span>This section changed</span>
        {relativeTime && (
          <>
            <span className="text-base-content/50" aria-hidden="true">
              ·
            </span>
            <span className="text-base-content/60 whitespace-nowrap">{relativeTime}</span>
          </>
        )}
        <span className="text-base-content/50" aria-hidden="true">
          ·
        </span>
        <span className="font-semibold whitespace-nowrap text-[var(--primary-ink)] group-hover:underline">
          View changes
        </span>
      </span>
    </Button>
  )
}
