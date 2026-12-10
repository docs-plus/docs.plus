import { composerEditorRegistry } from '@components/chatroom/services/composerEditorRegistry'
import { tocChatTriggerElement, tocRowLinkElement } from '@components/toc/tocDom'
import { outlineOf } from '@components/toc/utils/outline'
import { announcePolite } from '@components/ui/AppLiveAnnouncer'
import {
  desktopPadGeometryActions,
  type EffectiveDesktopChatLayout,
  useDesktopPadGeometry
} from '@services/desktopPadGeometry'
import { padOverlays } from '@services/padOverlays'
import { padUrl } from '@services/padUrl'
import {
  type ChatWindow,
  selectDockedHeadingId,
  selectDockedWindow,
  selectDocumentId,
  useAuthStore,
  useChatStore,
  useChatWindowsStore,
  useFocusedHeadingStore,
  useStore
} from '@stores'
import type { CommentAnchorV1, DesktopChatDockSide, DesktopChatLayout } from '@types'
import { canCommentInDocument } from '@utils/documentAccessPolicy'
import { ensureEmojiData } from '@utils/ensureEmojiData'
import { headingAncestry } from '@utils/headingSlugTrail'
import {
  arriveAtHeading,
  revealHeadingAncestors,
  scrollToHeading
} from '@utils/padHeadingNavigation'
import { exitDocEditModeForSheet } from '@utils/releasePadEditMode'
import {
  PAD_MAIN_ID,
  resolveFlipDockTarget,
  resolveReturnDock
} from '@utils/resolveDesktopPadGeometry'

export interface ChannelLookupPort {
  resolveHeadingId(documentId: string, channelId: string): Promise<string | null>
}

export type HeadingChatHeadingIntent = {
  kind: 'heading'
  /** Omitted resolves focusedHeadingId -> outlineOf(doc)[0]?.id -> documentId. */
  headingId?: string
  /** Toggle closed if already open on this heading (default: false). */
  toggle?: boolean
  scrollToHeading?: boolean
  focusComposer?: boolean
  unfoldAncestors?: boolean
  syncUrl?: 'replace' | 'push'
  /** Atomic desktop layout change in the same transition (ignored on mobile). */
  layout?: DesktopChatLayout | 'preferred'
  /** Persist `'bottom' | 'right'` dock choice to `docsy:chat-dock` (ignored for `'full'`). */
  persistDock?: boolean
  fetchMsgsFromId?: string
}

export type HeadingChatCommentIntent = {
  kind: 'comment'
  anchor: CommentAnchorV1
}

export type HeadingChatLinkIntent = {
  kind: 'link'
  /** Channel id, heading toc-id, or documentId. */
  linkId: string
  fetchMsgsFromId?: string
  scrollToHeading?: boolean
}

export type HeadingChatOpenIntent =
  HeadingChatHeadingIntent | HeadingChatCommentIntent | HeadingChatLinkIntent

export type DesktopLayoutTarget =
  'bottom' | 'right' | 'full' | 'toggle-full' | 'flip-dock' | 'reveal-document'

export type LayoutTransitionOptions = {
  /** If closed, atomically open the default heading in the target layout. */
  openIfClosed?: boolean
  /** Runs immediately outside Full Chat Mode, or after 1 cancellable rAF once stepped down. */
  afterReveal?: () => void
  /** Focus `#PAD_MAIN_ID` after reveal (`'always'` or only when stepping down `'from-full'`). */
  focusMain?: 'from-full' | 'always'
  /** Suppress `announcePolite` (e.g., loading sync-error step-down, `#history` entry). */
  silent?: boolean
  /** Rescue focus from Full-only controls / rail-demoted TOC on Escape Layer 6. */
  rescueFocus?: boolean
}

export type HeadingChatCloseMode = 'interactive' | 'silent' | 'access-revoked'

export type HeadingChatTriggerOptions = {
  headingId: string
  shiftKey?: boolean
  toggle?: boolean
  focusComposer?: boolean
}

export interface HeadingChatController {
  open(intent: HeadingChatHeadingIntent | HeadingChatCommentIntent): void
  open(intent: HeadingChatLinkIntent): Promise<void>
  open(intent: HeadingChatOpenIntent): void | Promise<void>
  openFromTrigger(options: HeadingChatTriggerOptions): void
  openFloating(headingId?: string, options?: { fetchMsgsFromId?: string }): void
  shadeFloating(windowId: string, shaded: boolean): void
  closeFloating(windowId: string): void
  collapseAllFloating(): void
  closeAllFloatingWithUndo(): { count: number; undo: () => void } | null
  closeAllWithUndo(): { undo: () => void } | null
  expandFloatToFullChat(headingId: string): void
  popOutToFloating(headingId?: string): void
  setLayout(target: DesktopLayoutTarget, options?: LayoutTransitionOptions): boolean
  close(mode?: HeadingChatCloseMode): void
  closeAll(mode?: HeadingChatCloseMode): void
}

interface CommitOpenOptions {
  headingId: string
  workspaceId: string
  bumpEpoch?: boolean
  dismissTransient?: boolean
  syncUrl?: 'replace' | 'push'
  fetchMsgsFromId?: string
  focusComposer?: boolean
  commentAnchor?: CommentAnchorV1
  layout?: DesktopChatLayout | 'preferred'
  persistDock?: boolean
  parkedTray?: readonly ChatWindow[] | null
  unfoldAncestors?: boolean
  scroll?: 'heading' | 'arrive'
  exitMobileEditMode?: boolean
}

const LAYOUT_MESSAGES: Record<DesktopChatLayout, string> = {
  right: 'Docked chat on right',
  bottom: 'Docked chat at bottom',
  full: 'Full chat mode. Press Escape or select Back to document to return.'
}

function resolveDefaultHeadingId(): string | null {
  const focused = useFocusedHeadingStore.getState().focusedHeadingId
  if (focused) return focused

  const editor = useStore.getState().settings.editor.instance
  if (editor && !editor.isDestroyed) {
    const first = outlineOf(editor.state.doc)[0]?.id
    if (first) return first
  }

  return selectDocumentId(useStore.getState()) ?? null
}

function anchorDraftForChatroom(): void {
  const { hocuspocusProvider, editor } = useStore.getState().settings
  if (!hocuspocusProvider || editor.providerSyncing) return
  const meta = hocuspocusProvider.configuration.document.getMap('metadata')
  if (meta.get('isDraft')) meta.set('isDraft', false)
}

function focusPadMain(): void {
  if (typeof document === 'undefined') return
  document.getElementById(PAD_MAIN_ID)?.focus({ preventScroll: true })
}

function isMobileSurface(): boolean {
  return Boolean(useStore.getState().settings.editor.isMobile)
}

function resolveTargetLayout(
  target: DesktopLayoutTarget,
  effectiveLayout: EffectiveDesktopChatLayout,
  preferredDock: DesktopChatDockSide,
  returnDock: DesktopChatDockSide
): { next: DesktopChatLayout; persistDock: boolean } {
  switch (target) {
    case 'bottom':
    case 'right':
      return { next: target, persistDock: true }
    case 'full':
      return { next: 'full', persistDock: false }
    case 'reveal-document':
      return { next: returnDock, persistDock: false }
    case 'toggle-full':
      return { next: effectiveLayout === 'full' ? returnDock : 'full', persistDock: false }
    case 'flip-dock':
      return { next: resolveFlipDockTarget(effectiveLayout, preferredDock), persistDock: true }
    default: {
      const _exhaustive: never = target
      return _exhaustive
    }
  }
}

const prodChannelLookup: ChannelLookupPort = {
  async resolveHeadingId(documentId: string, channelId: string): Promise<string | null> {
    const row = useChatStore.getState().channels.get(channelId)
    if (row?.workspace_id === documentId && row.heading_id) return row.heading_id
    try {
      const { getHeadingIdForChannel } = await import('@api')
      return await getHeadingIdForChannel(documentId, channelId)
    } catch {
      return null
    }
  }
}

export function createHeadingChatController(deps: {
  channelLookup: ChannelLookupPort
}): HeadingChatController {
  const { channelLookup } = deps
  let transitionEpoch = 0
  let cancelScheduledFrame: (() => void) | null = null

  const clearScheduledFrame = (): void => {
    const cancel = cancelScheduledFrame
    cancelScheduledFrame = null
    cancel?.()
  }

  const scheduleFrame = (fn: () => void): void => {
    clearScheduledFrame()
    if (typeof window === 'undefined') {
      fn()
      return
    }
    let cancelled = false
    const id = window.requestAnimationFrame(() => {
      if (cancelled) return
      cancelScheduledFrame = null
      fn()
    })
    cancelScheduledFrame = () => {
      cancelled = true
      window.cancelAnimationFrame(id)
    }
  }

  const focusHeadingChatTrigger = (headingId: string | undefined, deferForRail: boolean): void => {
    if (!headingId || typeof document === 'undefined') return
    const run = () => {
      const candidates = [
        tocChatTriggerElement(headingId),
        tocRowLinkElement(headingId),
        document.querySelector<HTMLElement>('[data-toc-rail-reopen]'),
        document.querySelector<HTMLElement>(
          '.tableOfContents button:not([disabled]), .tableOfContents a[href]'
        )
      ]
      // A trigger inside a folded subtree exists but cannot take focus; try the next one.
      for (const el of candidates) {
        if (!el) continue
        el.focus({ preventScroll: true })
        if (document.activeElement === el) return
      }
    }
    if (deferForRail) scheduleFrame(run)
    else run()
  }

  const collectAllWindowMemoryKeys = (): Array<string | null | undefined> => {
    const winState = useChatWindowsStore.getState()
    const keys: Array<string | null | undefined> = []
    if (winState.docked) {
      keys.push(winState.docked.headingId, winState.docked.channelId)
    }
    for (const win of winState.floating) {
      keys.push(win.headingId, win.channelId)
    }
    for (const win of winState.parkedTray ?? []) {
      keys.push(win.headingId, win.channelId)
    }
    return keys
  }

  const beginTransition = (opts?: {
    bumpEpoch?: boolean
    flushDrafts?: boolean
    dismissTransient?: boolean
  }): void => {
    if (opts?.bumpEpoch !== false) transitionEpoch += 1
    clearScheduledFrame()
    if (opts?.flushDrafts) composerEditorRegistry.flushAllDrafts()
    if (opts?.dismissTransient) padOverlays.dismissTransient()
  }

  const closeSurface = (scope: 'docked' | 'all', mode: HeadingChatCloseMode): void => {
    const resetEverything = scope === 'all' || mode === 'access-revoked'
    beginTransition({ flushDrafts: true, dismissTransient: mode === 'access-revoked' })

    const winState = useChatWindowsStore.getState()
    const docked = selectDockedWindow(winState)
    const headingId = docked?.headingId
    const wasFullChat = useDesktopPadGeometry.getState().effectiveLayout === 'full'

    if (mode !== 'silent') {
      const memoryKeys = resetEverything
        ? collectAllWindowMemoryKeys()
        : docked
          ? [docked.headingId, docked.channelId]
          : []
      useChatStore.getState().clearChannelComposerMemories(memoryKeys)
    }

    if (resetEverything) {
      useChatWindowsStore.getState().resetAll()
    } else {
      useChatWindowsStore.getState().closeDocked()
    }
    desktopPadGeometryActions.syncChatOpen(false)

    if (mode === 'interactive') {
      void padUrl.go({ kind: 'chatClosed', headingId: headingId ?? null })
      focusHeadingChatTrigger(headingId, wasFullChat)
    }
  }

  const close = (mode: HeadingChatCloseMode = 'interactive'): void => closeSurface('docked', mode)

  const closeAll = (mode: HeadingChatCloseMode = 'silent'): void => closeSurface('all', mode)

  const openFromTrigger = ({
    headingId,
    shiftKey = false,
    toggle = true,
    focusComposer
  }: HeadingChatTriggerOptions): void => {
    const isDesktop = !isMobileSurface()
    const hasFloatingTray = useChatWindowsStore.getState().floating.length > 0
    if (isDesktop && (shiftKey || hasFloatingTray)) {
      openFloating(headingId)
      return
    }
    open({
      kind: 'heading',
      headingId,
      toggle,
      focusComposer
    })
  }

  const shadeFloating = (windowId: string, shaded: boolean): void => {
    if (shaded) composerEditorRegistry.flushDraft(windowId)
    const editorWidth = useDesktopPadGeometry.getState().editorWidth
    useChatWindowsStore.getState().shadeFloating(windowId, shaded, editorWidth)
  }

  const closeFloating = (windowId: string): void => {
    composerEditorRegistry.flushDraft(windowId)
    useChatWindowsStore.getState().closeFloating(windowId)
  }

  const collapseAllFloating = (): void => {
    composerEditorRegistry.flushAllDrafts()
    useChatWindowsStore.getState().collapseAllFloating()
  }

  const closeAllFloatingWithUndo = (): { count: number; undo: () => void } | null => {
    composerEditorRegistry.flushAllDrafts()
    const snapshot = useChatWindowsStore.getState().closeAllFloating()
    if (snapshot.length === 0) return null
    return {
      count: snapshot.length,
      undo: () => {
        const editorWidth = useDesktopPadGeometry.getState().editorWidth
        useChatWindowsStore.getState().restoreFloatingSnapshot(snapshot, editorWidth)
      }
    }
  }

  const closeAllWithUndo = (): { undo: () => void } | null => {
    const winState = useChatWindowsStore.getState()
    const snapshotHeadingId = winState.docked?.headingId
    const effectiveLayout = useDesktopPadGeometry.getState().effectiveLayout
    const snapshotLayout = effectiveLayout === 'closed' ? 'preferred' : effectiveLayout
    const snapshotParkedTray = winState.parkedTray?.map((w) => ({ ...w })) ?? null

    close('interactive')
    if (!snapshotHeadingId) return null

    return {
      undo: () => {
        const workspaceId = selectDocumentId(useStore.getState())
        if (!workspaceId) return
        commitOpen({
          headingId: snapshotHeadingId,
          workspaceId,
          layout: snapshotLayout,
          syncUrl: 'replace',
          parkedTray: snapshotParkedTray
        })
      }
    }
  }

  const resolveHeadingPathForId = (headingId: string, workspaceId: string) => {
    if (!headingId || headingId === workspaceId) return []
    const editor = useStore.getState().settings.editor.instance
    if (!editor || editor.isDestroyed) return []
    return headingAncestry(editor, headingId).map(({ id, text }) => ({ id, text }))
  }

  const openFloating = (headingId?: string, options?: { fetchMsgsFromId?: string }): void => {
    if (isMobileSurface()) {
      open({ kind: 'heading', headingId, focusComposer: true })
      return
    }
    const targetId = headingId ?? resolveDefaultHeadingId()
    const workspaceId = selectDocumentId(useStore.getState())
    if (!targetId || !workspaceId) return

    beginTransition({ flushDrafts: true })
    ensureEmojiData(true)
    anchorDraftForChatroom()

    const editorWidth = useDesktopPadGeometry.getState().editorWidth
    const resolvedPath = resolveHeadingPathForId(targetId, workspaceId)
    useChatWindowsStore.getState().openFloating({
      headingId: targetId,
      documentId: workspaceId,
      ...(resolvedPath.length > 0 ? { headingPath: resolvedPath } : {}),
      editorWidth,
      fetchMsgsFromId: options?.fetchMsgsFromId
    })
    desktopPadGeometryActions.syncChatOpen(false)
  }

  const expandFloatToFullChat = (headingId: string): void => {
    const workspaceId = selectDocumentId(useStore.getState())
    if (!headingId || !workspaceId) return

    beginTransition({ flushDrafts: true, dismissTransient: true })
    ensureEmojiData(true)
    anchorDraftForChatroom()

    void padUrl.go({ kind: 'heading', headingId })
    useChatWindowsStore.getState().expandToFullChat(headingId, {
      composerFocusRequest: {
        headingId,
        focusOrigin: typeof document !== 'undefined' ? document.activeElement : null
      }
    })
    desktopPadGeometryActions.syncChatOpen(true, 'full')
    if (headingId !== workspaceId) revealHeadingAncestors(headingId)
    announcePolite(LAYOUT_MESSAGES.full)
  }

  const popOutToFloating = (headingId?: string): void => {
    if (isMobileSurface()) return
    const targetId =
      headingId ??
      selectDockedHeadingId(useChatWindowsStore.getState()) ??
      resolveDefaultHeadingId()
    const workspaceId = selectDocumentId(useStore.getState())
    if (!targetId || !workspaceId) return

    beginTransition({ flushDrafts: true, dismissTransient: true })

    const editorWidth = useDesktopPadGeometry.getState().editorWidth
    const resolvedPath = resolveHeadingPathForId(targetId, workspaceId)
    useChatWindowsStore.getState().popOutToFloating({
      headingId: targetId,
      documentId: workspaceId,
      ...(resolvedPath.length > 0 ? { headingPath: resolvedPath } : {}),
      editorWidth
    })
    desktopPadGeometryActions.syncChatOpen(false)
    void padUrl.go({ kind: 'chatClosed', headingId: targetId })

    scheduleFrame(() => {
      if (targetId !== workspaceId) arriveAtHeading(targetId)
      const activeWinId = useChatWindowsStore.getState().activeWindowId
      if (activeWinId) composerEditorRegistry.focus(activeWinId)
    })
  }

  const commitOpen = (opts: CommitOpenOptions): EffectiveDesktopChatLayout => {
    const { headingId, workspaceId } = opts
    beginTransition({
      bumpEpoch: opts.bumpEpoch,
      flushDrafts: true,
      dismissTransient: opts.dismissTransient
    })
    ensureEmojiData(true)
    anchorDraftForChatroom()

    if (opts.syncUrl) {
      void padUrl.go({
        kind: 'heading',
        headingId,
        ...(opts.syncUrl === 'push' ? { entry: 'push' as const } : {})
      })
    }

    const effective: EffectiveDesktopChatLayout = isMobileSurface()
      ? 'closed'
      : desktopPadGeometryActions.syncChatOpen(
          true,
          opts.layout,
          opts.persistDock ? { persistDock: true } : undefined
        )
    const isFullChat = effective === 'full'

    useChatWindowsStore.getState().openDocked({
      headingId,
      documentId: workspaceId,
      parkExistingFloats: isFullChat,
      parkedTray: opts.parkedTray,
      fetchMsgsFromId: opts.fetchMsgsFromId,
      composerFocusRequest: opts.focusComposer
        ? {
            headingId,
            focusOrigin: typeof document !== 'undefined' ? document.activeElement : null
          }
        : undefined
    })

    if (opts.commentAnchor) {
      const docked = selectDockedWindow(useChatWindowsStore.getState())
      const memoryKey = (typeof docked?.channelId === 'string' && docked.channelId) || headingId
      useChatStore.getState().setCommentMessageMemory(memoryKey, {
        anchor: opts.commentAnchor,
        workspace_id: workspaceId,
        user: useAuthStore.getState().profile,
        channel_id: memoryKey
      })
    }

    if ((opts.unfoldAncestors || isFullChat) && headingId !== workspaceId) {
      revealHeadingAncestors(headingId)
    }
    if (!isFullChat) {
      if (opts.scroll === 'heading') scrollToHeading(headingId)
      else if (opts.scroll === 'arrive') arriveAtHeading(headingId)
    }
    if (opts.exitMobileEditMode !== false) exitDocEditModeForSheet()
    return effective
  }

  const openLink = async (intent: HeadingChatLinkIntent): Promise<void> => {
    const workspaceId = selectDocumentId(useStore.getState())
    if (!intent.linkId || !workspaceId) return

    const myEpoch = ++transitionEpoch
    const channelHeadingId = await channelLookup.resolveHeadingId(workspaceId, intent.linkId)
    if (transitionEpoch !== myEpoch || selectDocumentId(useStore.getState()) !== workspaceId) {
      return
    }

    const editor = useStore.getState().settings.editor.instance
    const isLiveHeading = Boolean(
      editor && !editor.isDestroyed && headingAncestry(editor, intent.linkId).length > 0
    )
    const headingId =
      channelHeadingId ?? (isLiveHeading || intent.linkId === workspaceId ? intent.linkId : null)
    if (!headingId) return

    commitOpen({
      headingId,
      workspaceId,
      bumpEpoch: false,
      fetchMsgsFromId: intent.fetchMsgsFromId,
      scroll: intent.scrollToHeading ? 'arrive' : undefined
    })
  }

  /* eslint-disable no-redeclare -- TypeScript function overloads */
  function open(intent: HeadingChatHeadingIntent | HeadingChatCommentIntent): void
  function open(intent: HeadingChatLinkIntent): Promise<void>
  function open(intent: HeadingChatOpenIntent): void | Promise<void>
  function open(intent: HeadingChatOpenIntent): void | Promise<void> {
    /* eslint-enable no-redeclare */
    switch (intent.kind) {
      case 'heading': {
        const headingId = intent.headingId ?? resolveDefaultHeadingId()
        const workspaceId = selectDocumentId(useStore.getState())
        if (!headingId || !workspaceId) return
        const winState = useChatWindowsStore.getState()
        if (
          intent.toggle &&
          winState.docked?.headingId === headingId &&
          (!isMobileSurface() || winState.mobilePaneMode !== 'closed')
        ) {
          close('interactive')
          return
        }
        commitOpen({
          headingId,
          workspaceId,
          syncUrl: intent.syncUrl,
          fetchMsgsFromId: intent.fetchMsgsFromId,
          focusComposer: intent.focusComposer,
          layout: intent.layout,
          persistDock: intent.persistDock,
          unfoldAncestors: intent.unfoldAncestors,
          scroll: intent.scrollToHeading ? 'heading' : undefined
        })
        return
      }
      case 'comment': {
        if (!canCommentInDocument()) return
        const headingId = intent.anchor?.heading_id
        const workspaceId = selectDocumentId(useStore.getState())
        if (!headingId || !workspaceId) return
        commitOpen({
          headingId,
          workspaceId,
          dismissTransient: true,
          focusComposer: true,
          commentAnchor: intent.anchor
        })
        return
      }
      case 'link':
        return openLink(intent)
      default: {
        const _exhaustive: never = intent
        return _exhaustive
      }
    }
  }

  const setLayout = (target: DesktopLayoutTarget, options?: LayoutTransitionOptions): boolean => {
    if (isMobileSurface()) {
      if (target === 'reveal-document') options?.afterReveal?.()
      return false
    }

    const geo = useDesktopPadGeometry.getState()
    const wasOpen = Boolean(selectDockedWindow(useChatWindowsStore.getState()))
    const wasFull = geo.effectiveLayout === 'full'
    const returnDock = resolveReturnDock(geo.preferredDock, geo.canDockRight)

    if (target === 'reveal-document' && !wasFull) {
      options?.afterReveal?.()
      if (options?.focusMain === 'always') focusPadMain()
      return false
    }

    const { next, persistDock } = resolveTargetLayout(
      target,
      geo.effectiveLayout,
      geo.preferredDock,
      returnDock
    )
    if (next === 'right' && !geo.canDockRight) return false

    if (!wasOpen) {
      if (!options?.openIfClosed) return false
      const headingId = resolveDefaultHeadingId()
      const workspaceId = selectDocumentId(useStore.getState())
      if (!headingId || !workspaceId) return false
      const effective = commitOpen({
        headingId,
        workspaceId,
        dismissTransient: true,
        focusComposer: true,
        layout: next,
        persistDock,
        exitMobileEditMode: false
      })
      if (!options?.silent) {
        announcePolite(LAYOUT_MESSAGES[effective === 'closed' ? next : effective])
      }
      return true
    }

    const active = wasFull && typeof document !== 'undefined' ? document.activeElement : null
    const wasInComposer = Boolean(active?.closest('[data-chatroom-editor]'))
    const wasOnFullOnly = Boolean(
      active?.closest('[data-full-chat-only="true"], [data-chat-layout-full-toggle="true"]')
    )
    const wasInToc = Boolean(active?.closest('.tableOfContents'))

    beginTransition({ flushDrafts: true, dismissTransient: true })

    // Full Chat -> <- Doc / Esc L6: restore parkedTray if user expanded from Floating Tray.
    if (
      wasFull &&
      !options?.silent &&
      (target === 'reveal-document' || target === 'toggle-full') &&
      (useChatWindowsStore.getState().parkedTray?.length ?? 0) > 0
    ) {
      const activeHeadingId = selectDockedHeadingId(useChatWindowsStore.getState()) ?? null
      const editorWidth = geo.editorWidth
      useChatWindowsStore.getState().restoreParkedTray(activeHeadingId, editorWidth)
      desktopPadGeometryActions.syncChatOpen(false)
      void padUrl.go({ kind: 'chatClosed', headingId: activeHeadingId })

      scheduleFrame(() => {
        options?.afterReveal?.()
        if (options?.focusMain === 'always') {
          focusPadMain()
        } else {
          const restoredWinId = useChatWindowsStore.getState().activeWindowId
          if (restoredWinId) composerEditorRegistry.focus(restoredWinId)
        }
      })
      return true
    }

    const changed = desktopPadGeometryActions.setDesktopLayout(next, persistDock)
    const effective = useDesktopPadGeometry.getState().effectiveLayout
    if (!changed || (target === 'reveal-document' && effective === 'full')) return false

    if (effective !== 'full') {
      useChatWindowsStore.getState().clearParkedTray()
    }

    if (effective === 'full') {
      const openHeadingId = selectDockedHeadingId(useChatWindowsStore.getState())
      const workspaceId = selectDocumentId(useStore.getState())
      if (openHeadingId && openHeadingId !== workspaceId) revealHeadingAncestors(openHeadingId)
    }

    if (!options?.silent) {
      announcePolite(LAYOUT_MESSAGES[effective === 'closed' ? next : effective])
    }

    const steppedDown = wasFull && effective !== 'full'
    const shouldRescueFocus =
      steppedDown &&
      !wasInComposer &&
      (wasOnFullOnly || (Boolean(options?.rescueFocus) && wasInToc))

    if (steppedDown && (options?.afterReveal || options?.focusMain || shouldRescueFocus)) {
      scheduleFrame(() => {
        options?.afterReveal?.()
        if (options?.focusMain === 'always' || options?.focusMain === 'from-full') {
          focusPadMain()
        } else if (shouldRescueFocus) {
          if (wasInToc && document.activeElement && document.activeElement !== document.body) {
            return
          }
          const fallback =
            (wasInToc ? document.querySelector<HTMLElement>('[data-toc-rail-reopen]') : null) ??
            document.querySelector<HTMLElement>('[data-chat-layout-full-toggle="true"]')
          fallback?.focus({ preventScroll: true })
        }
      })
    }

    return true
  }

  return {
    open,
    openFromTrigger,
    openFloating,
    shadeFloating,
    closeFloating,
    collapseAllFloating,
    closeAllFloatingWithUndo,
    closeAllWithUndo,
    expandFloatToFullChat,
    popOutToFloating,
    setLayout,
    close,
    closeAll
  }
}

export const headingChat: HeadingChatController = createHeadingChatController({
  channelLookup: prodChannelLookup
})
