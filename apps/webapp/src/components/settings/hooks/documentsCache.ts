import { createOwnerDocumentsCache, createTrashCache } from '@services/documentOperations/cache'
import type { OwnerDocumentsCache, TrashCache } from '@services/documentOperations/types'
import { useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'

export type {
  DocumentsCache,
  OwnerDocumentsCache,
  RemovedDocument,
  Rollback,
  TrashCache
} from '@services/documentOperations/types'

export const useOwnerDocumentsCache = (userId: string): OwnerDocumentsCache => {
  const queryClient = useQueryClient()
  return useMemo(() => createOwnerDocumentsCache(queryClient, userId), [queryClient, userId])
}

export const useTrashCache = (userId: string): TrashCache => {
  const queryClient = useQueryClient()
  return useMemo(() => createTrashCache(queryClient, userId), [queryClient, userId])
}
