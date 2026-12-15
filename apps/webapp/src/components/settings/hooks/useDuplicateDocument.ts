import { documentOperations, type DuplicatedDocument } from '@services/documentOperations'
import { useMutation, useQueryClient } from '@tanstack/react-query'

/**
 * POST /documents/:documentId/duplicate (any readable public/Open document, or owner).
 * Toast lifecycle and owner-list invalidation live in `documentOperations.duplicate`, so
 * closing the ⋮ menu, phone sheet, or document settings popover mid-request drops nothing.
 */
const useDuplicateDocument = (userId?: string) => {
  const queryClient = useQueryClient()
  const { isPending, mutate } = useMutation<
    DuplicatedDocument | null,
    Error,
    { documentId: string; name: string }
  >({
    mutationKey: ['duplicateDocument'],
    mutationFn: ({ documentId, name }) =>
      documentOperations.duplicate({ documentId, name, userId, queryClient })
  })

  return { duplicate: mutate, isPending }
}

export default useDuplicateDocument
