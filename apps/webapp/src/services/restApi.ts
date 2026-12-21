import { onlineManager } from '@tanstack/react-query'

export const OFFLINE_ERROR_MESSAGE = 'You are offline. This change was not saved.'

export type RestApiMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export type RestApiEnvelopeMode = 'strict' | 'data' | 'optional' | 'void'

export interface RestApiAdapter {
  fetch: typeof globalThis.fetch
  getAccessToken: () => Promise<string | null>
  isOnline: () => boolean
  getBaseUrl: () => string
}

export interface RestApiRequestOptions {
  method?: RestApiMethod
  body?: unknown
  signal?: AbortSignal
  /** Pre-resolved access token; when omitted, fetched via the adapter. */
  token?: string | null
  requireAuth?: boolean
  requireOnline?: boolean
  /**
   * How to unpack a 2xx response body (defaults to `'strict'`):
   * - `'strict'`: requires `{ success: true, data }` where `data` is non-null/defined
   * - `'data'`: returns `json.data` (non-null/defined) while rejecting `json.success === false`
   * - `'optional'`: returns `json?.data ?? json ?? { success: true }`
   * - `'void'`: skips JSON parsing and returns `undefined`
   */
  envelope?: RestApiEnvelopeMode
  fallbackError: string | ((status: number) => string)
  invalidResponseError?: string
  /** When true, surfaces `errBody.error.message` from non-2xx JSON bodies. */
  useServerErrorMessage?: boolean
}

export interface RestApiClient {
  request: <T>(path: string, options: RestApiRequestOptions) => Promise<T>
}

export class RestApiError extends Error {
  readonly status: number
  readonly code?: string
  readonly retryAfter: string | null
  readonly details?: Record<string, unknown>

  constructor(
    message: string,
    options: {
      status: number
      code?: string
      retryAfter?: string | null
      details?: Record<string, unknown>
    }
  ) {
    super(message)
    this.name = 'RestApiError'
    this.status = options.status
    this.code = options.code
    this.retryAfter = options.retryAfter ?? null
    this.details = options.details
  }
}

export function getRestApiBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_RESTAPI_URL ?? '').replace(/\/+$/, '')
}

export function documentRestPath(documentId: string, suffix = ''): string {
  return `/documents/${encodeURIComponent(documentId)}${suffix}`
}

export async function getRestApiToken(): Promise<string | null> {
  const { supabaseClient } = await import('@utils/supabase')
  const {
    data: { session }
  } = await supabaseClient.auth.getSession()
  return session?.access_token ?? null
}

const resolveFallbackError = (
  fallbackError: RestApiRequestOptions['fallbackError'],
  status: number
): string => (typeof fallbackError === 'function' ? fallbackError(status) : fallbackError)

async function parseJsonSafe(response: Response): Promise<Record<string, unknown> | null> {
  if (typeof response.json !== 'function') return null
  try {
    const parsed: unknown = await response.json()
    return parsed !== null && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

const defaultAdapter: RestApiAdapter = {
  fetch: (input, init) => globalThis.fetch(input, init),
  getAccessToken: getRestApiToken,
  isOnline: () => onlineManager.isOnline(),
  getBaseUrl: getRestApiBaseUrl
}

/**
 * Creates a JSON `token`-header client for authenticated `rest-api` document routes.
 * Adapters are injectable for deterministic unit tests without mutating globals.
 */
export function createRestApiClient(adapter: Partial<RestApiAdapter> = {}): RestApiClient {
  const resolved: RestApiAdapter = { ...defaultAdapter, ...adapter }

  const request = async <T>(path: string, options: RestApiRequestOptions): Promise<T> => {
    if (options.requireOnline && !resolved.isOnline()) {
      throw new Error(OFFLINE_ERROR_MESSAGE)
    }

    const token = options.token !== undefined ? options.token : await resolved.getAccessToken()
    if (options.requireAuth && !token) {
      throw new Error('Authentication required')
    }

    const headers: Record<string, string> = {}
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json'
    }
    if (token) {
      headers.token = token
    }

    const init: RequestInit = {
      method: options.method ?? 'GET',
      headers
    }
    if (options.body !== undefined) {
      init.body = JSON.stringify(options.body)
    }
    if (options.signal !== undefined) {
      init.signal = options.signal
    }

    const normalizedPath = path.startsWith('/') ? path : `/${path}`
    const response = await resolved.fetch(`${resolved.getBaseUrl()}${normalizedPath}`, init)

    if (!response.ok) {
      const errBody = await parseJsonSafe(response)
      const errObj =
        errBody?.error && typeof errBody.error === 'object'
          ? (errBody.error as Record<string, unknown>)
          : null
      const code = typeof errObj?.code === 'string' ? errObj.code : undefined
      const serverMsg = typeof errObj?.message === 'string' ? errObj.message : undefined
      const fallback = resolveFallbackError(options.fallbackError, response.status)
      const message =
        options.useServerErrorMessage && serverMsg && serverMsg.trim().length > 0
          ? serverMsg
          : fallback
      const retryAfter = response.headers?.get?.('Retry-After') ?? null
      throw new RestApiError(message, {
        status: response.status,
        code,
        retryAfter,
        details: errObj ?? errBody ?? undefined
      })
    }

    const envelope = options.envelope ?? 'strict'
    if (envelope === 'void') {
      return undefined as T
    }

    const json = await parseJsonSafe(response)
    const invalidError =
      options.invalidResponseError ?? resolveFallbackError(options.fallbackError, response.status)

    if (envelope === 'optional') {
      return (json?.data ?? json ?? { success: true }) as T
    }

    const isEnvelopeOk = envelope === 'data' ? json?.success !== false : Boolean(json?.success)
    if (!json || !isEnvelopeOk || json.data === undefined || json.data === null) {
      throw new Error(invalidError)
    }
    return json.data as T
  }

  return { request }
}

const defaultClient = createRestApiClient()

export const restApiRequest: RestApiClient['request'] = (path, options) =>
  defaultClient.request(path, options)
