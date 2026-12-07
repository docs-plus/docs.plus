export const INVITE_TOKEN_STORAGE_KEY = 'docsplus:pending-invite-token'
export const INVITE_TOKEN_TTL_MS = 30 * 60 * 1000

const MAX_INVITE_TOKEN_LENGTH = 256
const INVITE_TOKEN_RE = /^dp[ie]_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const INVITE_FRAGMENT_PREFIX_RE = /^#?dp[iet]_/i

interface StoredInviteToken {
  token: string
  expiresAt: number
}

function getStorage(kind: 'session' | 'local'): Storage | null {
  if (typeof window === 'undefined') return null
  try {
    return kind === 'session' ? window.sessionStorage : window.localStorage
  } catch {
    return null
  }
}

function removeFromStorage(kind: 'session' | 'local'): void {
  const storage = getStorage(kind)
  if (!storage) return
  try {
    storage.removeItem(INVITE_TOKEN_STORAGE_KEY)
  } catch {
    // Blocked storage holds no removable entry.
  }
}

function writeToStorage(kind: 'session' | 'local', payload: StoredInviteToken): boolean {
  const storage = getStorage(kind)
  if (!storage) return false
  try {
    storage.setItem(INVITE_TOKEN_STORAGE_KEY, JSON.stringify(payload))
    return true
  } catch {
    return false
  }
}

function parseStoredPayload(raw: string | null, now: number): StoredInviteToken | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<StoredInviteToken>
    if (
      !parsed ||
      !isValidInviteToken(parsed.token) ||
      typeof parsed.expiresAt !== 'number' ||
      !Number.isFinite(parsed.expiresAt) ||
      parsed.expiresAt <= now
    ) {
      return null
    }
    return { token: parsed.token, expiresAt: parsed.expiresAt }
  } catch {
    return null
  }
}

/** Validates a `dpi_` or `dpe_` invite token shape before stashing or calling the API. */
export function isValidInviteToken(value: string | null | undefined): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_INVITE_TOKEN_LENGTH &&
    INVITE_TOKEN_RE.test(value)
  )
}

/** True when a URL hash carries an invite or transfer prefix that must be stripped immediately. */
export function hasInviteFragmentPrefix(hash: string | null | undefined): boolean {
  return typeof hash === 'string' && INVITE_FRAGMENT_PREFIX_RE.test(hash)
}

/** Extracts a valid `dpi_` or `dpe_` token from a raw `window.location.hash` value. */
export function extractInviteTokenFromHash(hash: string | null | undefined): string | null {
  if (typeof hash !== 'string' || !hash) return null
  const candidate = hash.startsWith('#') ? hash.slice(1) : hash
  return isValidInviteToken(candidate) ? candidate : null
}

/**
 * Stashes an invite token in `sessionStorage` only (30-min TTL) for same-tab OAuth returns.
 * Never writes to `localStorage` so bearer secrets stay scoped to the active tab by default.
 */
export function stashInviteToken(token: string, now = Date.now()): boolean {
  if (!isValidInviteToken(token)) return false
  removeFromStorage('local')
  return writeToStorage('session', { token, expiresAt: now + INVITE_TOKEN_TTL_MS })
}

/**
 * Mirrors an invite token to `localStorage` (30-min TTL) right before starting email/magic-link
 * sign-in so a cross-tab return can pick it up once and delete it immediately.
 */
export function mirrorInviteTokenForEmailSignIn(token: string, now = Date.now()): boolean {
  if (!isValidInviteToken(token)) return false

  let expiresAt = now + INVITE_TOKEN_TTL_MS
  const sessionStorage = getStorage('session')
  if (sessionStorage) {
    try {
      const existing = parseStoredPayload(sessionStorage.getItem(INVITE_TOKEN_STORAGE_KEY), now)
      if (existing && existing.token === token) {
        expiresAt = existing.expiresAt
      }
    } catch {
      // Fall back to a fresh TTL when sessionStorage cannot be read.
    }
  }

  const payload: StoredInviteToken = { token, expiresAt }
  const wroteSession = writeToStorage('session', payload)
  const wroteLocal = writeToStorage('local', payload)
  return wroteSession || wroteLocal
}

/**
 * Reads the stashed invite token (`sessionStorage` first, then one-shot `localStorage` fallback).
 * A `localStorage` hit is deleted immediately on read and promoted into `sessionStorage`.
 */
export function readStashedInviteToken(now = Date.now()): string | null {
  const session = getStorage('session')
  if (session) {
    try {
      const rawSession = session.getItem(INVITE_TOKEN_STORAGE_KEY)
      if (rawSession !== null) {
        const parsed = parseStoredPayload(rawSession, now)
        if (parsed) return parsed.token
        removeFromStorage('session')
      }
    } catch {
      // Ignore inaccessible sessionStorage and try cross-tab fallback.
    }
  }

  const local = getStorage('local')
  if (!local) return null
  try {
    const rawLocal = local.getItem(INVITE_TOKEN_STORAGE_KEY)
    if (rawLocal === null) return null
    removeFromStorage('local')
    const parsed = parseStoredPayload(rawLocal, now)
    if (!parsed) return null
    writeToStorage('session', parsed)
    return parsed.token
  } catch {
    return null
  }
}

/** Removes any stashed invite token from both `sessionStorage` and `localStorage`. */
export function clearStashedInviteToken(): void {
  removeFromStorage('session')
  removeFromStorage('local')
}

/** Reads a valid invite token and clears both storage layers immediately. */
export function consumeStashedInviteToken(now = Date.now()): string | null {
  const token = readStashedInviteToken(now)
  clearStashedInviteToken()
  return token
}
