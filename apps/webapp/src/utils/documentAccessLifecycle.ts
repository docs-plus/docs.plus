import { useChatMediaGalleryStore } from '@components/chatroom/stores/chatMediaGalleryStore'
import * as toast from '@components/toast'
import { padUrlCore } from '@docs.plus/pad-url'
import { useSheetStore, useStore } from '@stores'
import {
  type DocumentAgentAccessPolicy,
  DocumentFetchError,
  type DocumentMetadata,
  fetchDocument
} from '@utils/fetchDocument'
import { supabaseClient } from '@utils/supabase'
import { leaveDocumentRealtimeChannels } from '@utils/supabase/subscribePrivateTopic'

import {
  canEditDocument,
  type DocumentEffectiveRole,
  formatAccessRoleLabel,
  getCallerUserId,
  isDocumentOwner,
  resolveEffectiveRole,
  resolveGeneralAccess
} from './documentAccessPolicy'
import { adoptDocumentSlug, adoptOwner, patchOpenPadMetadata } from './openPadMetadata'

export { adoptDocumentSlug, adoptOwner }

export const SEALED_IDB_WIPE_TIMEOUT_MS = 500
export const ACCESS_REFRESH_RETRY_DELAY_MS = 1_500
const MAX_ACCESS_REFRESH_RETRIES = 1

export interface ClearableMirror {
  clearData: () => Promise<unknown>
}

const VALID_AGENT_ACCESS_POLICIES = new Set<DocumentAgentAccessPolicy>([
  'owner_only',
  'collaborators_edit',
  'read_only',
  'disabled'
])

export type AccessStatelessPayload = {
  type?: string
  state?: boolean
  ownerId?: string | null
  keptUserIds?: string[]
  slug?: string
  disableViewerExport?: boolean
  allowVisitorCopy?: boolean
  agentAccessPolicy?: DocumentAgentAccessPolicy
}

export interface OpenDocumentAccessLifecycleConfig {
  documentId: string
  getSlug: () => string
  persistence?: ClearableMirror | null
  stopReconnect: () => void
  destroyProvider: () => void
  getAuthorizedScope?: () => string | null | undefined
  closeChat?: () => void
  leaveRealtime?: (documentId?: string) => Promise<void>
  navigate?: (to: string) => void
  onSlugChanged?: (nextSlug: string) => void
  timeoutMs?: number
}

export interface OpenDocumentAccessLifecycle {
  readonly documentId: string
  isDisposed: () => boolean
  isTerminated: () => boolean
  captureRoleBeforeAccessShift: () => void
  refreshAccessAfterShift: (options?: { silent?: boolean }) => Promise<boolean>
  applyStateless: (data: AccessStatelessPayload) => { readOnlyChanged: boolean }
  evictRemovedAccess: () => Promise<void>
  exitSealed: (to: string) => Promise<void>
  leaveVoluntarily: (args: {
    isInviteOnly?: boolean
    revokeGrant: () => Promise<void>
  }) => Promise<{ wasOpen: true; lostOpenAccess: boolean }>
  dispose: () => void
}

function resolveNextAuthorizedScope(
  nextRole: DocumentEffectiveRole,
  currentScope: string | null | undefined,
  providerScope: string | null | undefined
): string | null | undefined {
  if (!canEditDocument(nextRole) || providerScope === 'readonly') return 'readonly'
  if (currentScope !== 'readonly') return currentScope
  return providerScope === 'read-write' ? 'read-write' : null
}

const defaultNavigate = (to: string) => window.location.assign(to)

let activeSession: OpenDocumentAccessLifecycle | null = null
let pendingAccessRemovalCleanup: Promise<void> | null = null

/** Wait for an active access-removal IndexedDB wipe and Realtime teardown before leaving. */
export async function waitForAccessRemovalCleanup(): Promise<void> {
  await pendingAccessRemovalCleanup
}

function deleteIndexedDatabase(documentId: string): Promise<void> {
  if (
    !documentId ||
    typeof window === 'undefined' ||
    typeof window.indexedDB?.deleteDatabase !== 'function'
  ) {
    return Promise.resolve()
  }

  return new Promise<void>((resolve) => {
    try {
      const request = window.indexedDB.deleteDatabase(documentId)
      request.onsuccess = () => resolve()
      request.onerror = () => resolve()
      request.onblocked = () => resolve()
    } catch {
      resolve()
    }
  })
}

export async function wipeSealedMirror(
  documentId: string | undefined,
  persistence: ClearableMirror | null | undefined,
  timeoutMs = SEALED_IDB_WIPE_TIMEOUT_MS
): Promise<void> {
  const wipe = (async () => {
    if (persistence) {
      try {
        await persistence.clearData()
      } catch {
        // Handled by deleteIndexedDatabase fallback below.
      }
    }
    // y-indexeddb.clearData() does not return its deleteDB() promise, so wait for deletion here too.
    if (documentId) {
      await deleteIndexedDatabase(documentId)
    }
  })()

  let timer: ReturnType<typeof setTimeout> | null = null
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, Math.max(0, timeoutMs))
  })

  try {
    await Promise.race([wipe, timeout])
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

/** Owns live access transitions, `4410` refresh, legacy stateless frames, and terminal teardown. */
export function createOpenDocumentAccessLifecycle(
  config: OpenDocumentAccessLifecycleConfig
): OpenDocumentAccessLifecycle {
  let disposed = false
  let terminated = false
  let selfLeaving = false
  let evictedWhileSelfLeaving = false
  let pendingCleanup: Promise<void> | null = null
  let pendingAccessRefreshRole: DocumentEffectiveRole | null = null
  let accessRefreshSeq = 0
  let accessRefreshRetryTimer: ReturnType<typeof setTimeout> | null = null

  const clearRefreshRetryTimer = () => {
    if (accessRefreshRetryTimer !== null) {
      clearTimeout(accessRefreshRetryTimer)
      accessRefreshRetryTimer = null
    }
  }

  const runTerminalTeardown = (opts: {
    flagAccessRemoved: boolean
    navigateTo?: string
  }): Promise<void> => {
    if (terminated) {
      if (opts.flagAccessRemoved && !useStore.getState().settings.accessRemoved) {
        useStore.getState().setWorkspaceSetting('accessRemoved', true)
        pendingAccessRemovalCleanup = pendingCleanup
      }
      return pendingCleanup ?? Promise.resolve()
    }

    terminated = true
    clearRefreshRetryTimer()
    pendingAccessRefreshRole = null
    accessRefreshSeq += 1

    // Flag removal before provider teardown so no frame flashes SlugPageLoader or SyncErrorCard.
    if (opts.flagAccessRemoved) {
      useStore.getState().setWorkspaceSetting('accessRemoved', true)
    }

    config.stopReconnect()
    config.destroyProvider()
    useStore.getState().setWorkspaceSetting('hocuspocusProvider', null)
    config.closeChat?.()
    useSheetStore.getState().closeSheet()
    useChatMediaGalleryStore.getState().closeGallery()

    const leaveRealtime = config.leaveRealtime ?? leaveDocumentRealtimeChannels
    const cleanup = Promise.all([
      wipeSealedMirror(
        config.documentId,
        config.persistence,
        config.timeoutMs ?? SEALED_IDB_WIPE_TIMEOUT_MS
      ),
      leaveRealtime(config.documentId).catch(() => {})
    ]).then(() => undefined)

    pendingCleanup = cleanup
    if (opts.flagAccessRemoved) {
      pendingAccessRemovalCleanup = cleanup
    }

    if (opts.navigateTo) {
      const target = opts.navigateTo
      return cleanup.then(() => {
        ;(config.navigate ?? defaultNavigate)(target)
      })
    }

    return cleanup
  }

  const evictRemovedAccess = (): Promise<void> => {
    if (disposed) return pendingCleanup ?? Promise.resolve()
    if (selfLeaving) {
      evictedWhileSelfLeaving = true
      return runTerminalTeardown({ flagAccessRemoved: false })
    }
    return runTerminalTeardown({ flagAccessRemoved: true })
  }

  const exitSealed = (to: string): Promise<void> => {
    if (disposed) return pendingCleanup ?? Promise.resolve()
    return runTerminalTeardown({ flagAccessRemoved: false, navigateTo: to })
  }

  const captureRoleBeforeAccessShift = (): void => {
    if (disposed || terminated) return
    clearRefreshRetryTimer()
    if (pendingAccessRefreshRole === null) {
      const { settings } = useStore.getState()
      pendingAccessRefreshRole = resolveEffectiveRole(
        settings.metadata,
        getCallerUserId(),
        settings.authorizedScope
      )
    }
  }

  const runAccessRefresh = async (options: {
    silent?: boolean
    retryCount: number
  }): Promise<boolean> => {
    if (disposed || terminated) return terminated
    clearRefreshRetryTimer()

    const previousRole = options.silent ? null : pendingAccessRefreshRole
    const seq = ++accessRefreshSeq
    try {
      const { data: sessionData } = await supabaseClient.auth.getSession()
      if (disposed || terminated || seq !== accessRefreshSeq) return terminated
      const fresh = await fetchDocument(config.getSlug(), sessionData.session)
      if (disposed || terminated || seq !== accessRefreshSeq) return terminated
      if (!fresh || fresh.documentId !== config.documentId) {
        pendingAccessRefreshRole = null
        return false
      }

      pendingAccessRefreshRole = null
      const callerId = getCallerUserId()
      const nextRole = resolveEffectiveRole(fresh, callerId)
      const nextScope = resolveNextAuthorizedScope(
        nextRole,
        useStore.getState().settings.authorizedScope,
        config.getAuthorizedScope?.()
      )

      useStore.getState().setWorkspaceSettings({
        metadata: fresh,
        authorizedScope: nextScope
      })
      if (previousRole !== null && nextRole !== previousRole) {
        toast.Info(`Your access changed to ${formatAccessRoleLabel(nextRole)}`)
      }
      return false
    } catch (error) {
      if (disposed || terminated || seq !== accessRefreshSeq) return terminated
      if (error instanceof DocumentFetchError) {
        if (error.status === 403) {
          pendingAccessRefreshRole = null
          void evictRemovedAccess()
          return true
        }
        if (error.status === 404 || error.status === 410) {
          pendingAccessRefreshRole = null
          void exitSealed('/')
          return true
        }
      }

      if (options.retryCount < MAX_ACCESS_REFRESH_RETRIES) {
        accessRefreshRetryTimer = setTimeout(() => {
          accessRefreshRetryTimer = null
          void runAccessRefresh({ silent: options.silent, retryCount: options.retryCount + 1 })
        }, ACCESS_REFRESH_RETRY_DELAY_MS)
      } else {
        pendingAccessRefreshRole = null
      }
      return false
    }
  }

  const refreshAccessAfterShift = (options?: { silent?: boolean }): Promise<boolean> =>
    runAccessRefresh({ silent: options?.silent, retryCount: 0 })

  const applyStateless = (data: AccessStatelessPayload): { readOnlyChanged: boolean } => {
    if (disposed || terminated) return { readOnlyChanged: false }

    if (data.type === 'deleted' && data.state === true) {
      // Home, not `/${slug}`: after a purge the slug resolves to nothing, and
      // opening an unknown slug is the document-creation path.
      void exitSealed('/')
      return { readOnlyChanged: false }
    }

    if (data.type === 'accessRemoved') {
      void evictRemovedAccess()
      return { readOnlyChanged: false }
    }

    if (data.type === 'owner') {
      if (typeof data.ownerId === 'string') adoptOwner(config.documentId, data.ownerId)
      return { readOnlyChanged: false }
    }

    if (data.type === 'draftSlug' || data.type === 'slugRenamed') {
      if (typeof data.slug === 'string' && data.slug.trim()) {
        const nextSlug = data.slug.trim()
        adoptDocumentSlug(config.documentId, nextSlug)
        config.onSlugChanged?.(nextSlug)
      }
      return { readOnlyChanged: false }
    }

    if (data.type === 'settings') {
      const patch: Partial<DocumentMetadata> = {}
      if (typeof data.disableViewerExport === 'boolean') {
        patch.disableViewerExport = data.disableViewerExport
      }
      if (typeof data.allowVisitorCopy === 'boolean') {
        patch.allowVisitorCopy = data.allowVisitorCopy
      }
      if (
        typeof data.agentAccessPolicy === 'string' &&
        VALID_AGENT_ACCESS_POLICIES.has(data.agentAccessPolicy)
      ) {
        patch.agentAccessPolicy = data.agentAccessPolicy
      }
      if (Object.keys(patch).length > 0) {
        patchOpenPadMetadata(config.documentId, patch)
      }
      return { readOnlyChanged: false }
    }

    if (data.type !== 'readOnly' && data.type !== 'private') {
      return { readOnlyChanged: false }
    }

    const { settings, setWorkspaceSetting } = useStore.getState()
    const metadata = settings.metadata
    const callerId = getCallerUserId()

    if (metadata.documentId === config.documentId) {
      const next =
        data.type === 'readOnly'
          ? { ...metadata, readOnly: Boolean(data.state) }
          : {
              ...metadata,
              isPrivate: Boolean(data.state),
              ...(data.state === true ? { generalAccess: 'invite' as const } : {})
            }
      setWorkspaceSetting('metadata', next)

      if (data.type === 'readOnly') {
        const lockedForViewer =
          Boolean(data.state) && next.ownerId != null && !isDocumentOwner(next, callerId)
        if (lockedForViewer) {
          setWorkspaceSetting('authorizedScope', 'readonly')
        } else if (settings.authorizedScope === 'readonly') {
          setWorkspaceSetting('authorizedScope', null)
        }
      }
    }

    if (data.type !== 'private' || data.state !== true) {
      return { readOnlyChanged: data.type === 'readOnly' }
    }

    // Prefer the event's ownerId, fresh at seal time, over store metadata, which
    // can be stale for long-open tabs.
    const ownerId = data.ownerId !== undefined ? data.ownerId : metadata.ownerId
    if (isDocumentOwner({ documentId: config.documentId, ownerId }, callerId)) {
      return { readOnlyChanged: false }
    }

    const slug = config.getSlug()
    const sealedDocPath = padUrlCore.format({ kind: 'document', slug }, { slug }, 'path')

    // Server sent keptUserIds: refresh kept grantees and exit everyone else.
    if (Array.isArray(data.keptUserIds)) {
      if (callerId && data.keptUserIds.includes(callerId)) {
        void refreshAccessAfterShift({ silent: true })
        return { readOnlyChanged: false }
      }
      void exitSealed(sealedDocPath)
      return { readOnlyChanged: false }
    }

    // Legacy frame without keptUserIds: re-verify stored grantees fail-closed.
    if (callerId && metadata.documentId === config.documentId && metadata.storedGrantRole != null) {
      void refreshAccessAfterShift({ silent: true })
      return { readOnlyChanged: false }
    }

    void exitSealed(sealedDocPath)
    return { readOnlyChanged: false }
  }

  const leaveVoluntarily = async (args: {
    isInviteOnly?: boolean
    revokeGrant: () => Promise<void>
  }): Promise<{ wasOpen: true; lostOpenAccess: boolean }> => {
    selfLeaving = true
    evictedWhileSelfLeaving = false

    try {
      await args.revokeGrant()
    } catch (error) {
      selfLeaving = false
      if (evictedWhileSelfLeaving) {
        evictedWhileSelfLeaving = false
        void runTerminalTeardown({ flagAccessRemoved: true })
      }
      throw error
    }

    const liveMetadata = useStore.getState().settings.metadata
    const isInvite =
      args.isInviteOnly ??
      (liveMetadata?.documentId === config.documentId &&
        resolveGeneralAccess(liveMetadata) === 'invite')

    if (isInvite || evictedWhileSelfLeaving || terminated) {
      await runTerminalTeardown({ flagAccessRemoved: false })
      selfLeaving = false
      evictedWhileSelfLeaving = false
      return { wasOpen: true, lostOpenAccess: true }
    }

    selfLeaving = false
    evictedWhileSelfLeaving = false

    if (liveMetadata?.documentId === config.documentId && liveMetadata.storedGrantRole != null) {
      patchOpenPadMetadata(config.documentId, { storedGrantRole: null })
    }
    void refreshAccessAfterShift({ silent: true })
    return { wasOpen: true, lostOpenAccess: false }
  }

  const lifecycle: OpenDocumentAccessLifecycle = {
    documentId: config.documentId,
    isDisposed: () => disposed,
    isTerminated: () => terminated,
    captureRoleBeforeAccessShift,
    refreshAccessAfterShift,
    applyStateless,
    evictRemovedAccess,
    exitSealed,
    leaveVoluntarily,
    dispose: () => {
      disposed = true
      clearRefreshRetryTimer()
      pendingAccessRefreshRole = null
      accessRefreshSeq += 1
      selfLeaving = false
      evictedWhileSelfLeaving = false
      if (activeSession === lifecycle) {
        activeSession = null
      }
    }
  }

  activeSession = lifecycle
  return lifecycle
}

/**
 * Voluntary self-leave seam shared by Share and Settings (zero TipTap/Yjs imports for Home).
 * Wipes live IDB on open Invite-only pads, refreshes open public pads, or deletes closed IDB.
 */
export async function leaveOpenDocument(args: {
  documentId: string
  isInviteOnly?: boolean
  revokeGrant: () => Promise<void>
}): Promise<{ wasOpen: boolean; lostOpenAccess: boolean }> {
  if (
    activeSession &&
    activeSession.documentId === args.documentId &&
    !activeSession.isDisposed()
  ) {
    return activeSession.leaveVoluntarily({
      isInviteOnly: args.isInviteOnly,
      revokeGrant: args.revokeGrant
    })
  }

  await args.revokeGrant()
  await wipeSealedMirror(args.documentId, null)
  return { wasOpen: false, lostOpenAccess: args.isInviteOnly ?? true }
}
