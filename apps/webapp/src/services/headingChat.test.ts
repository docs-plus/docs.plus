jest.mock('@utils/padHeadingNavigation', () => ({
  arriveAtHeading: jest.fn(),
  revealHeadingAncestors: jest.fn(),
  scrollToHeading: jest.fn()
}))

import { desktopPadGeometryActions, useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { type ChannelLookupPort, createHeadingChatController } from '@services/headingChat'
import { padUrl } from '@services/padUrl'
import {
  DOCKED_WINDOW_ID,
  makeWindowId,
  selectDockedHeadingId,
  selectDockedWindow,
  selectWindowById,
  useAuthStore,
  useChatStore,
  useChatWindowsStore,
  useStore
} from '@stores'
import type { CommentAnchorV1 } from '@types'
import { arriveAtHeading, revealHeadingAncestors } from '@utils/padHeadingNavigation'
import { CHAT_DOCK_STORAGE_KEY } from '@utils/resolveDesktopPadGeometry'

const mockedArriveAtHeading = arriveAtHeading as jest.Mock
const mockedRevealHeadingAncestors = revealHeadingAncestors as jest.Mock

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

function setActiveDocument(
  documentId: string,
  options?: { isMobile?: boolean; providerError?: boolean }
) {
  useStore.getState().setWorkspaceSettings({
    metadata: {
      documentId,
      slug: documentId,
      title: `Doc ${documentId}`,
      isPrivate: false,
      keywords: [],
      docClientId: ''
    },
    providerStatus: options?.providerError ? 'error' : 'connected'
  } as never)
  useStore.getState().setWorkspaceEditorSetting('isMobile', Boolean(options?.isMobile))
}

beforeEach(() => {
  mockedArriveAtHeading.mockReset()
  mockedRevealHeadingAncestors.mockReset()
  useChatStore.getState().resetPadChatState()
  useChatWindowsStore.getState().resetAll()
  desktopPadGeometryActions.syncViewportMetrics(0, 0)
  desktopPadGeometryActions.setDesktopLayout('bottom', true)
  desktopPadGeometryActions.syncChatOpen(false)
  if (typeof window !== 'undefined') {
    window.localStorage.removeItem(CHAT_DOCK_STORAGE_KEY)
  }
  useAuthStore.setState({ profile: { id: 'user-1', username: 'alice' } as never })
  setActiveDocument('doc-1', { isMobile: false })
})

afterEach(() => {
  jest.restoreAllMocks()
  useChatStore.getState().resetPadChatState()
  useChatWindowsStore.getState().resetAll()
  desktopPadGeometryActions.syncViewportMetrics(0, 0)
  desktopPadGeometryActions.setDesktopLayout('bottom', true)
  desktopPadGeometryActions.syncChatOpen(false)
  if (typeof window !== 'undefined') {
    window.localStorage.removeItem(CHAT_DOCK_STORAGE_KEY)
  }
})

describe('headingChat', () => {
  it('enforces #402 cross-document isolation and unfolds/scrolls the resolved heading outside Full Chat (skipping scroll in Full Chat)', async () => {
    const map = new Map<string, string>([['doc-1:ch-402', 'h-resolved']])
    const channelLookup: ChannelLookupPort = {
      resolveHeadingId: async (documentId, channelId) =>
        map.get(`${documentId}:${channelId}`) ?? null
    }
    const controller = createHeadingChatController({ channelLookup })

    // Foreign channel from another document opens nothing.
    await controller.open({ kind: 'link', linkId: 'ch-other-doc', scrollToHeading: true })
    expect(selectDockedHeadingId(useChatWindowsStore.getState())).toBeUndefined()
    expect(mockedArriveAtHeading).not.toHaveBeenCalled()

    // Cold #402 link in doc-1 resolves channel UUID -> headingId and scrolls the RESOLVED heading.
    await controller.open({
      kind: 'link',
      linkId: 'ch-402',
      fetchMsgsFromId: 'msg-1',
      scrollToHeading: true
    })
    expect(selectDockedHeadingId(useChatWindowsStore.getState())).toBe('h-resolved')
    expect(selectDockedWindow(useChatWindowsStore.getState())?.fetchMsgsFromId).toBe('msg-1')
    expect(mockedArriveAtHeading).toHaveBeenCalledTimes(1)
    expect(mockedArriveAtHeading).toHaveBeenCalledWith('h-resolved')

    // In Full Chat Mode, opening a link skips document scroll and unfolds TOC ancestors instead.
    mockedArriveAtHeading.mockClear()
    mockedRevealHeadingAncestors.mockClear()
    controller.setLayout('full')
    expect(useDesktopPadGeometry.getState().effectiveLayout).toBe('full')

    map.set('doc-1:ch-next', 'h-next')
    await controller.open({ kind: 'link', linkId: 'ch-next', scrollToHeading: true })
    expect(selectDockedHeadingId(useChatWindowsStore.getState())).toBe('h-next')
    expect(mockedArriveAtHeading).not.toHaveBeenCalled()
    expect(mockedRevealHeadingAncestors).toHaveBeenCalledWith('h-next')
  })

  it('drops stale async link opens when workspaceId changes or another open/close supersedes mid-flight', async () => {
    const firstLookup = deferred<string | null>()
    const secondLookup = deferred<string | null>()
    let callCount = 0

    const controller = createHeadingChatController({
      channelLookup: {
        resolveHeadingId: () => {
          callCount += 1
          return callCount === 1 ? firstLookup.promise : secondLookup.promise
        }
      }
    })

    // Case 1: superseding heading open before link lookup resolves drops the stale link.
    const pendingFirst = controller.open({ kind: 'link', linkId: 'ch-slow' })
    controller.open({ kind: 'heading', headingId: 'h-fast' })
    firstLookup.resolve('h-stale')
    await pendingFirst
    expect(selectDockedHeadingId(useChatWindowsStore.getState())).toBe('h-fast')

    // Case 2: switching documents while lookup is pending drops the stale link.
    controller.close('silent')
    const pendingSecond = controller.open({ kind: 'link', linkId: 'ch-doc1' })
    setActiveDocument('doc-2')
    secondLookup.resolve('h-from-doc1')
    await pendingSecond
    expect(selectDockedHeadingId(useChatWindowsStore.getState())).toBeUndefined()
  })

  it('jumps in-place via jumpRequest on same-heading message link without remounting, while toggle:true closes and clears memories', async () => {
    const padUrlGoSpy = jest.spyOn(padUrl, 'go').mockResolvedValue(false)
    const controller = createHeadingChatController({
      channelLookup: {
        resolveHeadingId: async (_docId, channelId) => (channelId === 'ch-1' ? 'h-1' : null)
      }
    })

    // Desktop Full Chat: open h-1, simulate channel resolution to ch-1, enter Full Chat.
    controller.open({ kind: 'heading', headingId: 'h-1' })
    useChatWindowsStore.getState().setWindowChannelId(DOCKED_WINDOW_ID, 'h-1', 'ch-1')
    controller.setLayout('full')
    expect(useDesktopPadGeometry.getState().effectiveLayout).toBe('full')

    // Same-heading message link writes jumpRequest without clearing channelId or leaving Full Chat.
    await controller.open({ kind: 'link', linkId: 'ch-1', fetchMsgsFromId: 'msg-42' })
    const afterDesktopJump = selectDockedWindow(useChatWindowsStore.getState())
    expect(afterDesktopJump?.headingId).toBe('h-1')
    expect(afterDesktopJump?.channelId).toBe('ch-1')
    expect(afterDesktopJump?.jumpRequest?.messageId).toBe('msg-42')
    expect(useDesktopPadGeometry.getState().effectiveLayout).toBe('full')

    // Mobile half pane: same-heading message link preserves mobilePaneMode: 'half' and channelId.
    setActiveDocument('doc-1', { isMobile: true })
    useChatWindowsStore.getState().setMobilePaneMode('half')
    await controller.open({ kind: 'link', linkId: 'ch-1', fetchMsgsFromId: 'msg-99' })
    expect(selectDockedWindow(useChatWindowsStore.getState())?.channelId).toBe('ch-1')
    expect(useChatWindowsStore.getState().mobilePaneMode).toBe('half')
    expect(selectDockedWindow(useChatWindowsStore.getState())?.jumpRequest?.messageId).toBe(
      'msg-99'
    )

    // Seed memories under both headingId and channelId; toggle:true closes and clears BOTH.
    useChatStore.getState().setReplyMessageMemory('h-1', { id: 'r1' } as never)
    useChatStore.getState().setEditMessageMemory('ch-1', { id: 'e1' } as never)
    controller.open({ kind: 'heading', headingId: 'h-1', toggle: true })

    expect(selectDockedHeadingId(useChatWindowsStore.getState())).toBeUndefined()
    expect(
      useChatStore.getState().workspaceSettings.channels.get('h-1')?.replyMessageMemory
    ).toBeNull()
    expect(
      useChatStore.getState().workspaceSettings.channels.get('ch-1')?.editMessageMemory
    ).toBeNull()
    expect(padUrlGoSpy).toHaveBeenCalledWith({ kind: 'chatClosed', headingId: 'h-1' })
  })

  it('enforces canCommentInDocument on comment intent, keys comment memory atomically, and access-revoked close drops pending opens without writing URL', async () => {
    const padUrlGoSpy = jest.spyOn(padUrl, 'go').mockResolvedValue(false)
    const pendingLookup = deferred<string | null>()
    const controller = createHeadingChatController({
      channelLookup: {
        resolveHeadingId: () => pendingLookup.promise
      }
    })

    const anchor: CommentAnchorV1 = {
      v: 1,
      kind: 'text',
      heading_id: 'h-comment',
      content: 'quoted text'
    }

    // Blocked when providerStatus === 'error' (`canCommentInDocument()` is false).
    setActiveDocument('doc-1', { providerError: true })
    controller.open({ kind: 'comment', anchor })
    expect(selectDockedHeadingId(useChatWindowsStore.getState())).toBeUndefined()
    expect(
      useChatStore.getState().workspaceSettings.channels.get('h-comment')?.commentMessageMemory
    ).toBeUndefined()

    // Allowed when healthy: atomically opens room and keys comment memory under headingId.
    setActiveDocument('doc-1', { providerError: false })
    controller.open({ kind: 'comment', anchor })
    expect(selectDockedHeadingId(useChatWindowsStore.getState())).toBe('h-comment')
    expect(
      useChatStore.getState().workspaceSettings.channels.get('h-comment')?.commentMessageMemory
        ?.anchor
    ).toEqual(anchor)

    // When channelId is already resolved on the same heading, keys comment memory under channelId.
    useChatWindowsStore.getState().setWindowChannelId(DOCKED_WINDOW_ID, 'h-comment', 'ch-resolved')
    controller.open({ kind: 'comment', anchor })
    expect(
      useChatStore.getState().workspaceSettings.channels.get('ch-resolved')?.commentMessageMemory
        ?.channel_id
    ).toBe('ch-resolved')

    // access-revoked cancels in-flight link opens, clears memories, and writes NO URL.
    const inFlight = controller.open({ kind: 'link', linkId: 'ch-pending' })
    padUrlGoSpy.mockClear()
    controller.close('access-revoked')
    pendingLookup.resolve('h-pending')
    await inFlight

    expect(selectDockedHeadingId(useChatWindowsStore.getState())).toBeUndefined()
    expect(
      useChatStore.getState().workspaceSettings.channels.get('ch-resolved')?.commentMessageMemory
    ).toBeNull()
    expect(
      useChatStore.getState().workspaceSettings.channels.get('h-comment')?.commentMessageMemory
    ).toBeNull()
    expect(padUrlGoSpy).not.toHaveBeenCalled()
  })

  it('exits Full Chat to bottom dock on narrow viewports (< 872px) via reveal-document and toggle-full without clobbering preferredDock right', () => {
    const rafQueue: FrameRequestCallback[] = []
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})

    const controller = createHeadingChatController({
      channelLookup: { resolveHeadingId: async () => null }
    })

    // Start wide with persisted Right Dock preference, then enter Full Chat.
    desktopPadGeometryActions.syncViewportMetrics(1280, 900)
    controller.open({ kind: 'heading', headingId: 'h-1' })
    expect(controller.setLayout('right')).toBe(true)
    expect(useDesktopPadGeometry.getState().preferredDock).toBe('right')
    expect(window.localStorage.getItem(CHAT_DOCK_STORAGE_KEY)).toBe('right')

    expect(controller.setLayout('full')).toBe(true)
    expect(useDesktopPadGeometry.getState().effectiveLayout).toBe('full')

    // Narrow viewport below 872px (canDockRight === false) while in Full Chat.
    desktopPadGeometryActions.syncViewportMetrics(760, 900)
    expect(useDesktopPadGeometry.getState().canDockRight).toBe(false)
    expect(useDesktopPadGeometry.getState().effectiveLayout).toBe('full')

    // 1. reveal-document exits Full Chat to bottom dock, runs afterReveal, and preserves right preference.
    const afterReveal = jest.fn()
    expect(controller.setLayout('reveal-document', { afterReveal })).toBe(true)
    expect(useDesktopPadGeometry.getState().effectiveLayout).toBe('bottom')
    expect(useDesktopPadGeometry.getState().preferredDock).toBe('right')
    expect(window.localStorage.getItem(CHAT_DOCK_STORAGE_KEY)).toBe('right')
    expect(afterReveal).not.toHaveBeenCalled()
    rafQueue.forEach((cb) => cb(16))
    expect(afterReveal).toHaveBeenCalledTimes(1)

    // 2. Re-enter Full Chat and exit via toggle-full: also lands in bottom dock without clobbering right preference.
    expect(controller.setLayout('full')).toBe(true)
    expect(useDesktopPadGeometry.getState().effectiveLayout).toBe('full')
    expect(controller.setLayout('toggle-full')).toBe(true)
    expect(useDesktopPadGeometry.getState().effectiveLayout).toBe('bottom')
    expect(useDesktopPadGeometry.getState().preferredDock).toBe('right')
    expect(window.localStorage.getItem(CHAT_DOCK_STORAGE_KEY)).toBe('right')
  })

  it('unfolds ancestors only once when unfoldAncestors is set in Full Chat and opens via setLayout(openIfClosed) in one atomic geometry write', () => {
    const controller = createHeadingChatController({
      channelLookup: { resolveHeadingId: async () => null }
    })

    desktopPadGeometryActions.syncViewportMetrics(1280, 900)
    let geoWrites = 0
    const unsub = useDesktopPadGeometry.subscribe(() => {
      geoWrites += 1
    })
    try {
      expect(controller.setLayout('right', { openIfClosed: true })).toBe(true)
      expect(geoWrites).toBe(1)
      expect(useDesktopPadGeometry.getState().effectiveLayout).toBe('right')
      expect(useDesktopPadGeometry.getState().preferredDock).toBe('right')
    } finally {
      unsub()
    }

    controller.setLayout('full')
    mockedRevealHeadingAncestors.mockClear()
    controller.open({ kind: 'heading', headingId: 'h-2', unfoldAncestors: true })
    expect(mockedRevealHeadingAncestors).toHaveBeenCalledTimes(1)
    expect(mockedRevealHeadingAncestors).toHaveBeenCalledWith('h-2')
  })

  it('routes openFromTrigger to floating on Shift+click or whenever any floating room exists (including shaded)', () => {
    const controller = createHeadingChatController({
      channelLookup: { resolveHeadingId: async () => null }
    })
    desktopPadGeometryActions.syncViewportMetrics(1440, 900)

    // No floating tray active -> plain click opens docked chat.
    controller.openFromTrigger({ headingId: 'h-1' })
    expect(selectDockedHeadingId(useChatWindowsStore.getState())).toBe('h-1')
    expect(useChatWindowsStore.getState().floating).toHaveLength(0)

    // Shift+click opens a floating room and closes the dock.
    controller.openFromTrigger({ headingId: 'h-2', shiftKey: true })
    expect(selectDockedHeadingId(useChatWindowsStore.getState())).toBeUndefined()
    expect(useChatWindowsStore.getState().floating.map((w) => w.headingId)).toEqual(['h-2'])

    // Shading all rooms still counts as an active floating tray -> plain click opens floating.
    controller.collapseAllFloating()
    expect(useChatWindowsStore.getState().floating[0]?.shaded).toBe(true)

    controller.openFromTrigger({ headingId: 'h-3' })
    expect(selectDockedHeadingId(useChatWindowsStore.getState())).toBeUndefined()
    expect(useChatWindowsStore.getState().floating.map((w) => w.headingId)).toEqual(['h-2', 'h-3'])
  })

  it('supports closeAllFloatingWithUndo, closeAllWithUndo (restoring parkedTray), lossless expand/popOut, and persists dock on persistDock', () => {
    const controller = createHeadingChatController({
      channelLookup: { resolveHeadingId: async () => null }
    })
    desktopPadGeometryActions.syncViewportMetrics(1440, 900)

    controller.openFloating('h-1')
    useChatWindowsStore.getState().setWindowChannelId(makeWindowId('h-1'), 'h-1', 'ch-1')
    controller.openFloating('h-2')
    const floatClose = controller.closeAllFloatingWithUndo()
    expect(floatClose?.count).toBe(2)
    expect(useChatWindowsStore.getState().floating).toHaveLength(0)

    floatClose?.undo()
    expect(useChatWindowsStore.getState().floating.map((w) => w.headingId)).toEqual(['h-1', 'h-2'])

    // Expand to Full Chat (parks floats & preserves resolved channelId) -> closeAllWithUndo -> undo restores parkedTray + Full Chat.
    controller.expandFloatToFullChat('h-1')
    expect(selectDockedWindow(useChatWindowsStore.getState())?.channelId).toBe('ch-1')
    expect(useChatWindowsStore.getState().parkedTray?.length).toBeGreaterThan(0)
    const fullClose = controller.closeAllWithUndo()
    expect(fullClose).not.toBeNull()
    expect(selectDockedHeadingId(useChatWindowsStore.getState())).toBeUndefined()

    fullClose?.undo()
    expect(selectDockedHeadingId(useChatWindowsStore.getState())).toBe('h-1')
    expect(useDesktopPadGeometry.getState().effectiveLayout).toBe('full')
    expect(useChatWindowsStore.getState().parkedTray?.length).toBeGreaterThan(0)

    // Pop out preserves resolved channelId back to the floating window.
    useChatWindowsStore.getState().setWindowChannelId(DOCKED_WINDOW_ID, 'h-1', 'ch-1')
    controller.popOutToFloating('h-1')
    expect(selectDockedHeadingId(useChatWindowsStore.getState())).toBeUndefined()
    expect(selectWindowById(useChatWindowsStore.getState(), makeWindowId('h-1'))?.channelId).toBe(
      'ch-1'
    )

    // persistDock persists dock side when switching from floating to docked.
    controller.open({ kind: 'heading', headingId: 'h-2', layout: 'right', persistDock: true })
    expect(useDesktopPadGeometry.getState().preferredDock).toBe('right')
    expect(window.localStorage.getItem(CHAT_DOCK_STORAGE_KEY)).toBe('right')
  })

  it('drops in-flight async link opens when setLayout transitions manually and toggles desktop closed even when mobilePaneMode is closed', async () => {
    const pendingLookup = deferred<string | null>()
    const controller = createHeadingChatController({
      channelLookup: {
        resolveHeadingId: () => pendingLookup.promise
      }
    })
    desktopPadGeometryActions.syncViewportMetrics(1280, 900)

    controller.open({ kind: 'heading', headingId: 'h-1' })
    const inFlight = controller.open({ kind: 'link', linkId: 'ch-slow' })

    // Manual layout change bumps transitionEpoch so the stale async link cannot hijack the room.
    expect(controller.setLayout('right')).toBe(true)
    pendingLookup.resolve('h-stale')
    await inFlight
    expect(selectDockedHeadingId(useChatWindowsStore.getState())).toBe('h-1')

    // Desktop toggle:true must close even if mobilePaneMode is 'closed'.
    useChatWindowsStore.getState().setMobilePaneMode('closed')
    controller.open({ kind: 'heading', headingId: 'h-1', toggle: true })
    expect(selectDockedHeadingId(useChatWindowsStore.getState())).toBeUndefined()
  })
})
