import { documentRestPath, getRestApiToken, restApiRequest } from '@services/restApi'
import { useAuthStore, useStore } from '@stores'
import { isDocumentOwner, selectCallerUserId } from '@utils/documentAccessPolicy'
import { useEffect } from 'react'

/** Failures stay silent — Last opened is best-effort. */
const useTouchDocumentOpened = (documentId?: string, ssrOwnerId?: string | null) => {
  const profileId = useAuthStore(selectCallerUserId)
  // The store learns a first-edit owner live, while the SSR prop stays null until a
  // reload. After a route switch the store still holds the old pad until it matches.
  const isOwner = useStore((state) => {
    const metadata = state.settings.metadata
    const ownerId = documentId && metadata.documentId === documentId ? metadata.ownerId : ssrOwnerId
    return isDocumentOwner({ documentId, ownerId }, profileId)
  })

  useEffect(() => {
    if (!documentId || !isOwner) return

    let cancelled = false
    const run = async () => {
      const token = await getRestApiToken()
      if (!token || cancelled) return
      await restApiRequest<void>(documentRestPath(documentId, '/opened'), {
        method: 'POST',
        token,
        envelope: 'void',
        fallbackError: 'Failed to record document open'
      }).catch(() => undefined)
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [documentId, isOwner])
}

export default useTouchDocumentOpened
