import * as toast from '@components/toast'
import { useMutation } from '@tanstack/react-query'
import { wipeSealedMirror } from '@utils/exitSealedDocument'
import { supabaseClient } from '@utils/supabase'

import { useOwnerDocumentsCache } from './documentsCache'

/**
 * DELETE /documents/:documentId/grants/me. Removes the shared row immediately and invalidates
 * all document scopes so lists stay accurate even after the ⋮ menu or sheet closes.
 */
const useLeaveDocument = (userId: string) => {
  const cache = useOwnerDocumentsCache(userId)

  const { isPending, mutateAsync } = useMutation<void, Error, { documentId: string; name: string }>(
    {
      mutationKey: ['leaveDocument'],
      mutationFn: async ({ documentId }) => {
        const {
          data: { session }
        } = await supabaseClient.auth.getSession()
        const headers: Record<string, string> = {}
        if (session?.access_token) headers.token = session.access_token

        const url = `${process.env.NEXT_PUBLIC_RESTAPI_URL}/documents/${encodeURIComponent(documentId)}/grants/me`
        const response = await fetch(url, { method: 'DELETE', headers })
        if (!response.ok) throw new Error('Failed to leave document')
      },
      onSuccess: async (_data, { documentId, name }) => {
        void wipeSealedMirror(documentId, null)
        await cache.removeDocument(documentId)
        cache.invalidate()
        toast.Success(`Left “${name}”`)
      },
      onError: () => {
        toast.Error('Couldn’t leave document')
      }
    }
  )

  return { leaveDocument: mutateAsync, isPending }
}

export default useLeaveDocument
