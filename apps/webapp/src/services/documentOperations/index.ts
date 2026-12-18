import type { ExportFormat } from '@api'
import { isVisitor } from '@components/auth/isVisitor'
import * as toast from '@components/toast'
import { padUrl } from '@services/padUrl'
import type { QueryClient } from '@tanstack/react-query'
import hotToast from 'react-hot-toast'

import {
  exportDocument as apiExportDocument,
  pickExportTarget
} from '../../api/documents/exportDocument'
import { createOwnerDocumentsCache, createTrashCache } from './cache'
import { EXPORT_FORMATS } from './exportFormats'
import { DuplicateError, restDocumentTransport } from './transport'
import type {
  BulkRestoreTrashInput,
  DocumentOperations,
  DocumentOperationsPort,
  DuplicatedDocument,
  DuplicateDocumentInput,
  ExportDocumentInput,
  ExportOperationOutcome,
  PermanentDeleteDocumentInput,
  PurgeTrashInput,
  RestoreDocumentInput,
  SoftDeleteDocumentInput,
  ToggleFavoriteInput,
  TrashCache
} from './types'

export { createOwnerDocumentsCache, createTrashCache } from './cache'
export { EXPORT_FORMATS } from './exportFormats'
export { DuplicateError, duplicateErrorMessage, restDocumentTransport } from './transport'
export type {
  BulkRestoreTrashInput,
  BulkRestoreTrashResult,
  DocumentOperations,
  DocumentOperationsPort,
  DocumentsCache,
  DuplicatedDocument,
  DuplicateDocumentInput,
  ExportDocumentInput,
  ExportFeedbackMode,
  ExportFormatDescriptor,
  ExportOperationOutcome,
  FavoriteToggleResult,
  OwnerDocumentsCache,
  PermanentDeleteDocumentInput,
  PurgeTrashInput,
  PurgeTrashResult,
  RemovedDocument,
  RestoreDocumentInput,
  Rollback,
  SoftDeleteDocumentInput,
  ToggleFavoriteInput,
  TrashCache
} from './types'

const exportFormatLabel = (format: ExportFormat): string =>
  EXPORT_FORMATS.find((entry) => entry.format === format)?.label ?? format

const openInNewTabNoopener = (path: string): void => {
  window.open(path, '_blank', 'noopener')
}

/**
 * Deep module for document lifecycle operations (favorite, duplicate, trash/restore/purge,
 * export). Accepts a `DocumentOperationsPort` adapter so tests exercise the full flow
 * in-memory without mocking `fetch` or mounting React hooks.
 */
export function createDocumentOperations(
  port: DocumentOperationsPort = restDocumentTransport
): DocumentOperations {
  const runTrashMutation = async <T>(
    input: { queryClient: QueryClient; userId: string; onOptimisticRemove?: () => void },
    ids: string[] | undefined,
    mutate: (trash: TrashCache) => Promise<T>,
    messages: { success: string | ((result: T) => string); error: string }
  ): Promise<T | null> => {
    const trash = createTrashCache(input.queryClient, input.userId)
    const rollback = ids === undefined ? await trash.clear() : await trash.removeDocuments(ids)
    input.onOptimisticRemove?.()

    try {
      const result = await mutate(trash)
      toast.Success(
        typeof messages.success === 'function' ? messages.success(result) : messages.success
      )
      return result
    } catch {
      rollback?.()
      toast.Error(messages.error)
      return null
    }
  }

  return {
    async toggleFavorite({
      queryClient,
      userId,
      documentId,
      favorite
    }: ToggleFavoriteInput): Promise<boolean> {
      const cache = queryClient ? createOwnerDocumentsCache(queryClient, userId) : null
      const rollback = cache ? await cache.applyFavorite(documentId, favorite) : null

      try {
        const result = await port.toggleFavorite(documentId, favorite)
        cache?.setDirectFavorite(documentId, result.isFavorite)
        return result.isFavorite
      } catch {
        rollback?.()
        toast.Error('Couldn’t update favorite')
        return !favorite
      }
    },

    async duplicate({
      documentId,
      name,
      userId,
      queryClient,
      openInNewTab = false
    }: DuplicateDocumentInput): Promise<DuplicatedDocument | null> {
      if (isVisitor()) {
        const { openInlineSignInDialog } = await import('@utils/openInlineSignInDialog')
        openInlineSignInDialog()
        return null
      }

      const toastId = toast.Loading('Making a copy…')
      try {
        const copy = await port.duplicate(documentId)
        if (userId && queryClient) {
          createOwnerDocumentsCache(queryClient, userId).invalidate()
        }
        const copyPath = padUrl.link({ kind: 'document', slug: copy.slug }, 'path')
        if (openInNewTab) {
          openInNewTabNoopener(copyPath)
        }
        toast.Success(`Copy of “${name}” created`, {
          id: toastId,
          actionLabel: 'Open in new tab',
          onAction: () => openInNewTabNoopener(copyPath)
        })
        return copy
      } catch (error) {
        toast.Error(
          error instanceof DuplicateError ? error.message : 'Couldn’t duplicate document',
          { id: toastId }
        )
        return null
      }
    },

    async softDelete({
      documentId,
      userId,
      queryClient,
      onOptimisticRemove,
      onRollback
    }: SoftDeleteDocumentInput): Promise<boolean> {
      if (queryClient && userId) {
        const ownerCache = createOwnerDocumentsCache(queryClient, userId)
        const trashCache = createTrashCache(queryClient, userId)
        const outcome = await ownerCache.removeDocument(documentId)
        if (!outcome) return false

        onOptimisticRemove?.(outcome)

        try {
          await port.softDelete(documentId)
          void trashCache.resync()
          return true
        } catch {
          outcome.rollback()
          onRollback?.()
          toast.Error('Couldn’t delete document')
          return false
        }
      }

      try {
        await port.softDelete(documentId)
        return true
      } catch {
        toast.Error('Couldn’t move document to trash')
        return false
      }
    },

    async restore(input: RestoreDocumentInput): Promise<boolean> {
      const { documentId, userId, queryClient, fromTrash = true } = input
      if (!fromTrash) {
        const trash = createTrashCache(queryClient, userId)
        const ownerCache = createOwnerDocumentsCache(queryClient, userId)
        try {
          await port.restore(documentId)
          void trash.resync()
          return true
        } catch {
          ownerCache.invalidate()
          toast.Error('Couldn’t restore document')
          return false
        }
      }

      return (
        (await runTrashMutation(
          input,
          [documentId],
          async (trash) => {
            await port.restore(documentId)
            trash.resyncOwnerList()
            void trash.resync()
            return true
          },
          { success: 'Document restored', error: 'Couldn’t restore document' }
        )) ?? false
      )
    },

    async permanentDelete(input: PermanentDeleteDocumentInput): Promise<boolean> {
      return (
        (await runTrashMutation(
          input,
          [input.documentId],
          async () => {
            await port.permanentDelete(input.documentId)
            return true
          },
          { success: 'Deleted forever', error: 'Couldn’t delete document' }
        )) ?? false
      )
    },

    async bulkRestoreTrash(input: BulkRestoreTrashInput): Promise<number | null> {
      if (input.ids.length === 0) return null

      return runTrashMutation(
        input,
        input.ids,
        async (trash) => {
          const result = await port.bulkRestoreTrash(input.ids)
          trash.resyncOwnerList()
          return result.restored
        },
        {
          success: (restored) =>
            restored === 1 ? 'Document restored' : `${restored} documents restored`,
          error: 'Couldn’t restore documents'
        }
      )
    },

    async purgeTrash(input: PurgeTrashInput): Promise<boolean> {
      const { ids } = input
      if (ids !== undefined && ids.length === 0) return false

      // Purge drains asynchronously in the worker (202); avoid an immediate refetch
      // that would flash still-draining rows back.
      return (
        (await runTrashMutation(
          input,
          ids,
          async () => {
            await port.purgeTrash(ids)
            return true
          },
          {
            success:
              ids === undefined
                ? 'Emptying trash…'
                : ids.length === 1
                  ? 'Deleting document…'
                  : 'Deleting selected documents…',
            error: ids === undefined ? 'Couldn’t empty trash' : 'Couldn’t delete documents'
          }
        )) ?? false
      )
    },

    async exportDocument({
      documentId,
      documentTitle,
      format,
      feedback = 'toast',
      onStart
    }: ExportDocumentInput): Promise<ExportOperationOutcome> {
      if (isVisitor()) {
        const { openInlineSignInDialog } = await import('@utils/openInlineSignInDialog')
        openInlineSignInDialog()
        return { status: 'blocked' }
      }

      // Invoked synchronously before any `await` so Chromium's save picker keeps user activation.
      const target = await pickExportTarget(format, documentTitle)
      if (!target) return { status: 'cancelled' }

      onStart?.()
      const toastId =
        feedback === 'toast' ? toast.Loading(`Exporting ${exportFormatLabel(format)}…`) : undefined

      try {
        const result = await apiExportDocument(documentId, format, target)
        if (result === 'cancelled') {
          if (toastId) hotToast.dismiss(toastId)
          return { status: 'cancelled' }
        }
        if (feedback === 'toast') {
          toast.Success(result === 'shared' ? 'Shared' : `Downloaded ${target.filename}`, {
            id: toastId
          })
        } else if (result === 'shared') {
          toast.Success('Shared')
        }
        return { status: result, filename: target.filename }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Export failed.'
        if (feedback === 'toast') {
          toast.Error(message, { id: toastId })
        }
        return { status: 'error', message }
      }
    }
  }
}

export const documentOperations: DocumentOperations = createDocumentOperations()
