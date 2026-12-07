import { useAuthStore, useStore } from '@stores'
import { isDocumentOwner, selectCallerUserId } from '@utils/documentAccessPolicy'
import { supabaseClient } from '@utils/supabase'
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
      const {
        data: { session }
      } = await supabaseClient.auth.getSession()
      if (!session?.access_token || cancelled) return
      await fetch(`${process.env.NEXT_PUBLIC_RESTAPI_URL}/documents/${documentId}/opened`, {
        method: 'POST',
        headers: { token: session.access_token }
      }).catch(() => undefined)
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [documentId, isOwner])
}

export default useTouchDocumentOpened
