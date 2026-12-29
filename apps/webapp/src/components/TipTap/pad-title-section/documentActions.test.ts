import { padSurfaceOpener, registerPadSurfaceHost } from '@services/padSurfaceOpener'
import { useStore, type Workspace } from '@stores'
import type { Editor } from '@tiptap/core'

import {
  buildDocumentActions,
  flattenDocumentActions,
  waitForProviderSync
} from './documentActions'

const OWNER_ID = '11111111-1111-4111-8111-111111111111'
const GRANTEE_ID = '22222222-2222-4222-8222-222222222222'

const fakeEditor = { isDestroyed: false, isEmpty: false } as unknown as Editor

function makeSettings(overrides: Partial<Workspace> = {}): Workspace {
  const base: Workspace = {
    metadata: {
      documentId: 'doc-1',
      slug: 'roadmap',
      title: 'Roadmap',
      keywords: [],
      isPrivate: false,
      readOnly: false,
      generalAccess: 'edit',
      effectiveRole: 'owner',
      storedGrantRole: null,
      ownerId: OWNER_ID,
      docClientId: 'public.doc-1'
    },
    providerStatus: 'saved',
    lastSavedAt: null,
    padMode: 'editing',
    fullRead: false,
    editor: {
      instance: fakeEditor as never,
      providerSyncing: false,
      loading: false,
      selectionPos: 0,
      filterResult: { sortedSlugs: [] },
      isMobile: false,
      isEditable: true
    },
    authorizedScope: null,
    accessRemoved: false,
    isAuthServiceAvailable: true,
    workspaceJoin: 'joined'
  }
  return {
    ...base,
    ...overrides,
    metadata: { ...base.metadata, ...(overrides.metadata ?? {}) },
    editor: { ...base.editor, ...(overrides.editor ?? {}) }
  }
}

const membership = {
  isFavorite: false,
  onToggleFavorite: jest.fn(),
  isFollowing: false,
  canToggleFollow: true,
  onToggleFollow: jest.fn()
}

describe('buildDocumentActions', () => {
  const initialWorkspace = useStore.getState().settings

  afterEach(() => {
    padSurfaceOpener.resetHosts()
    useStore.setState({ settings: initialWorkspace })
  })

  it('excludes header and Share actions from Title menu while exposing them in CommandJump', () => {
    registerPadSurfaceHost('documentSettings', jest.fn())
    const settings = makeSettings()

    const menuIds = buildDocumentActions({
      ...membership,
      surface: 'titleMenu',
      settings,
      callerUserId: OWNER_ID,
      isMobile: false
    }).map((item) => item.id)

    expect(menuIds).toContain('rename')
    expect(menuIds).toContain('favorite')
    expect(menuIds).toContain('follow')
    expect(menuIds).not.toContain('details')
    expect(menuIds).not.toContain('version-history')
    expect(menuIds).toContain('make-a-copy')
    expect(menuIds).toContain('download')
    expect(menuIds).toContain('replace-with-file')
    expect(menuIds).toContain('copy-rich-text')
    expect(menuIds).toContain('print')
    expect(menuIds).not.toContain('pad-mode-viewing')
    expect(menuIds).toContain('read-full-screen')
    expect(menuIds).toContain('move-to-trash')
    expect(menuIds).not.toContain('copy-link')
    expect(menuIds).not.toContain('copy-invite-link')
    expect(menuIds).not.toContain('show-qr-code')

    const jumpActions = flattenDocumentActions(
      buildDocumentActions({
        ...membership,
        surface: 'commandJump',
        settings,
        callerUserId: OWNER_ID,
        isMobile: false
      })
    )
    const jumpIds = jumpActions.map((item) => item.id)
    expect(jumpIds).toEqual(
      expect.arrayContaining(['details', 'version-history', 'pad-mode-viewing'])
    )
    expect(jumpIds).toContain('copy-link')
    expect(jumpIds).toContain('download-docx')
    expect(jumpIds).toContain('download-md')
    expect(jumpIds).toContain('download-odt')
    expect(jumpIds).not.toContain('download')
    expect(jumpActions.filter((a) => a.featuredInCommandJump).length).toBeLessThanOrEqual(4)

    // The folded header has no buttons for them, so the Title menu takes them back.
    const foldedIds = buildDocumentActions({
      ...membership,
      surface: 'titleMenu',
      settings,
      callerUserId: OWNER_ID,
      isMobile: false,
      headerCollapsed: true
    }).map((item) => item.id)
    expect(foldedIds).toEqual(expect.arrayContaining(['details', 'version-history']))
    expect(foldedIds).not.toContain('pad-mode-viewing')
  })

  it('blocks Replace with a file in Viewing mode while keeping mode switch active', () => {
    const settings = makeSettings({ padMode: 'viewing' })
    const build = (surface: 'titleMenu' | 'commandJump') =>
      buildDocumentActions({
        ...membership,
        surface,
        settings,
        callerUserId: OWNER_ID,
        isMobile: false
      }).map((item) => item.id)

    expect(build('titleMenu')).not.toContain('replace-with-file')
    expect(build('commandJump')).toContain('pad-mode-editing')
  })

  it('allows Favorite for active grantees, hides Rename and Move to trash, and hides Favorite for pure Joined visitors', () => {
    const granteeSettings = makeSettings({
      metadata: {
        ...makeSettings().metadata,
        effectiveRole: 'edit',
        storedGrantRole: 'edit'
      }
    })
    const granteeIds = buildDocumentActions({
      ...membership,
      surface: 'titleMenu',
      settings: granteeSettings,
      callerUserId: GRANTEE_ID,
      isMobile: false
    }).map((item) => item.id)

    expect(granteeIds).toContain('favorite')
    expect(granteeIds).toContain('follow')
    expect(granteeIds).not.toContain('rename')
    expect(granteeIds).not.toContain('move-to-trash')

    const joinedVisitorSettings = makeSettings({
      metadata: {
        ...makeSettings().metadata,
        effectiveRole: 'edit',
        storedGrantRole: null
      }
    })
    const joinedIds = buildDocumentActions({
      ...membership,
      surface: 'titleMenu',
      settings: joinedVisitorSettings,
      callerUserId: GRANTEE_ID,
      isMobile: false
    }).map((item) => item.id)

    expect(joinedIds).not.toContain('favorite')
    expect(joinedIds).toContain('follow')
    expect(joinedIds).not.toContain('rename')
    expect(joinedIds).not.toContain('move-to-trash')
  })

  it('allows Rename on ownerless Open documents and blocks Replace/Viewing mode on view-only pads', () => {
    const openDocSettings = makeSettings({
      metadata: {
        ...makeSettings().metadata,
        ownerId: null,
        effectiveRole: 'edit',
        storedGrantRole: null
      }
    })
    const openIds = buildDocumentActions({
      ...membership,
      surface: 'titleMenu',
      settings: openDocSettings,
      callerUserId: undefined,
      isMobile: false
    }).map((item) => item.id)

    expect(openIds).toContain('rename')
    expect(openIds).not.toContain('favorite')
    expect(openIds).not.toContain('follow')
    expect(openIds).not.toContain('move-to-trash')

    const viewOnlySettings = makeSettings({
      metadata: {
        ...makeSettings().metadata,
        generalAccess: 'view',
        effectiveRole: 'view',
        storedGrantRole: null
      }
    })
    const viewIds = buildDocumentActions({
      ...membership,
      surface: 'titleMenu',
      settings: viewOnlySettings,
      callerUserId: GRANTEE_ID,
      isMobile: false
    }).map((item) => item.id)

    expect(viewIds).not.toContain('replace-with-file')
    const viewJumpIds = buildDocumentActions({
      ...membership,
      surface: 'commandJump',
      settings: viewOnlySettings,
      callerUserId: GRANTEE_ID,
      isMobile: false
    }).map((item) => item.id)
    expect(viewJumpIds).not.toContain('pad-mode-viewing')
    expect(viewJumpIds).not.toContain('pad-mode-editing')
    // Read full screen is available to all desktop readers, including Can view.
    expect(viewIds).toContain('read-full-screen')

    // Mobile omits Read full screen; active fullRead swaps to Exit full screen.
    const mobileIds = buildDocumentActions({
      ...membership,
      surface: 'commandJump',
      settings: viewOnlySettings,
      callerUserId: GRANTEE_ID,
      isMobile: true
    }).map((item) => item.id)
    expect(mobileIds).not.toContain('read-full-screen')

    const activeFullReadIds = buildDocumentActions({
      ...membership,
      surface: 'commandJump',
      settings: makeSettings({ fullRead: true }),
      callerUserId: OWNER_ID,
      isMobile: false
    }).map((item) => item.id)
    expect(activeFullReadIds).toContain('exit-full-read')
    expect(activeFullReadIds).not.toContain('read-full-screen')
    expect(activeFullReadIds).not.toContain('rename')
    expect(activeFullReadIds).not.toContain('replace-with-file')
    expect(activeFullReadIds).not.toContain('pad-mode-viewing')
  })

  it('offers Replace on the phone only with body edit permission', () => {
    const phoneIds = (role: 'edit' | 'comment' | 'view') =>
      buildDocumentActions({
        ...membership,
        surface: 'titleMenu',
        settings: makeSettings({
          metadata: {
            ...makeSettings().metadata,
            generalAccess: role,
            effectiveRole: role,
            storedGrantRole: null
          },
          editor: { ...makeSettings().editor, isMobile: true }
        }),
        callerUserId: GRANTEE_ID,
        isMobile: true
      }).map((item) => item.id)

    expect(phoneIds('edit')).toContain('replace-with-file')
    expect(phoneIds('comment')).not.toContain('replace-with-file')
    expect(phoneIds('view')).not.toContain('replace-with-file')
  })

  it('gates Details and Show QR code through padSurfaceOpener (blocking QR on Invite only pads)', () => {
    const onDetails = jest.fn()
    const onQr = jest.fn()
    registerPadSurfaceHost('documentSettings', onDetails)
    registerPadSurfaceHost('presentQr', onQr)

    const publicSettings = makeSettings({
      metadata: { ...makeSettings().metadata, generalAccess: 'edit' }
    })
    useStore.setState({ settings: publicSettings })

    const publicJump = flattenDocumentActions(
      buildDocumentActions({
        ...membership,
        surface: 'commandJump',
        settings: publicSettings,
        callerUserId: OWNER_ID,
        isMobile: false
      })
    )
    expect(publicJump.map((a) => a.id)).toContain('details')
    expect(publicJump.map((a) => a.id)).toContain('show-qr-code')

    publicJump.find((a) => a.id === 'show-qr-code')?.run?.()
    expect(onQr).toHaveBeenCalledTimes(1)

    const inviteSettings = makeSettings({
      metadata: { ...makeSettings().metadata, generalAccess: 'invite', isPrivate: true }
    })
    useStore.setState({ settings: inviteSettings })

    const inviteJump = flattenDocumentActions(
      buildDocumentActions({
        ...membership,
        surface: 'commandJump',
        settings: inviteSettings,
        callerUserId: OWNER_ID,
        isMobile: false
      })
    )
    expect(inviteJump.map((a) => a.id)).toContain('details')
    expect(inviteJump.map((a) => a.id)).not.toContain('show-qr-code')
  })

  it('enforces #832 disableViewerExport and allowVisitorCopy across Title menu and CommandJump', () => {
    const blockedViewerSettings = makeSettings({
      metadata: {
        ...makeSettings().metadata,
        generalAccess: 'view',
        effectiveRole: 'view',
        storedGrantRole: null,
        disableViewerExport: true,
        allowVisitorCopy: true
      }
    })
    const blockedMenuIds = buildDocumentActions({
      ...membership,
      surface: 'titleMenu',
      settings: blockedViewerSettings,
      callerUserId: GRANTEE_ID,
      isMobile: false
    }).map((item) => item.id)
    expect(blockedMenuIds).not.toContain('make-a-copy')
    expect(blockedMenuIds).not.toContain('download')
    expect(blockedMenuIds).not.toContain('copy-rich-text')
    expect(blockedMenuIds).not.toContain('print')

    const blockedJumpIds = flattenDocumentActions(
      buildDocumentActions({
        ...membership,
        surface: 'commandJump',
        settings: blockedViewerSettings,
        callerUserId: GRANTEE_ID,
        isMobile: false
      })
    ).map((item) => item.id)
    expect(blockedJumpIds).not.toContain('make-a-copy')
    expect(blockedJumpIds).not.toContain('download-docx')
    expect(blockedJumpIds).not.toContain('download-md')
    expect(blockedJumpIds).not.toContain('download-odt')
    expect(blockedJumpIds).not.toContain('copy-rich-text')
    expect(blockedJumpIds).not.toContain('print')

    // Elevated Can edit grantee on the same public view doc is never blocked.
    const elevatedSettings = makeSettings({
      metadata: {
        ...makeSettings().metadata,
        generalAccess: 'view',
        effectiveRole: 'edit',
        storedGrantRole: 'edit',
        disableViewerExport: true,
        allowVisitorCopy: false
      }
    })
    const elevatedMenuIds = buildDocumentActions({
      ...membership,
      surface: 'titleMenu',
      settings: elevatedSettings,
      callerUserId: GRANTEE_ID,
      isMobile: false
    }).map((item) => item.id)
    expect(elevatedMenuIds).toContain('make-a-copy')
    expect(elevatedMenuIds).toContain('download')
    expect(elevatedMenuIds).toContain('copy-rich-text')
    expect(elevatedMenuIds).toContain('print')

    // allowVisitorCopy=false alone hides Make a copy for Can view while keeping Download/Print.
    const noVisitorCopySettings = makeSettings({
      metadata: {
        ...makeSettings().metadata,
        generalAccess: 'view',
        effectiveRole: 'view',
        storedGrantRole: null,
        disableViewerExport: false,
        allowVisitorCopy: false
      }
    })
    const noCopyIds = buildDocumentActions({
      ...membership,
      surface: 'titleMenu',
      settings: noVisitorCopySettings,
      callerUserId: GRANTEE_ID,
      isMobile: false
    }).map((item) => item.id)
    expect(noCopyIds).not.toContain('make-a-copy')
    expect(noCopyIds).toContain('download')
    expect(noCopyIds).toContain('copy-rich-text')
    expect(noCopyIds).toContain('print')
  })
})

describe('waitForProviderSync (#967)', () => {
  type Listener = (payload?: { number?: number }) => void

  const makeMockProvider = (unsynced: number) => {
    const listeners = new Map<string, Set<Listener>>()
    const provider = {
      unsyncedChanges: unsynced,
      get hasUnsyncedChanges() {
        return provider.unsyncedChanges > 0
      },
      on: jest.fn((event: string, listener: Listener) => {
        const set = listeners.get(event) ?? new Set<Listener>()
        set.add(listener)
        listeners.set(event, set)
      }),
      off: jest.fn((event: string, listener: Listener) => {
        listeners.get(event)?.delete(listener)
      }),
      emit(event: string, payload?: { number?: number }) {
        for (const fn of [...(listeners.get(event) ?? [])]) fn(payload)
      },
      listenerCount(event: string) {
        return listeners.get(event)?.size ?? 0
      }
    }
    return provider
  }

  it('resolves right away without subscribing when synced or disconnected', async () => {
    const synced = makeMockProvider(0)
    await waitForProviderSync(synced, 'saved', 500)
    expect(synced.on).not.toHaveBeenCalled()

    const offline = makeMockProvider(2)
    await waitForProviderSync(offline, 'offline', 500)
    expect(offline.on).not.toHaveBeenCalled()
  })

  it('waits until unsyncedChanges drops to zero and unsubscribes all listeners', async () => {
    const provider = makeMockProvider(2)
    let resolved = false
    const pending = waitForProviderSync(provider, 'saving', 1_000).then(() => {
      resolved = true
    })

    await Promise.resolve()
    expect(resolved).toBe(false)

    provider.unsyncedChanges = 1
    provider.emit('unsyncedChanges', { number: 1 })
    await Promise.resolve()
    expect(resolved).toBe(false)

    provider.unsyncedChanges = 0
    provider.emit('unsyncedChanges', { number: 0 })
    await pending

    expect(resolved).toBe(true)
    expect(provider.listenerCount('unsyncedChanges')).toBe(0)
    expect(provider.listenerCount('disconnect')).toBe(0)
    expect(provider.listenerCount('destroy')).toBe(0)
  })

  it('bounds the wait by timeoutMs and unsubscribes when sync stalls', async () => {
    jest.useFakeTimers()
    try {
      const provider = makeMockProvider(1)
      let resolved = false
      const pending = waitForProviderSync(provider, 'saving', 250).then(() => {
        resolved = true
      })

      jest.advanceTimersByTime(249)
      await Promise.resolve()
      expect(resolved).toBe(false)

      jest.advanceTimersByTime(1)
      await pending

      expect(resolved).toBe(true)
      expect(provider.listenerCount('unsyncedChanges')).toBe(0)
      expect(provider.listenerCount('disconnect')).toBe(0)
      expect(provider.listenerCount('destroy')).toBe(0)
    } finally {
      jest.useRealTimers()
    }
  })
})
