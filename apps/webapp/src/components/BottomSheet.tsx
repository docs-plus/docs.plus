import { ChunkLoadFallback } from '@components/ChunkLoadFallback'
import { NotificationPanelSkeleton } from '@components/notificationPanel/components/NotificationPanelSkeleton'
import {
  FloatingFocusManager,
  useDismiss,
  useFloating,
  useInteractions,
  useRole
} from '@floating-ui/react'
import { useHistoryDismiss } from '@hooks/useHistoryDismiss'
import { type SheetData, type SheetDataMap, sheetTransitionHandlers, useSheetStore } from '@stores'
import { tabbablesIn } from '@utils/tabbables'
import { twMerge } from '@utils/twMerge'
import { useMotionValueEvent } from 'motion/react'
import dynamic from 'next/dynamic'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Sheet, SheetProps } from 'react-modal-sheet'

const SheetBodySkeleton = () => (
  <div className="flex flex-col gap-3 px-4 py-5" aria-hidden>
    <div className="skeleton h-5 w-36" />
    <div className="skeleton rounded-field h-11 w-full" />
    <div className="skeleton rounded-field h-11 w-full" />
    <div className="skeleton rounded-field h-11 w-3/4" />
  </div>
)

// Every sheet body loads lazily via `next/dynamic` + `ChunkLoadFallback` (`CLAUDE.md:196`)
// so editor, chat, emoji-mart, and sheet chunks stay out of `_app` and `/` first-load JS.
const NotificationPanel = dynamic(
  () => import('@components/notificationPanel/NotificationPanel').then((m) => m.NotificationPanel),
  {
    ssr: false,
    loading: (p) => (
      <ChunkLoadFallback {...p} skeleton={<NotificationPanelSkeleton variant="sheet" />} />
    )
  }
)

const FilterPanel = dynamic(() => import('@components/TipTap/toolbar/desktop/FilterPanel'), {
  ssr: false,
  loading: (p) => <ChunkLoadFallback {...p} skeleton={<SheetBodySkeleton />} />
})

const BookmarkPanel = dynamic(
  () => import('@components/bookmarkPanel').then((m) => m.BookmarkPanel),
  {
    ssr: false,
    loading: (p) => <ChunkLoadFallback {...p} skeleton={<SheetBodySkeleton />} />
  }
)

const DocumentActionsSheet = dynamic(
  () => import('@components/TipTap/pad-title-section/DocumentActionsSheet'),
  {
    ssr: false,
    loading: (p) => <ChunkLoadFallback {...p} skeleton={<SheetBodySkeleton />} />
  }
)

const DocumentSettingsPanel = dynamic(
  () => import('@components/TipTap/toolbar/desktop/DocumentSettingsPanel'),
  {
    ssr: false,
    loading: (p) => <ChunkLoadFallback {...p} skeleton={<SheetBodySkeleton />} />
  }
)

const ShareSheet = dynamic(
  () => import('@components/TipTap/pad-title-section/ShareSheet').then((m) => m.ShareSheet),
  {
    ssr: false,
    loading: (p) => <ChunkLoadFallback {...p} skeleton={<SheetBodySkeleton />} />
  }
)

const LinkPreviewSheet = dynamic(() => import('./TipTap/hyperlinkPopovers/LinkPreviewSheet'), {
  ssr: false,
  loading: (p) => <ChunkLoadFallback {...p} skeleton={<SheetBodySkeleton />} />
})

const LinkEditorSheet = dynamic(() => import('./TipTap/hyperlinkPopovers/LinkEditorSheet'), {
  ssr: false,
  loading: (p) => <ChunkLoadFallback {...p} skeleton={<SheetBodySkeleton />} />
})

const MediaControlsSheet = dynamic(() => import('./TipTap/mediaPopovers/MediaControlsSheet'), {
  ssr: false,
  loading: (p) => <ChunkLoadFallback {...p} skeleton={<SheetBodySkeleton />} />
})

const MediaInsertSheet = dynamic(() => import('./TipTap/mediaPopovers/MediaInsertSheet'), {
  ssr: false,
  loading: (p) => <ChunkLoadFallback {...p} skeleton={<SheetBodySkeleton />} />
})

const SlashMenuSheet = dynamic(() => import('./TipTap/slash/SlashMenuSheet'), {
  ssr: false,
  loading: (p) => <ChunkLoadFallback {...p} skeleton={<SheetBodySkeleton />} />
})

const BlockStyleSheet = dynamic(() => import('./TipTap/toolbar/mobile/BlockStyleSheet'), {
  ssr: false,
  loading: (p) => <ChunkLoadFallback {...p} skeleton={<SheetBodySkeleton />} />
})

const InsertSheet = dynamic(() => import('./TipTap/toolbar/mobile/InsertSheet'), {
  ssr: false,
  loading: (p) => <ChunkLoadFallback {...p} skeleton={<SheetBodySkeleton />} />
})

const CommandJumpSheet = dynamic(() => import('./commandJump/CommandJumpSheet'), {
  ssr: false,
  loading: (p) => <ChunkLoadFallback {...p} skeleton={<SheetBodySkeleton />} />
})

const HistoryCompareSheet = dynamic(
  () => import('@components/pages/history/mobile/HistoryCompareSheet'),
  {
    ssr: false,
    loading: (p) => <ChunkLoadFallback {...p} skeleton={<SheetBodySkeleton />} />
  }
)

const MessageReactionSheet = dynamic(
  () => import('@components/pages/document/components/chat/MessageReactionSheet'),
  {
    ssr: false,
    loading: (p) => <ChunkLoadFallback {...p} skeleton={<SheetBodySkeleton />} />
  }
)

const SignInSheet = dynamic(() => import('@components/auth/SignInSheet'), {
  ssr: false,
  loading: (p) => <ChunkLoadFallback {...p} skeleton={<SheetBodySkeleton />} />
})

const DocumentRowMenuSheet = dynamic(
  () =>
    import('@components/settings/components/DocumentRowMenu').then((m) => m.DocumentRowMenuSheet),
  {
    ssr: false,
    loading: (p) => <ChunkLoadFallback {...p} skeleton={<SheetBodySkeleton />} />
  }
)

const GalleryMenuSheet = dynamic(
  () =>
    import('@components/chatroom/components/ChatMediaGallery/GalleryOverflowMenu').then(
      (m) => m.GalleryMenuSheet
    ),
  {
    ssr: false,
    loading: (p) => <ChunkLoadFallback {...p} skeleton={<SheetBodySkeleton />} />
  }
)

type SheetEntry<K extends keyof SheetDataMap> = {
  render: (data: SheetDataMap[K]) => React.ReactNode
  /** False when the body owns Escape, so one key press closes one layer. */
  escapeKey?: false
  /** False when the body scrolls, so a content drag cannot take the swipe. The grabber drags. */
  contentDrag?: false
} & (
  | { trapFocus?: true; ariaLabel: string }
  | {
      /** Leaves focus where it is, so the phone keyboard stays up. The sheet is not a dialog then. */
      trapFocus: false
      ariaLabel?: never
    }
) &
  Partial<SheetProps>

const SHEETS: { [K in keyof SheetDataMap]: SheetEntry<K> } = {
  notifications: {
    id: 'notification_sheet',
    ariaLabel: 'Notifications',
    detent: 'default',
    render: () => <NotificationPanel variant="sheet" />
  },
  filters: {
    id: 'filter_sheet',
    ariaLabel: 'Filter',
    detent: 'content',
    snapPoints: [0, 0.5, 1],
    render: () => <FilterPanel variant="sheet" />
  },
  bookmarks: {
    id: 'bookmark_sheet',
    ariaLabel: 'Bookmarks',
    detent: 'default',
    render: () => <BookmarkPanel variant="sheet" />
  },
  documentActions: {
    id: 'document_actions_sheet',
    ariaLabel: 'Document actions',
    detent: 'content',
    contentDrag: false,
    render: () => <DocumentActionsSheet />
  },
  documentSettings: {
    id: 'document_settings_sheet',
    ariaLabel: 'Details',
    detent: 'default',
    render: () => <DocumentSettingsPanel variant="sheet" />
  },
  share: {
    id: 'share_sheet',
    ariaLabel: 'Share document',
    detent: 'default',
    escapeKey: false,
    render: (data) => <ShareSheet {...data} />
  },
  linkPreview: {
    id: 'link_preview_sheet',
    ariaLabel: 'Link',
    detent: 'content',
    render: (data) => <LinkPreviewSheet data={data} />
  },
  linkEditor: {
    id: 'link_editor_sheet',
    detent: 'content',
    trapFocus: false,
    render: (data) => <LinkEditorSheet data={data} />
  },
  mediaControls: {
    id: 'media_controls_sheet',
    ariaLabel: 'Media layout',
    detent: 'content',
    render: (data) => <MediaControlsSheet data={data} />
  },
  mediaInsert: {
    id: 'media_insert_sheet',
    ariaLabel: 'Media',
    detent: 'content',
    render: (data) => <MediaInsertSheet data={data} />
  },
  slashMenu: {
    id: 'slash_menu_sheet',
    detent: 'content',
    // The query is typed in the editor, so focus must stay there.
    trapFocus: false,
    render: (data) => <SlashMenuSheet data={data} />
  },
  blockStyle: {
    id: 'block_style_sheet',
    ariaLabel: 'Block style',
    detent: 'content',
    contentDrag: false,
    render: (data) => <BlockStyleSheet data={data} />
  },
  insert: {
    id: 'insert_sheet',
    ariaLabel: 'Insert',
    detent: 'content',
    render: (data) => <InsertSheet data={data} />
  },
  commandJump: {
    id: 'command_jump_sheet',
    ariaLabel: 'Jump to',
    detent: 'default',
    contentDrag: false,
    render: () => <CommandJumpSheet />
  },
  historyCompare: {
    id: 'history_compare_sheet',
    ariaLabel: 'Compare with',
    detent: 'default',
    render: () => <HistoryCompareSheet />
  },
  messageReaction: {
    id: 'message_reaction_sheet',
    ariaLabel: 'React',
    detent: 'content',
    render: () => <MessageReactionSheet />
  },
  signIn: {
    id: 'sign_in_sheet',
    ariaLabel: 'Sign in',
    detent: 'content',
    render: (data) => <SignInSheet data={data} />
  },
  documentRowMenu: {
    id: 'document_row_menu_sheet',
    ariaLabel: 'Document actions',
    detent: 'content',
    escapeKey: false,
    render: (data) => <DocumentRowMenuSheet {...data} />
  },
  galleryMenu: {
    id: 'gallery_menu_sheet',
    ariaLabel: 'Media actions',
    detent: 'content',
    render: (data) => <GalleryMenuSheet {...data} />
  }
}

const DEFAULT_SHEET_PROPS: Partial<SheetProps> = { id: 'bottom_sheet' }

/** Focuses the first of `items` that takes focus; collapsed content can refuse it. */
const focusFirstTaking = (items: HTMLElement[]): void => {
  for (const el of items) {
    el.focus()
    if (document.activeElement === el) return
  }
}

/** The library renders this only while the sheet is not closed, so a closed sheet holds no listener. */
const FocusOnTween = ({ focusSheet }: { focusSheet: () => void }) => {
  useMotionValueEvent(Sheet.useContext().y, 'change', focusSheet)
  return null
}

const BottomSheet = () => {
  const { activeSheet, closeSheet, sheetData } = useSheetStore()
  const isOpen = !!activeSheet
  const activeEntry = isOpen ? SHEETS[activeSheet] : null
  const trapFocus = !!activeEntry && activeEntry.trapFocus !== false
  // A sheet that keeps the pad's keyboard up is pinned to the visible viewport, with no library
  // avoidance. On Chromium avoidance leaves edit mode (#251); on iOS its keyboard inset can stay
  // 0, so the keyboard toolbar covers the last rows and Apply.
  const keepsPadKeyboard = activeEntry?.trapFocus === false
  const { refs, context } = useFloating({
    open: isOpen,
    onOpenChange: (open) => {
      if (!open) closeSheet()
    }
  })
  const { getFloatingProps } = useInteractions([
    useDismiss(context, {
      outsidePress: false,
      escapeKey: activeEntry?.escapeKey !== false,
      enabled: trapFocus
    }),
    useRole(context, { role: 'dialog', enabled: trapFocus })
  ])
  const openerRef = useRef<HTMLElement | null>(null)

  // A sheet opened inside a modal mounts into it (see `documentRowMenu`). Held through the
  // close tween, so the root does not jump back to <body> mid-animation.
  const [mountPoint, setMountPoint] = useState<HTMLElement>()
  const nextMountPoint = (sheetData as { mountPoint?: HTMLElement }).mountPoint
  if (isOpen && nextMountPoint !== mountPoint) setMountPoint(nextMountPoint)
  const onCloseEnd = useCallback(() => {
    sheetTransitionHandlers.onCloseEnd()
    setMountPoint(undefined)
  }, [])

  // Focus at open is often the editor, not the tapped control: iOS never focuses a tapped button,
  // and dismissSoftKeyboard blurs 50ms late. Return only to a tabbable, non-text opener, so close
  // never raises the keyboard or lands on `#pad-main`'s first link. A link in a read-only pad
  // qualifies: `isContentEditable` already rules out the editable editor. Null returns to nothing.
  useLayoutEffect(() => {
    if (!isOpen) return
    const active = document.activeElement
    openerRef.current =
      active instanceof HTMLElement &&
      active.tabIndex >= 0 &&
      !active.isContentEditable &&
      !active.closest('input, textarea')
        ? active
        : null
    // The focus manager hides the page in a passive effect, after this one. Chrome refuses
    // aria-hidden over a focused element and keeps refusing after focus leaves (#248), so the
    // opener lets go first. The sheet takes focus on its first visible frame.
    if (trapFocus) openerRef.current?.blur()
  }, [isOpen, trapFocus])

  // The root stays `visibility: hidden` until the open tween moves it, and focus() on it fails
  // silently. So `FocusOnTween` retries each frame, and focus enters on the first visible frame.
  // `onOpenEnd` covers an instant tween. Once focus is inside, or the sheet stops trapping, this does nothing.
  const focusSheet = useCallback(() => {
    const container = refs.floating.current
    if (trapFocus && container && !container.contains(document.activeElement)) {
      container.focus({ preventScroll: true })
    }
  }, [refs, trapFocus])

  // Block Tab before focus first enters, and on <body>, a guard or the backdrop. The last two sit beside the
  // container under the sheet root. A guard refocuses one frame late, so a fast burst would pass it.
  // After entry, focus elsewhere, such as a portaled menu from the content, keeps its own Tab.
  useLayoutEffect(() => {
    if (!trapFocus || !activeSheet) return
    let entered = !!refs.floating.current?.contains(document.activeElement)
    const onFocusIn = (event: FocusEvent) => {
      if (refs.floating.current?.contains(event.target as Node)) entered = true
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const sheet = refs.floating.current
      const active = document.activeElement
      if (event.key !== 'Tab') return
      // Wrap at the edges here. Native Shift-Tab from the first control reached the before-guard,
      // which handed focus to the container, and the two then traded focus (#310).
      if (sheet?.contains(active)) {
        const items = tabbablesIn(sheet)
        const edge = event.shiftKey ? items[0] : items.at(-1)
        if (!items.length || (active !== sheet && active !== edge)) return
        event.preventDefault()
        event.stopPropagation()
        focusFirstTaking(event.shiftKey ? items.reverse() : items)
        return
      }
      if (entered && active !== document.body && !sheet?.parentElement?.contains(active)) return
      event.preventDefault()
      event.stopPropagation()
      focusSheet()
    }
    document.addEventListener('focusin', onFocusIn, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('focusin', onFocusIn, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [refs, trapFocus, activeSheet, focusSheet])

  // The backdrop is a `<button>`, so a tap focuses it outside the sheet, and the focus manager then
  // skips its return. Pull focus back inside first, so a backdrop dismiss returns like Close does.
  const closeFromBackdrop = useCallback(() => {
    if (trapFocus) refs.floating.current?.focus({ preventScroll: true })
    closeSheet()
  }, [refs, trapFocus, closeSheet])

  // Every dismiss path (X, scrim, drag) already routes through closeSheet, whether
  // called here or from inside sheet content — see useHistoryDismiss.
  useHistoryDismiss(isOpen, closeSheet)

  // Computed inline (not in useMemo) so no closure captures `sheetData` (which can hold `editor`)
  // in the render Closure Context shared with `focusSheet` and `closeFromBackdrop` (#785).
  const content: React.ReactNode = activeSheet
    ? (SHEETS[activeSheet].render as (data: SheetData) => React.ReactNode)(sheetData)
    : null

  const sheetProps = useMemo<Partial<SheetProps>>(() => {
    if (!activeSheet) return DEFAULT_SHEET_PROPS
    const {
      render: _render,
      trapFocus: _trapFocus,
      ariaLabel: _ariaLabel,
      escapeKey: _escapeKey,
      contentDrag: _contentDrag,
      ...props
    } = SHEETS[activeSheet]
    return props
  }, [activeSheet])

  return (
    <Sheet
      avoidKeyboard={!keepsPadKeyboard}
      className={twMerge(
        'bottom-sheet !z-50',
        keepsPadKeyboard &&
          '!top-[var(--visual-viewport-offset-top,0px)] !bottom-auto !h-[var(--visual-viewport-height,100%)]'
      )}
      isOpen={isOpen}
      onClose={closeSheet}
      mountPoint={mountPoint}
      {...sheetProps}
      {...sheetTransitionHandlers}
      onCloseEnd={onCloseEnd}
      onOpenEnd={focusSheet}>
      <FocusOnTween focusSheet={focusSheet} />
      {/* Guards set aria-hidden on the page, never inert: inert recreates media node views. */}
      <FloatingFocusManager
        context={context}
        disabled={!trapFocus}
        initialFocus={-1}
        returnFocus={openerRef}>
        <Sheet.Container
          ref={refs.setFloating}
          {...getFloatingProps()}
          aria-modal={trapFocus || undefined}
          aria-label={activeEntry?.ariaLabel}
          tabIndex={-1}
          className="outline-none">
          {/* Empty Header mounts the library DragIndicator. Do not add a house grabber. */}
          <Sheet.Header />
          {/* A flex scroller lets a tall body shrink and scroll; `100%` max-height never resolves here. */}
          <Sheet.Content
            disableScroll
            disableDrag={activeEntry?.contentDrag === false}
            scrollClassName="flex min-h-0 flex-col">
            {content}
          </Sheet.Content>
        </Sheet.Container>
      </FloatingFocusManager>
      {/* The library renders a nameless `<button>` here. Tap is its only job, so hide it from Tab and readers. */}
      <Sheet.Backdrop onTap={closeFromBackdrop} aria-hidden tabIndex={-1} />
    </Sheet>
  )
}

export default BottomSheet
