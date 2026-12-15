import type { ExportFormat } from '@api'
import { isVisitor } from '@components/auth/isVisitor'
import * as toast from '@components/toast'
import { padUrl } from '@services/padUrl'
import hotToast from 'react-hot-toast'

import {
  exportDocument as apiExportDocument,
  pickExportTarget
} from '../../api/documents/exportDocument'
import { createOwnerDocumentsCache } from './cache'
import { EXPORT_FORMATS } from './exportFormats'
import { DuplicateError, restDocumentTransport } from './transport'
import type {
  DocumentOperations,
  DocumentOperationsPort,
  DuplicatedDocument,
  DuplicateDocumentInput,
  ExportDocumentInput,
  ExportOperationOutcome,
  ToggleFavoriteInput
} from './types'

export { createOwnerDocumentsCache, createTrashCache } from './cache'
export { EXPORT_FORMATS } from './exportFormats'
export { DuplicateError, duplicateErrorMessage, restDocumentTransport } from './transport'
export type {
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
  PurgeTrashResult,
  RemovedDocument,
  Rollback,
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

    softDelete: (documentId) => port.softDelete(documentId),
    restore: (documentId) => port.restore(documentId),
    permanentDelete: (documentId) => port.permanentDelete(documentId),
    purgeTrash: (ids) => port.purgeTrash(ids),
    bulkRestoreTrash: (ids) => port.bulkRestoreTrash(ids),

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
