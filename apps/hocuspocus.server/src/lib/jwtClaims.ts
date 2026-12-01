import { isRecord } from './isRecord'

/**
 * Reads a JWT payload without checking the signature. Before verify, use it only
 * to refuse a token. To accept one, `verifySupabaseTokenOutcome` must accept it
 * first: Supabase Auth checks the signature, so a second network call adds nothing.
 */
export const decodeJwtClaims = (token: string): Record<string, unknown> | null => {
  const payload = token.split('.')[1]
  if (!payload) return null
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    return isRecord(claims) ? claims : null
  } catch {
    return null
  }
}

/**
 * An OAuth grant mints `client_id`; a browser session never does. Such a token
 * belongs to `/api/mcp` only, so every other user surface refuses it.
 */
export const isConnectedAppToken = (token: string): boolean =>
  decodeJwtClaims(token)?.client_id !== undefined

/** True when a JWT carries a numeric `exp` claim that has already elapsed. */
export const isJwtExpired = (token: string, nowSec = Math.floor(Date.now() / 1000)): boolean => {
  const exp = decodeJwtClaims(token)?.exp
  return typeof exp === 'number' && exp <= nowSec
}
