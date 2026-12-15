import { supabaseClient } from '@utils/supabase'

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

const apiBaseUrl = (): string => process.env.NEXT_PUBLIC_RESTAPI_URL ?? ''

// Same `token` header convention as useUpdateDocMetadata — the backend
// strict-owner-gates lifecycle mutations off the Supabase JWT.
const authHeaders = async (): Promise<Record<string, string>> => {
  const {
    data: { session }
  } = await supabaseClient.auth.getSession()
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (session?.access_token) headers.token = session.access_token
  return headers
}

const documentPath = (documentId: string, suffix = ''): string =>
  `/documents/${encodeURIComponent(documentId)}${suffix}`

async function requestJsonEnvelope<T>(
  path: string,
  init: { method: 'PUT' | 'POST'; body?: string },
  messages: {
    httpError: string | ((response: Response) => Promise<Error>)
    invalidEnvelope: string
  }
): Promise<T> {
  const response = await fetch(`${apiBaseUrl()}${path}`, {
    method: init.method,
    headers: await authHeaders(),
    ...(init.body !== undefined ? { body: init.body } : {})
  })
  if (!response.ok) {
    throw typeof messages.httpError === 'function'
      ? await messages.httpError(response)
      : new Error(messages.httpError)
  }

  const json = await response.json().catch(() => null)
  if (!json?.success || !json.data) throw new Error(messages.invalidEnvelope)
  return json.data as T
}

async function requestVoid(
  path: string,
  method: 'POST' | 'DELETE',
  httpError: string
): Promise<void> {
  const response = await fetch(`${apiBaseUrl()}${path}`, {
    method,
    headers: await authHeaders()
  })
  if (!response.ok) throw new Error(httpError)
}

/**
 * Production REST adapter for `DocumentOperationsPort`.
 * Owns the single `authHeaders()` + `apiBaseUrl()` + `{ success, data }` envelope parser
 * and guarantees `encodeURIComponent(documentId)` on every `:id` route.
 */
export const restDocumentTransport: DocumentOperationsPort = {
  toggleFavorite: (documentId, favorite) =>
    requestJsonEnvelope<FavoriteToggleResult>(
      documentPath(documentId, '/favorite'),
      { method: 'PUT', body: JSON.stringify({ favorite }) },
      {
        httpError: 'Failed to update favorite',
        invalidEnvelope: 'Invalid favorite response'
      }
    ),

  duplicate: (documentId) =>
    requestJsonEnvelope<DuplicatedDocument>(
      documentPath(documentId, '/duplicate'),
      { method: 'POST' },
      {
        httpError: async (response) => {
          const body = await response.json().catch(() => null)
          const code = typeof body?.error?.code === 'string' ? body.error.code : undefined
          return new DuplicateError(response.status, code, response.headers.get('Retry-After'))
        },
        invalidEnvelope: 'Invalid duplicate response'
      }
    ),

  softDelete: (documentId) =>
    requestVoid(documentPath(documentId), 'DELETE', 'Failed to delete document'),

  restore: (documentId) =>
    requestVoid(documentPath(documentId, '/restore'), 'POST', 'Failed to restore document'),

  permanentDelete: (documentId) =>
    requestVoid(
      documentPath(documentId, '/permanent'),
      'DELETE',
      'Failed to permanently delete document'
    ),

  purgeTrash: (ids) =>
    requestJsonEnvelope<PurgeTrashResult>(
      '/documents/trash/purge',
      { method: 'POST', body: JSON.stringify({ ids }) },
      {
        httpError: 'Failed to empty trash',
        invalidEnvelope: 'Invalid purge response'
      }
    ),

  bulkRestoreTrash: (ids) =>
    requestJsonEnvelope<BulkRestoreTrashResult>(
      '/documents/trash/restore',
      { method: 'POST', body: JSON.stringify({ ids }) },
      {
        httpError: 'Failed to restore documents',
        invalidEnvelope: 'Invalid restore response'
      }
    )
}
