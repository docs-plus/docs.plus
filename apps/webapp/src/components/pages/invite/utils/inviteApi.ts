import type {
  InviteDeclineOutcome,
  InvitePreviewData,
  InvitePreviewOutcome,
  InviteRedeemData,
  InviteRedeemOutcome
} from '../types'

interface ApiEnvelope<T> {
  success?: boolean
  data?: T
  error?: {
    code?: string
    message?: string
  }
}

type InviteMutationBaseOutcome =
  | { kind: 'invalid' }
  | { kind: 'document-unavailable' }
  | { kind: 'unauthorized' }
  | { kind: 'error'; message: string }

const getApiBase = (): string | null => {
  const base = process.env.NEXT_PUBLIC_RESTAPI_URL?.replace(/\/+$/, '')
  return base || null
}

async function safeReadJson<T>(response: Response): Promise<ApiEnvelope<T> | null> {
  try {
    return (await response.json()) as ApiEnvelope<T>
  } catch {
    return null
  }
}

async function postInviteMutation<TData, TExtra>(args: {
  path: string
  accessToken: string
  body: Record<string, unknown>
  signal?: AbortSignal
  fallbackError: string
  onForbidden?: (json: ApiEnvelope<TData> | null) => InviteMutationBaseOutcome | TExtra
  onOk: (json: ApiEnvelope<TData> | null) => InviteMutationBaseOutcome | TExtra
}): Promise<InviteMutationBaseOutcome | TExtra> {
  const apiBase = getApiBase()
  if (!apiBase) {
    return {
      kind: 'error',
      message: 'Invite service is unavailable. Try again in a moment.'
    }
  }

  try {
    const response = await fetch(`${apiBase}${args.path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${args.accessToken}`
      },
      body: JSON.stringify(args.body),
      signal: args.signal
    })

    if (response.status === 404) return { kind: 'invalid' }
    if (response.status === 410) return { kind: 'document-unavailable' }
    if (response.status === 401) return { kind: 'unauthorized' }

    const json = await safeReadJson<TData>(response)

    if (response.status === 403 && args.onForbidden) return args.onForbidden(json)
    if (response.status === 429) {
      return { kind: 'error', message: 'Too many requests. Wait a moment and try again.' }
    }
    if (!response.ok) {
      return { kind: 'error', message: json?.error?.message || args.fallbackError }
    }

    return args.onOk(json)
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    return {
      kind: 'error',
      message: 'docs.plus could not be reached. Check your connection and try again.'
    }
  }
}

/** Fetches invite metadata without putting the token in any URL or query string. */
export async function previewInviteToken(
  token: string,
  accessToken?: string | null,
  signal?: AbortSignal
): Promise<InvitePreviewOutcome> {
  const apiBase = getApiBase()
  if (!apiBase) return { kind: 'unavailable' }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`

  try {
    const response = await fetch(`${apiBase}/documents/invites/preview`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ token }),
      signal
    })

    if (response.status === 404) return { kind: 'invalid' }
    if (response.status === 429) return { kind: 'rate-limited' }
    if (!response.ok) return { kind: 'unavailable' }

    const json = await safeReadJson<InvitePreviewData>(response)
    if (!json?.success || !json.data) return { kind: 'unavailable' }
    return { kind: 'ok', data: json.data }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    return { kind: 'unavailable' }
  }
}

/** Redeems an invite token for the signed-in caller using a bearer Authorization header. */
export function redeemInviteToken(args: {
  token: string
  accessToken: string
  confirmMismatch?: boolean
  signal?: AbortSignal
}): Promise<InviteRedeemOutcome> {
  return postInviteMutation<
    InviteRedeemData,
    { kind: 'ok'; data: InviteRedeemData } | { kind: 'email-mismatch-forbidden' }
  >({
    path: '/documents/invites/redeem',
    accessToken: args.accessToken,
    body: args.confirmMismatch
      ? { token: args.token, confirmMismatch: true }
      : { token: args.token },
    signal: args.signal,
    fallbackError: 'Could not accept this invitation right now. Try again shortly.',
    onForbidden: (json) =>
      json?.error?.code === 'EMAIL_MISMATCH_FORBIDDEN'
        ? { kind: 'email-mismatch-forbidden' }
        : {
            kind: 'error',
            message: json?.error?.message || 'You cannot accept this invitation with this account.'
          },
    onOk: (json) =>
      json?.success && json.data
        ? { kind: 'ok', data: json.data }
        : { kind: 'error', message: 'Could not accept this invitation right now.' }
  })
}

/** Declines a pending ownership-transfer token (`dpt_`) using a bearer Authorization header. */
export function declineInviteToken(args: {
  token: string
  accessToken: string
  signal?: AbortSignal
}): Promise<InviteDeclineOutcome> {
  return postInviteMutation<{ declined?: boolean }, { kind: 'ok' }>({
    path: '/documents/invites/decline',
    accessToken: args.accessToken,
    body: { token: args.token },
    signal: args.signal,
    fallbackError: 'Could not decline this ownership transfer right now. Try again shortly.',
    onOk: () => ({ kind: 'ok' })
  })
}
