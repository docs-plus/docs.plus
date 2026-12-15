import { documentOperations } from '@services/documentOperations'
import { useMutation, useQueryClient } from '@tanstack/react-query'

/**
 * PUT /documents/:documentId/favorite. Optimistic patch, rollback, and toast live in
 * `documentOperations.toggleFavorite`, so a failed write still rolls back after the ⋮ menu
 * or its phone sheet closes.
 */
const useToggleDocumentFavorite = (userId: string) => {
  const queryClient = useQueryClient()
  const { isPending, mutate } = useMutation<
    boolean,
    Error,
    { documentId: string; favorite: boolean }
  >({
    mutationKey: ['toggleDocumentFavorite'],
    mutationFn: ({ documentId, favorite }) =>
      documentOperations.toggleFavorite({ queryClient, userId, documentId, favorite })
  })

  return { toggleFavorite: mutate, isPending }
}

export default useToggleDocumentFavorite
