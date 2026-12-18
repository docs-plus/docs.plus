import { documentRestPath, RestApiError, restApiRequest } from '@services/restApi'

import type {
  BulkRestoreTrashResult,
  DocumentOperationsPort,
  DuplicatedDocument,
  FavoriteToggleResult,
  PurgeTrashResult
} from './types'

export function parseRetryAfterSeconds(header?: string | number | null): number | null {
  if (typeof header === 'number') {
    return Number.isFinite(header) && header > 0 ? Math.ceil(header) : null
  }
  const trimmed = header?.trim()
  if (!trimmed) return null
  const seconds = Number(trimmed)
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : null
}

export function duplicateErrorMessage(
  status: number,
  code?: string,
  retryAfter?: string | number | null
): string {
  const retryAfterSeconds = parseRetryAfterSeconds(retryAfter)

  if (status === 429 || code === 'RATE_LIMIT_EXCEEDED') {
    if (retryAfterSeconds === null) {
      return 'You’ve duplicated too many documents. Try again in a few minutes.'
    }
    if (retryAfterSeconds >= 60) {
      const mins = Math.ceil(retryAfterSeconds / 60)
      return `You’ve duplicated too many documents. Try again in ${mins} ${mins === 1 ? 'minute' : 'minutes'}.`
    }
    return `You’ve duplicated too many documents. Try again in ${retryAfterSeconds} ${retryAfterSeconds === 1 ? 'second' : 'seconds'}.`
  }

  if (status === 503 || code === 'SERVICE_UNAVAILABLE') {
    if (retryAfterSeconds !== null) {
      return `The server is busy right now. Try again in ${retryAfterSeconds} ${retryAfterSeconds === 1 ? 'second' : 'seconds'}.`
    }
    return 'The server is busy right now. Try again in a moment.'
  }

  switch (status) {
    case 401:
      return 'Your session has expired. Reload the page and sign in again.'
    case 403:
      return 'You don’t have permission to duplicate this document.'
    case 404:
      return 'This document is no longer available.'
    case 413:
      return 'This document has too many media files to duplicate.'
    default:
      return 'Couldn’t duplicate document'
  }
}

export class DuplicateError extends Error {
  readonly status: number
  readonly code?: string
  readonly retryAfterSeconds: number | null

  constructor(status: number, code?: string, retryAfter?: string | number | null) {
    const retryAfterSeconds = parseRetryAfterSeconds(retryAfter)
    super(duplicateErrorMessage(status, code, retryAfterSeconds))
    this.name = 'DuplicateError'
    this.status = status
    this.code = code
    this.retryAfterSeconds = retryAfterSeconds
  }
}

/**
 * Production REST adapter for `DocumentOperationsPort`.
 * Delegates auth headers, URL encoding, and house envelope parsing to `services/restApi.ts`.
 */
export const restDocumentTransport: DocumentOperationsPort = {
  toggleFavorite: (documentId, favorite) =>
    restApiRequest<FavoriteToggleResult>(documentRestPath(documentId, '/favorite'), {
      method: 'PUT',
      body: { favorite },
      fallbackError: 'Failed to update favorite',
      invalidResponseError: 'Invalid favorite response'
    }),

  duplicate: async (documentId) => {
    try {
      return await restApiRequest<DuplicatedDocument>(documentRestPath(documentId, '/duplicate'), {
        method: 'POST',
        fallbackError: 'Couldn’t duplicate document',
        invalidResponseError: 'Invalid duplicate response'
      })
    } catch (error) {
      if (error instanceof RestApiError) {
        throw new DuplicateError(error.status, error.code, error.retryAfter)
      }
      throw error
    }
  },

  softDelete: (documentId) =>
    restApiRequest<void>(documentRestPath(documentId), {
      method: 'DELETE',
      envelope: 'void',
      fallbackError: 'Failed to delete document'
    }),

  restore: (documentId) =>
    restApiRequest<void>(documentRestPath(documentId, '/restore'), {
      method: 'POST',
      envelope: 'void',
      fallbackError: 'Failed to restore document'
    }),

  permanentDelete: (documentId) =>
    restApiRequest<void>(documentRestPath(documentId, '/permanent'), {
      method: 'DELETE',
      envelope: 'void',
      fallbackError: 'Failed to permanently delete document'
    }),

  purgeTrash: (ids) =>
    restApiRequest<PurgeTrashResult>('/documents/trash/purge', {
      method: 'POST',
      body: { ids },
      fallbackError: 'Failed to empty trash',
      invalidResponseError: 'Invalid purge response'
    }),

  bulkRestoreTrash: (ids) =>
    restApiRequest<BulkRestoreTrashResult>('/documents/trash/restore', {
      method: 'POST',
      body: { ids },
      fallbackError: 'Failed to restore documents',
      invalidResponseError: 'Invalid restore response'
    })
}
