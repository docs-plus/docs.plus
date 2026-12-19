jest.mock('@utils/supabase', () => ({
  supabaseClient: {
    auth: {
      getSession: jest.fn().mockResolvedValue({ data: { session: null }, error: null })
    },
    getChannels: jest.fn(() => []),
    removeChannel: jest.fn().mockResolvedValue('ok')
  }
}))

jest.mock('@utils/fetchDocument', () => {
  const actual = jest.requireActual<typeof import('@utils/fetchDocument')>('@utils/fetchDocument')
  return {
    ...actual,
    fetchDocument: jest.fn()
  }
})

jest.mock('@components/toast', () => ({
  Info: jest.fn(),
  Success: jest.fn(),
  Error: jest.fn(),
  Warning: jest.fn()
}))

import { AccessRemovedDialog } from '@components/pages/document/components/AccessRemovedDialog'
import * as toast from '@components/toast'
import { desktopPadGeometryActions, useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { overlayRegistry } from '@services/overlayRegistry'
import {
  authStore,
  selectDockedHeadingId,
  useChatStore,
  useChatWindowsStore,
  useStore
} from '@stores'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { DocumentFetchError, type DocumentMetadata, fetchDocument } from '@utils/fetchDocument'

import {
  ACCESS_REFRESH_RETRY_DELAY_MS,
  adoptOwner,
  createOpenDocumentAccessLifecycle,
  leaveOpenDocument,
  SEALED_IDB_WIPE_TIMEOUT_MS
} from './documentAccessLifecycle'
import { isDocumentEditingLocked, selectCanComment } from './documentAccessPolicy'

type AuthState = ReturnType<typeof authStore.getState>
const fakeProfile = (id: string) => ({ id }) as NonNullable<AuthState['profile']>
const fakeSession = (id: string) => ({ id }) as NonNullable<AuthState['session']>

const makeMetadata = (overrides?: Partial<DocumentMetadata>): DocumentMetadata => ({
  documentId: 'doc-1',
  slug: 'shared-pad',
  title: 'Shared Pad',
  isPrivate: false,
  readOnly: false,
  ownerId: 'owner-1',
  generalAccess: 'edit',
  effectiveRole: 'edit',
  storedGrantRole: null,
  keywords: [],
  docClientId: 'public.doc-1',
  ...overrides
})

const originalIndexedDb = Object.getOwnPropertyDescriptor(window, 'indexedDB')

function restoreIndexedDb(): void {
  if (originalIndexedDb) {
    Object.defineProperty(window, 'indexedDB', originalIndexedDb)
  } else {
    Reflect.deleteProperty(window, 'indexedDB')
  }
}

describe('documentAccessLifecycle', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    useChatStore.getState().resetPadChatState()
    useChatWindowsStore.getState().resetAll()
    desktopPadGeometryActions.syncViewportMetrics(1280, 900)
    desktopPadGeometryActions.setDesktopLayout('bottom', true)
    desktopPadGeometryActions.syncChatOpen(false)
    authStore.setState({ profile: fakeProfile('peer-2'), session: fakeSession('peer-2') })
    useStore.getState().setWorkspaceSettings({
      metadata: makeMetadata(),
      providerStatus: 'saved',
      authorizedScope: 'read-write',
      accessRemoved: false,
      hocuspocusProvider: { id: 'live-provider' }
    })
  })

  afterEach(() => {
    jest.useRealTimers()
    restoreIndexedDb()
    useStore.getState().setWorkspaceSetting('accessRemoved', false)
    useChatStore.getState().resetPadChatState()
    useChatWindowsStore.getState().resetAll()
    desktopPadGeometryActions.syncChatOpen(false)
  })

  it('adopts owner using unified caller identity (session before profile)', () => {
    authStore.setState({ profile: null, session: fakeSession('new-owner') })
    useStore
      .getState()
      .setWorkspaceSetting('metadata', makeMetadata({ ownerId: null, storedGrantRole: 'edit' }))

    adoptOwner('doc-1', 'new-owner')

    const next = useStore.getState().settings.metadata
    expect(next.ownerId).toBe('new-owner')
    expect(next.effectiveRole).toBe('owner')
    expect(next.storedGrantRole).toBeNull()
    expect(next.ownerProfile).toBeNull()
  })

  it('replaces stale ownerProfile on self-adoption and clears it to null when a peer takes ownership', () => {
    const oldOwnerProfile = { id: 'owner-1', display_name: 'Old Owner' } as NonNullable<
      AuthState['profile']
    >
    const selfProfile = { id: 'peer-2', display_name: 'New Owner' } as NonNullable<
      AuthState['profile']
    >
    authStore.setState({ profile: selfProfile, session: fakeSession('peer-2') })
    useStore.getState().setWorkspaceSetting(
      'metadata',
      makeMetadata({
        ownerId: 'owner-1',
        ownerProfile: oldOwnerProfile,
        effectiveRole: 'full',
        storedGrantRole: 'full'
      })
    )

    adoptOwner('doc-1', 'peer-2')
    expect(useStore.getState().settings.metadata).toMatchObject({
      ownerId: 'peer-2',
      ownerProfile: selfProfile,
      effectiveRole: 'owner',
      storedGrantRole: null
    })

    // When a third peer later takes ownership, previous ownerProfile must clear to null.
    adoptOwner('doc-1', 'peer-3')
    expect(useStore.getState().settings.metadata).toMatchObject({
      ownerId: 'peer-3',
      ownerProfile: null
    })
  })

  it('applies legacy readOnly toggles and keeps owner editable', () => {
    useStore.getState().setWorkspaceSettings({
      metadata: makeMetadata({
        generalAccess: undefined,
        effectiveRole: undefined,
        readOnly: true
      }),
      authorizedScope: 'readonly'
    })
    const lifecycle = createOpenDocumentAccessLifecycle({
      documentId: 'doc-1',
      getSlug: () => 'shared-pad',
      stopReconnect: jest.fn(),
      destroyProvider: jest.fn(),
      leaveRealtime: jest.fn().mockResolvedValue(undefined),
      navigate: jest.fn()
    })

    expect(isDocumentEditingLocked()).toBe(true)
    expect(lifecycle.applyStateless({ type: 'readOnly', state: false })).toEqual({
      readOnlyChanged: true
    })
    expect(useStore.getState().settings.authorizedScope).toBeNull()
    expect(isDocumentEditingLocked()).toBe(false)

    // Turning readOnly ON locks non-owners, keeps owner unlocked.
    expect(lifecycle.applyStateless({ type: 'readOnly', state: true })).toEqual({
      readOnlyChanged: true
    })
    expect(useStore.getState().settings.authorizedScope).toBe('readonly')
    expect(isDocumentEditingLocked()).toBe(true)

    authStore.setState({ profile: fakeProfile('owner-1'), session: fakeSession('owner-1') })
    useStore.getState().setWorkspaceSetting('authorizedScope', 'read-write')
    lifecycle.applyStateless({ type: 'readOnly', state: true })
    expect(useStore.getState().settings.authorizedScope).toBe('read-write')
    expect(isDocumentEditingLocked()).toBe(false)

    lifecycle.dispose()
  })

  it('enforces legacy private: true priority order (owner -> keptUserIds -> storedGrantRole -> exit)', async () => {
    const navigate = jest.fn()
    const stopReconnect = jest.fn()
    const destroyProvider = jest.fn()
    const leaveRealtime = jest.fn().mockResolvedValue(undefined)

    // (a) Owner is never evicted.
    authStore.setState({ profile: fakeProfile('owner-1'), session: fakeSession('owner-1') })
    let lifecycle = createOpenDocumentAccessLifecycle({
      documentId: 'doc-1',
      getSlug: () => 'shared-pad',
      stopReconnect,
      destroyProvider,
      leaveRealtime,
      navigate
    })
    lifecycle.applyStateless({ type: 'private', state: true, ownerId: 'owner-1' })
    expect(stopReconnect).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
    lifecycle.dispose()

    // (b1) Explicit keptUserIds containing caller keeps grantee & refreshes metadata.
    authStore.setState({ profile: fakeProfile('peer-2'), session: fakeSession('peer-2') })
    jest
      .mocked(fetchDocument)
      .mockResolvedValueOnce(
        makeMetadata({ generalAccess: 'invite', isPrivate: true, storedGrantRole: 'edit' })
      )
    lifecycle = createOpenDocumentAccessLifecycle({
      documentId: 'doc-1',
      getSlug: () => 'shared-pad',
      stopReconnect,
      destroyProvider,
      leaveRealtime,
      navigate
    })
    lifecycle.applyStateless({
      type: 'private',
      state: true,
      ownerId: 'owner-1',
      keptUserIds: ['peer-2']
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(stopReconnect).not.toHaveBeenCalled()
    expect(fetchDocument).toHaveBeenCalledTimes(1)
    lifecycle.dispose()

    // (b2) Explicit keptUserIds EXCLUDING caller evicts immediately even if stale storedGrantRole is present.
    useStore
      .getState()
      .setWorkspaceSetting(
        'metadata',
        makeMetadata({ storedGrantRole: 'edit', effectiveRole: 'edit' })
      )
    lifecycle = createOpenDocumentAccessLifecycle({
      documentId: 'doc-1',
      getSlug: () => 'shared-pad',
      stopReconnect,
      destroyProvider,
      leaveRealtime,
      navigate
    })
    lifecycle.applyStateless({
      type: 'private',
      state: true,
      ownerId: 'owner-1',
      keptUserIds: ['other-kept']
    })
    await new Promise((r) => setTimeout(r, 0))
    expect(stopReconnect).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenCalledWith('/shared-pad')
    lifecycle.dispose()

    // (c) Legacy frame without keptUserIds preserves active grantee (storedGrantRole != null) via fail-closed refresh.
    stopReconnect.mockClear()
    navigate.mockClear()
    jest.mocked(fetchDocument).mockClear()
    jest
      .mocked(fetchDocument)
      .mockRejectedValueOnce(new DocumentFetchError('Document is private', { status: 403 }))
    useStore.getState().setWorkspaceSettings({
      metadata: makeMetadata({ storedGrantRole: 'comment', effectiveRole: 'comment' }),
      accessRemoved: false
    })
    lifecycle = createOpenDocumentAccessLifecycle({
      documentId: 'doc-1',
      getSlug: () => 'shared-pad',
      stopReconnect,
      destroyProvider,
      leaveRealtime,
      navigate
    })
    lifecycle.applyStateless({ type: 'private', state: true, ownerId: 'owner-1' })
    expect(navigate).not.toHaveBeenCalled()
    await Promise.resolve()
    await Promise.resolve()
    // Fail-closed 403 from refresh triggers blocking eviction.
    expect(useStore.getState().settings.accessRemoved).toBe(true)
    expect(stopReconnect).toHaveBeenCalledTimes(1)
    lifecycle.dispose()

    // (d) Ungranted viewer hard-exits immediately.
    stopReconnect.mockClear()
    navigate.mockClear()
    useStore.getState().setWorkspaceSettings({
      metadata: makeMetadata({ storedGrantRole: null, effectiveRole: 'edit' }),
      accessRemoved: false
    })
    lifecycle = createOpenDocumentAccessLifecycle({
      documentId: 'doc-1',
      getSlug: () => 'shared-pad',
      stopReconnect,
      destroyProvider,
      leaveRealtime,
      navigate
    })
    lifecycle.applyStateless({ type: 'private', state: true, ownerId: 'owner-1' })
    await new Promise((r) => setTimeout(r, 0))
    expect(stopReconnect).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenCalledWith('/shared-pad')
    lifecycle.dispose()
  })

  it('awaits live persistence wipe with timeout guard and fallback deleteDatabase on exitSealed', async () => {
    jest.useFakeTimers()
    const order: string[] = []
    let resolveClear!: () => void
    const clearData = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveClear = () => {
            order.push('clearData:done')
            resolve()
          }
        })
    )
    const stopReconnect = jest.fn(() => order.push('stopReconnect'))
    const destroyProvider = jest.fn(() => order.push('destroyProvider'))
    const leaveRealtime = jest.fn(async () => {
      order.push('leaveRealtime')
    })
    const navigate = jest.fn((to: string) => order.push(`navigate:${to}`))

    const lifecycle = createOpenDocumentAccessLifecycle({
      documentId: 'doc-1',
      getSlug: () => 'shared-pad',
      persistence: { clearData },
      stopReconnect,
      destroyProvider,
      leaveRealtime,
      navigate
    })

    const exitPromise = lifecycle.exitSealed('/')
    expect(order).toEqual(['stopReconnect', 'destroyProvider', 'leaveRealtime'])
    expect(useStore.getState().settings.hocuspocusProvider).toBeNull()
    expect(navigate).not.toHaveBeenCalled()

    resolveClear()
    await exitPromise
    expect(order).toEqual([
      'stopReconnect',
      'destroyProvider',
      'leaveRealtime',
      'clearData:done',
      'navigate:/'
    ])
    expect(jest.getTimerCount()).toBe(0)
    lifecycle.dispose()

    // Stalled IDB navigates after SEALED_IDB_WIPE_TIMEOUT_MS.
    const stalledNav = jest.fn()
    const stalledLifecycle = createOpenDocumentAccessLifecycle({
      documentId: 'doc-stalled',
      getSlug: () => 'stalled',
      persistence: { clearData: jest.fn(() => new Promise<void>(() => {})) },
      stopReconnect: jest.fn(),
      destroyProvider: jest.fn(),
      leaveRealtime: jest.fn().mockResolvedValue(undefined),
      navigate: stalledNav
    })
    const stalledPromise = stalledLifecycle.exitSealed('/stalled')
    jest.advanceTimersByTime(SEALED_IDB_WIPE_TIMEOUT_MS - 1)
    await Promise.resolve()
    expect(stalledNav).not.toHaveBeenCalled()
    jest.advanceTimersByTime(1)
    await stalledPromise
    expect(stalledNav).toHaveBeenCalledWith('/stalled')
    stalledLifecycle.dispose()
  })

  it('evicts on 4409, exits Full Chat Mode, wipes live IDB, and blocks via alertdialog until cleanup settles', async () => {
    headingChat.open({ kind: 'heading', headingId: 'heading-1' })
    expect(headingChat.setLayout('full')).toBe(true)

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

    const lifecycle = createOpenDocumentAccessLifecycle({
      documentId: 'doc-evict',
      getSlug: () => 'evicted-pad',
      persistence: { clearData },
      stopReconnect,
      destroyProvider,
      leaveRealtime,
      closeChat: () => headingChat.close('access-revoked')
    })

    let evictionPromise!: Promise<void>
    act(() => {
      evictionPromise = lifecycle.evictRemovedAccess()
    })

    expect(useStore.getState().settings.accessRemoved).toBe(true)
    expect(useStore.getState().settings.hocuspocusProvider).toBeNull()
    expect(stopReconnect).toHaveBeenCalledTimes(1)
    expect(destroyProvider).toHaveBeenCalledTimes(1)
    expect(clearData).toHaveBeenCalledTimes(1)
    expect(leaveRealtime).toHaveBeenCalledWith('doc-evict')
    expect(useDesktopPadGeometry.getState().effectiveLayout).toBe('closed')
    expect(selectDockedHeadingId(useChatWindowsStore.getState())).toBeUndefined()

    const navigate = jest.fn()
    const dialogView = render(<AccessRemovedDialog open navigate={navigate} />)
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    expect(overlayRegistry.hasLayer('modal')).toBe(true)

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByRole('alertdialog')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Go to my documents' }))
    expect(navigate).not.toHaveBeenCalled()

    await act(async () => {
      resolveClear()
      await evictionPromise
      await Promise.resolve()
    })

    expect(navigate).toHaveBeenCalledWith('/')
    dialogView.unmount()
    lifecycle.dispose()
    expect(overlayRegistry.hasLayer('modal')).toBe(false)
  })

  it('retries 4410 once on transient error, clears pendingAccessRefreshRole on terminal failure, and exits on 404/410', async () => {
    jest.useFakeTimers()
    const navigate = jest.fn()
    const lifecycle = createOpenDocumentAccessLifecycle({
      documentId: 'doc-1',
      getSlug: () => 'shared-pad',
      stopReconnect: jest.fn(),
      destroyProvider: jest.fn(),
      leaveRealtime: jest.fn().mockResolvedValue(undefined),
      navigate
    })

    // Transient 503 followed by terminal 503 clears pendingAccessRefreshRole so a later 4410 does not toast a stale diff.
    lifecycle.captureRoleBeforeAccessShift()
    jest
      .mocked(fetchDocument)
      .mockRejectedValueOnce(new DocumentFetchError('Unavailable', { status: 503 }))
      .mockRejectedValueOnce(new DocumentFetchError('Unavailable', { status: 503 }))

    await lifecycle.refreshAccessAfterShift()
    expect(fetchDocument).toHaveBeenCalledTimes(1)
    expect(jest.getTimerCount()).toBe(1)

    jest.advanceTimersByTime(ACCESS_REFRESH_RETRY_DELAY_MS)
    await Promise.resolve()
    await Promise.resolve()
    expect(fetchDocument).toHaveBeenCalledTimes(2)
    expect(jest.getTimerCount()).toBe(0)
    expect(toast.Info).not.toHaveBeenCalled()

    // Subsequent 4410 with same role after terminal failure must capture fresh role and not toast stale diff.
    useStore.getState().setWorkspaceSetting('metadata', makeMetadata({ effectiveRole: 'view' }))
    lifecycle.captureRoleBeforeAccessShift()
    jest.mocked(fetchDocument).mockResolvedValueOnce(makeMetadata({ effectiveRole: 'view' }))
    await lifecycle.refreshAccessAfterShift()
    expect(toast.Info).not.toHaveBeenCalled()

    // 410 Gone exits to '/'.
    jest
      .mocked(fetchDocument)
      .mockRejectedValueOnce(new DocumentFetchError('Purged', { status: 410 }))
    const terminated = await lifecycle.refreshAccessAfterShift()
    expect(terminated).toBe(true)
    await jest.runAllTimersAsync()
    expect(navigate).toHaveBeenCalledWith('/')
    lifecycle.dispose()

    // Disposing while a retry timer is armed cancels the timer cleanly (zero leaks).
    const disposableLifecycle = createOpenDocumentAccessLifecycle({
      documentId: 'doc-dispose',
      getSlug: () => 'shared-pad',
      stopReconnect: jest.fn(),
      destroyProvider: jest.fn(),
      leaveRealtime: jest.fn().mockResolvedValue(undefined),
      navigate: jest.fn()
    })
    jest
      .mocked(fetchDocument)
      .mockRejectedValueOnce(new DocumentFetchError('Unavailable', { status: 503 }))
    await disposableLifecycle.refreshAccessAfterShift()
    expect(jest.getTimerCount()).toBe(1)
    disposableLifecycle.dispose()
    expect(jest.getTimerCount()).toBe(0)
  })

  it('handles leaveOpenDocument for Invite only, concurrent 4409 race, public open pad, and closed pad', async () => {
    const clearData = jest.fn().mockResolvedValue(undefined)
    const stopReconnect = jest.fn()
    const destroyProvider = jest.fn()
    const leaveRealtime = jest.fn().mockResolvedValue(undefined)

    // 1. Open Invite-only voluntary leave suppresses AccessRemovedDialog even if 4409 races ahead of HTTP 200.
    useStore.getState().setWorkspaceSettings({
      metadata: makeMetadata({
        generalAccess: 'invite',
        isPrivate: true,
        storedGrantRole: 'edit',
        effectiveRole: 'edit'
      }),
      accessRemoved: false
    })
    let lifecycle = createOpenDocumentAccessLifecycle({
      documentId: 'doc-1',
      getSlug: () => 'shared-pad',
      persistence: { clearData },
      stopReconnect,
      destroyProvider,
      leaveRealtime
    })
    const inviteRes = await leaveOpenDocument({
      documentId: 'doc-1',
      isInviteOnly: true,
      revokeGrant: async () => {
        // Server 4409 arrives before HTTP 200 resolves.
        await lifecycle.evictRemovedAccess()
      }
    })
    expect(inviteRes).toEqual({ wasOpen: true, lostOpenAccess: true })
    expect(useStore.getState().settings.accessRemoved).toBe(false)
    expect(clearData).toHaveBeenCalledTimes(1)
    expect(stopReconnect).toHaveBeenCalledTimes(1)
    expect(leaveRealtime).toHaveBeenCalledWith('doc-1')
    lifecycle.dispose()

    // 2. Concurrent revoke race: 4409 arrives AND revokeGrant throws -> promotes to blocking AccessRemovedDialog.
    clearData.mockClear()
    stopReconnect.mockClear()
    lifecycle = createOpenDocumentAccessLifecycle({
      documentId: 'doc-1',
      getSlug: () => 'shared-pad',
      persistence: { clearData },
      stopReconnect,
      destroyProvider,
      leaveRealtime
    })
    await expect(
      leaveOpenDocument({
        documentId: 'doc-1',
        isInviteOnly: true,
        revokeGrant: async () => {
          await lifecycle.evictRemovedAccess()
          throw new Error('network failed')
        }
      })
    ).rejects.toThrow('network failed')
    expect(useStore.getState().settings.accessRemoved).toBe(true)
    lifecycle.dispose()

    // 3. Open public pad: never wipes live IDB, clears storedGrantRole, refreshes access.
    clearData.mockClear()
    stopReconnect.mockClear()
    useStore.getState().setWorkspaceSettings({
      metadata: makeMetadata({
        generalAccess: 'view',
        isPrivate: false,
        readOnly: true,
        storedGrantRole: 'edit',
        effectiveRole: 'edit'
      }),
      accessRemoved: false
    })
    jest.mocked(fetchDocument).mockResolvedValueOnce(
      makeMetadata({
        generalAccess: 'view',
        isPrivate: false,
        readOnly: true,
        storedGrantRole: null,
        effectiveRole: 'view'
      })
    )
    lifecycle = createOpenDocumentAccessLifecycle({
      documentId: 'doc-1',
      getSlug: () => 'shared-pad',
      persistence: { clearData },
      stopReconnect,
      destroyProvider,
      leaveRealtime
    })
    const publicRes = await leaveOpenDocument({
      documentId: 'doc-1',
      isInviteOnly: false,
      revokeGrant: async () => {}
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(publicRes).toEqual({ wasOpen: true, lostOpenAccess: false })
    expect(clearData).not.toHaveBeenCalled()
    expect(stopReconnect).not.toHaveBeenCalled()
    expect(useStore.getState().settings.metadata.storedGrantRole).toBeNull()
    expect(selectCanComment(useStore.getState().settings, 'peer-2')).toBe(false)
    lifecycle.dispose()

    // 4. Closed pad (different documentId): wipes closed IDB by name without touching active pad.
    const deleteDatabase = jest.fn(() => {
      const req: { onsuccess?: () => void } = {}
      queueMicrotask(() => req.onsuccess?.())
      return req
    })
    Object.defineProperty(window, 'indexedDB', {
      configurable: true,
      value: { deleteDatabase }
    })
    const closedRes = await leaveOpenDocument({
      documentId: 'doc-other',
      isInviteOnly: true,
      revokeGrant: async () => {}
    })
    expect(closedRes).toEqual({ wasOpen: false, lostOpenAccess: true })
    expect(deleteDatabase).toHaveBeenCalledWith('doc-other')
  })

  it('keeps authorizedScope fail-closed when providerScope is still readonly after access refresh', async () => {
    let providerScope: string | null | undefined = 'readonly'
    useStore.getState().setWorkspaceSettings({
      metadata: makeMetadata({ effectiveRole: 'comment', generalAccess: 'comment' }),
      authorizedScope: 'readonly'
    })

    const lifecycle = createOpenDocumentAccessLifecycle({
      documentId: 'doc-1',
      getSlug: () => 'shared-pad',
      getAuthorizedScope: () => providerScope,
      stopReconnect: jest.fn(),
      destroyProvider: jest.fn(),
      leaveRealtime: jest.fn().mockResolvedValue(undefined)
    })

    // Fresh REST metadata promotes role to 'edit', but WS socket is still 'readonly' -> stay locked.
    jest
      .mocked(fetchDocument)
      .mockResolvedValueOnce(makeMetadata({ effectiveRole: 'edit', generalAccess: 'edit' }))
    await lifecycle.refreshAccessAfterShift()
    expect(useStore.getState().settings.authorizedScope).toBe('readonly')
    expect(isDocumentEditingLocked()).toBe(true)

    // Once WS socket reconnects with 'read-write', refresh unlocks cleanly.
    providerScope = 'read-write'
    jest
      .mocked(fetchDocument)
      .mockResolvedValueOnce(makeMetadata({ effectiveRole: 'edit', generalAccess: 'edit' }))
    await lifecycle.refreshAccessAfterShift()
    expect(useStore.getState().settings.authorizedScope).toBe('read-write')
    expect(isDocumentEditingLocked()).toBe(false)

    // When providerScope is null (not 'readonly'), unlocking from 'readonly' clears the lock.
    providerScope = null
    useStore.getState().setWorkspaceSetting('authorizedScope', 'readonly')
    jest
      .mocked(fetchDocument)
      .mockResolvedValueOnce(makeMetadata({ effectiveRole: 'edit', generalAccess: 'edit' }))
    await lifecycle.refreshAccessAfterShift()
    expect(useStore.getState().settings.authorizedScope).toBeNull()
    expect(isDocumentEditingLocked()).toBe(false)

    lifecycle.dispose()
  })
})
