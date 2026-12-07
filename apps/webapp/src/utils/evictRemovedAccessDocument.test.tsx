jest.mock('@utils/supabase', () => ({
  supabaseClient: {
    getChannels: jest.fn(() => []),
    removeChannel: jest.fn().mockResolvedValue('ok')
  }
}))

jest.mock('@components/TipTap/mediaPopovers/useMediaPasteUpload', () => ({
  useMediaPasteUpload: jest.fn()
}))
jest.mock('@hooks/useCaretPosition', () => ({
  useEditorFocusScroll: jest.fn(),
  useEnableEditor: () => ({ enableAndFocus: jest.fn(), isKeyboardOpen: false })
}))
jest.mock('@hooks/useDoubleTap', () => ({
  __esModule: true,
  default: (cb: () => void) => cb
}))
jest.mock('@components/pages/document/hooks/useFadeAfterFirstSync', () => ({
  useFadeAfterFirstSync: () => [false, jest.fn()]
}))

import { AccessRemovedDialog } from '@components/pages/document/components/AccessRemovedDialog'
import EditorContent from '@components/pages/document/components/EditorContent'
import { desktopPadGeometryActions, useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { overlayRegistry } from '@services/overlayRegistry'
import { useChatStore, useStore } from '@stores'
import { act, fireEvent, render, screen } from '@testing-library/react'
import type { DocumentMetadata } from '@utils/fetchDocument'

import { evictRemovedAccessDocument } from './evictRemovedAccessDocument'

describe('evictRemovedAccessDocument and blocking removal dialog', () => {
  beforeEach(() => {
    useChatStore.getState().resetPadChatState()
    useChatStore.getState().commitChatRoomClose({ clearMemories: true })
    desktopPadGeometryActions.syncViewportMetrics(1280, 900)
    desktopPadGeometryActions.setDesktopLayout('bottom', true)
    desktopPadGeometryActions.syncChatOpen(false)
    useStore.getState().setWorkspaceSettings({
      metadata: {
        documentId: 'doc-evict',
        slug: 'evicted-pad',
        title: 'Evicted Pad',
        isPrivate: true,
        readOnly: false,
        ownerId: 'owner-1',
        generalAccess: 'invite',
        effectiveRole: 'edit',
        keywords: [],
        docClientId: 'private.doc-evict'
      } as DocumentMetadata,
      providerStatus: 'error',
      accessRemoved: false,
      hocuspocusProvider: { id: 'live-provider' }
    })
    useStore.getState().setWorkspaceEditorSettings({
      instance: undefined,
      providerSyncing: true,
      loading: true,
      filterResult: { sortedSlugs: [] },
      isMobile: false,
      isEditable: false
    })
  })

  afterEach(() => {
    useStore.getState().setWorkspaceSetting('accessRemoved', false)
    useChatStore.getState().commitChatRoomClose({ clearMemories: true })
    desktopPadGeometryActions.syncChatOpen(false)
  })

  it('exits Full Chat Mode, wipes IndexedDB, leaves Realtime channels, suppresses SyncErrorCard, and blocks via alertdialog', async () => {
    // Enter Full Chat Mode on desktop before access is revoked.
    headingChat.open({ kind: 'heading', headingId: 'heading-1' })
    expect(headingChat.setLayout('full')).toBe(true)
    expect(useDesktopPadGeometry.getState().effectiveLayout).toBe('full')

    // Before eviction, a loading provider error shows SyncErrorCard.
    const { rerender, unmount: unmountEditor } = render(<EditorContent />)
    expect(screen.getByText("Can't reach the document server")).toBeTruthy()

    let resolveClear!: () => void
    const clearData = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveClear = resolve
        })
    )
    const leaveRealtime = jest.fn().mockResolvedValue(undefined)
    const stopReconnect = jest.fn()
    const destroyProvider = jest.fn()

    let evictionPromise!: Promise<void>
    act(() => {
      evictionPromise = evictRemovedAccessDocument({
        documentId: 'doc-evict',
        persistence: { clearData },
        stopReconnect,
        destroyProvider,
        leaveRealtime
      })
    })

    expect(useStore.getState().settings.accessRemoved).toBe(true)
    expect(useStore.getState().settings.hocuspocusProvider).toBeNull()
    expect(stopReconnect).toHaveBeenCalledTimes(1)
    expect(destroyProvider).toHaveBeenCalledTimes(1)
    expect(clearData).toHaveBeenCalledTimes(1)
    expect(leaveRealtime).toHaveBeenCalledWith('doc-evict')
    expect(useDesktopPadGeometry.getState().effectiveLayout).toBe('closed')
    expect(useChatStore.getState().chatRoom.headingId).toBeUndefined()

    // SyncErrorCard must stay suppressed once accessRemoved is active.
    rerender(<EditorContent />)
    expect(screen.queryByText("Can't reach the document server")).toBeNull()

    // Blocking alertdialog mounts at modal overlay layer, ignores Escape, and navigates after cleanup settles.
    const navigate = jest.fn()
    const dialogView = render(<AccessRemovedDialog open navigate={navigate} />)

    const dialog = screen.getByRole('alertdialog')
    expect(dialog).toBeTruthy()
    expect(screen.getByText('Your access was removed')).toBeTruthy()
    expect(screen.getByText('Ask the document owner if you still need access.')).toBeTruthy()
    expect(overlayRegistry.hasLayer('modal')).toBe(true)

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByRole('alertdialog')).toBeTruthy()

    const leaveButton = screen.getByRole('button', { name: 'Go to my documents' })
    fireEvent.click(leaveButton)
    expect(navigate).not.toHaveBeenCalled()

    await act(async () => {
      resolveClear()
      await evictionPromise
      await Promise.resolve()
    })

    expect(navigate).toHaveBeenCalledWith('/')
    dialogView.unmount()
    unmountEditor()
    expect(overlayRegistry.hasLayer('modal')).toBe(false)
  })
})
