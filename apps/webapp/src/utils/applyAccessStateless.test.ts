import { isDocumentEditingLocked } from '@hooks/isDocumentEditingLocked'
import { authStore, useStore } from '@stores'

import { applyAccessStateless } from './applyAccessStateless'
import { evictRemovedAccessDocument } from './evictRemovedAccessDocument'
import { exitSealedDocument } from './exitSealedDocument'

jest.mock('@stores', () => {
  const { create: createStore } = jest.requireActual<typeof import('zustand')>('zustand')
  const authStore = createStore(() => ({ profile: null as { id: string } | null }))
  const useStore = createStore((set: any) => ({
    settings: {
      metadata: {
        documentId: 'doc-1',
        slug: 'shared-pad',
        title: 'Shared Pad',
        isPrivate: false,
        readOnly: false,
        ownerId: 'owner-1',
        keywords: [],
        docClientId: 'public.doc-1'
      },
      providerStatus: 'saved',
      authorizedScope: null as string | null
    },
    setWorkspaceSetting: (key: string, value: unknown) =>
      set((s: any) => ({ settings: { ...s.settings, [key]: value } }))
  }))
  return { authStore, useStore }
})

jest.mock('./exitSealedDocument', () => ({
  exitSealedDocument: jest.fn().mockResolvedValue(undefined)
}))

jest.mock('./evictRemovedAccessDocument', () => ({
  evictRemovedAccessDocument: jest.fn().mockResolvedValue(undefined)
}))

beforeEach(() => {
  jest.clearAllMocks()
  authStore.setState({ profile: { id: 'peer-2' } as any })
  useStore.setState({
    settings: {
      metadata: {
        documentId: 'doc-1',
        slug: 'shared-pad',
        title: 'Shared Pad',
        isPrivate: false,
        readOnly: true,
        ownerId: 'owner-1',
        keywords: [],
        docClientId: 'public.doc-1'
      },
      providerStatus: 'saved',
      authorizedScope: 'readonly'
    } as any
  })
})

describe('applyAccessStateless', () => {
  it('clears stale readonly authorizedScope when readOnly flips false so editing unlocks immediately', () => {
    expect(isDocumentEditingLocked()).toBe(true)

    applyAccessStateless({
      documentId: 'doc-1',
      slug: 'shared-pad',
      data: { type: 'readOnly', state: false },
      stopReconnect: jest.fn(),
      destroyProvider: jest.fn()
    })

    expect(useStore.getState().settings.metadata.readOnly).toBe(false)
    expect(useStore.getState().settings.authorizedScope).toBeNull()
    expect(isDocumentEditingLocked()).toBe(false)
  })

  it('sets authorizedScope to readonly on readOnly true for non-owners while keeping the owner editable', () => {
    useStore.setState({
      settings: {
        ...useStore.getState().settings,
        metadata: { ...useStore.getState().settings.metadata, readOnly: false },
        authorizedScope: 'read-write'
      }
    })

    applyAccessStateless({
      documentId: 'doc-1',
      slug: 'shared-pad',
      data: { type: 'readOnly', state: true },
      stopReconnect: jest.fn(),
      destroyProvider: jest.fn()
    })

    expect(useStore.getState().settings.authorizedScope).toBe('readonly')
    expect(isDocumentEditingLocked()).toBe(true)

    // Owner keeps read-write scope and remains editable when readOnly turns on.
    authStore.setState({ profile: { id: 'owner-1' } as any })
    useStore.setState({
      settings: {
        ...useStore.getState().settings,
        metadata: { ...useStore.getState().settings.metadata, readOnly: false },
        authorizedScope: 'read-write'
      }
    })

    applyAccessStateless({
      documentId: 'doc-1',
      slug: 'shared-pad',
      data: { type: 'readOnly', state: true },
      stopReconnect: jest.fn(),
      destroyProvider: jest.fn()
    })

    expect(useStore.getState().settings.authorizedScope).toBe('read-write')
    expect(isDocumentEditingLocked()).toBe(false)
  })

  it('forwards documentId and persistence to exitSealedDocument on private and deleted evictions', () => {
    const persistence = { clearData: jest.fn().mockResolvedValue(undefined) }
    const stopReconnect = jest.fn()
    const destroyProvider = jest.fn()

    applyAccessStateless({
      documentId: 'doc-1',
      slug: 'shared-pad',
      data: { type: 'private', state: true, ownerId: 'owner-1' },
      persistence,
      stopReconnect,
      destroyProvider
    })

    expect(exitSealedDocument).toHaveBeenCalledWith({
      to: '/shared-pad',
      documentId: 'doc-1',
      persistence,
      stopReconnect,
      destroyProvider
    })

    applyAccessStateless({
      documentId: 'doc-1',
      slug: 'shared-pad',
      data: { type: 'deleted', state: true },
      persistence,
      stopReconnect,
      destroyProvider
    })

    expect(exitSealedDocument).toHaveBeenLastCalledWith({
      to: '/',
      documentId: 'doc-1',
      persistence,
      stopReconnect,
      destroyProvider
    })
  })

  it('evicts the open document via evictRemovedAccessDocument on accessRemoved stateless frames', () => {
    const persistence = { clearData: jest.fn().mockResolvedValue(undefined) }
    const stopReconnect = jest.fn()
    const destroyProvider = jest.fn()

    applyAccessStateless({
      documentId: 'doc-1',
      slug: 'shared-pad',
      data: { type: 'accessRemoved' },
      persistence,
      stopReconnect,
      destroyProvider
    })

    expect(evictRemovedAccessDocument).toHaveBeenCalledWith({
      documentId: 'doc-1',
      persistence,
      stopReconnect,
      destroyProvider
    })
    expect(exitSealedDocument).not.toHaveBeenCalled()
  })
})
