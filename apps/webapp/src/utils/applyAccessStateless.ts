import { padUrl } from '@services/padUrl'
import { authStore, useStore } from '@stores'

import { adoptOwner } from './adoptOwner'
import { evictRemovedAccessDocument } from './evictRemovedAccessDocument'
import { type ClearableMirror, exitSealedDocument } from './exitSealedDocument'
import { isDocumentOwner } from './isDocumentOwner'

type AccessStatelessPayload = {
  type?: string
  state?: boolean
  ownerId?: string | null
}

/** Apply a live access payload: patch metadata, sync scope, or kick peers on Private/Deleted ON. */
export function applyAccessStateless(args: {
  documentId: string
  slug: string
  data: AccessStatelessPayload
  persistence?: ClearableMirror | null
  stopReconnect: () => void
  destroyProvider: () => void
}): void {
  const { documentId, slug, data, persistence, stopReconnect, destroyProvider } = args
  if (data.type === 'deleted' && data.state === true) {
    // Home, not `/${slug}`: after a purge the slug resolves to nothing, and
    // opening an unknown slug is the document-creation path.
    void exitSealedDocument({ to: '/', documentId, persistence, stopReconnect, destroyProvider })
    return
  }

  if (data.type === 'accessRemoved') {
    void evictRemovedAccessDocument({
      documentId,
      persistence,
      stopReconnect,
      destroyProvider
    })
    return
  }

  if (data.type === 'owner') {
    if (typeof data.ownerId === 'string') adoptOwner(documentId, data.ownerId)
    return
  }
  if (data.type !== 'readOnly' && data.type !== 'private') return

  const { settings, setWorkspaceSetting } = useStore.getState()
  const metadata = settings.metadata
  if (metadata.documentId === documentId) {
    const next =
      data.type === 'readOnly'
        ? { ...metadata, readOnly: Boolean(data.state) }
        : { ...metadata, isPrivate: Boolean(data.state) }
    setWorkspaceSetting('metadata', next)

    if (data.type === 'readOnly') {
      const lockedForViewer =
        Boolean(data.state) &&
        next.ownerId != null &&
        !isDocumentOwner(next, authStore.getState().profile?.id)
      if (lockedForViewer) {
        setWorkspaceSetting('authorizedScope', 'readonly')
      } else if (settings.authorizedScope === 'readonly') {
        setWorkspaceSetting('authorizedScope', null)
      }
    }
  }

  if (data.type !== 'private' || data.state !== true) return
  // Prefer the event's ownerId, fresh at seal time, over store metadata, which
  // can be stale for long-open tabs. The server's connection close is the
  // enforcement either way, and this only drives the redirect UX.
  const ownerId = data.ownerId !== undefined ? data.ownerId : metadata.ownerId
  if (isDocumentOwner({ documentId, ownerId }, authStore.getState().profile?.id)) return

  void exitSealedDocument({
    to: padUrl.link({ kind: 'document', slug }, 'path'),
    documentId,
    persistence,
    stopReconnect,
    destroyProvider
  })
}
