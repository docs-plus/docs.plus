import {
  type BulkRestoreTrashResult,
  documentOperations,
  type PurgeTrashResult
} from '@services/documentOperations'
import { useAuthStore } from '@stores'
import { useMutation } from '@tanstack/react-query'

import { useTrashCache } from './documentsCache'

/**
 * Owner-gated delete / restore / purge calls. Optimistic cache patches live in the
 * component; this hook fires the requests via `documentOperations` and resyncs Trash
 * after a delete or restore.
 */
const useDeleteDocument = () => {
  const userId = useAuthStore((state) => state.profile?.id)
  const trash = useTrashCache(userId ?? '')

  const deletion = useMutation<void, Error, { documentId: string }>({
    mutationKey: ['deleteDocument'],
    mutationFn: ({ documentId }) => documentOperations.softDelete(documentId),
    onSuccess: trash.resync
  })

  const restoration = useMutation<void, Error, { documentId: string }>({
    mutationKey: ['restoreDocument'],
    mutationFn: ({ documentId }) => documentOperations.restore(documentId),
    onSuccess: trash.resync
  })

  // Trash "Delete forever" — the backend refuses a live (non-soft-deleted) doc.
  const permanentDeletion = useMutation<void, Error, { documentId: string }>({
    mutationKey: ['permanentDeleteDocument'],
    mutationFn: ({ documentId }) => documentOperations.permanentDelete(documentId)
  })

  // Bulk Trash — purge (no ids = empty all; ids = a selection) + bulk restore.
  // Both return the server's count so callers can toast "Deleted N".
  const bulkPurge = useMutation<PurgeTrashResult, Error, { ids?: string[] }>({
    mutationKey: ['purgeTrash'],
    mutationFn: ({ ids }) => documentOperations.purgeTrash(ids)
  })

  const bulkRestoration = useMutation<BulkRestoreTrashResult, Error, { ids: string[] }>({
    mutationKey: ['restoreTrash'],
    mutationFn: ({ ids }) => documentOperations.bulkRestoreTrash(ids)
  })

  return {
    deleteDocument: deletion.mutate,
    restoreDocument: restoration.mutate,
    permanentlyDeleteDocument: permanentDeletion.mutate,
    purgeTrash: bulkPurge.mutate,
    bulkRestoreDocuments: bulkRestoration.mutate,
    isPending:
      deletion.isPending ||
      restoration.isPending ||
      permanentDeletion.isPending ||
      bulkPurge.isPending ||
      bulkRestoration.isPending
  }
}

export default useDeleteDocument
