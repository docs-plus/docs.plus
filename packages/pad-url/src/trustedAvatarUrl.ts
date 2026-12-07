import type { StorageOriginOptions } from './types'

const OAUTH_AVATAR_HOST_PATTERN = /^lh\d+\.googleusercontent\.com$/i
const AVATAR_BUCKET_PREFIX = '/storage/v1/object/public/user_avatars/'
const ENCODED_TRAVERSAL_PATTERN = /%(?:2e|2f|5c|00)/i
const HTTPS_OR_HTTP_PREFIX = /^https?:\/\//i

function hasControlOrBackslash(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f || code === 0x5c) return true
  }
  return false
}

export function isLocalhostHost(hostname: string | null | undefined): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1'
}

function parseHttpUrlWithAuthority(
  raw: unknown
): { url: URL; authorityEnd: number; afterScheme: string } | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || hasControlOrBackslash(trimmed) || !HTTPS_OR_HTTP_PREFIX.test(trimmed)) return null

  const schemeEnd = trimmed.indexOf('://')
  if (schemeEnd === -1) return null
  const afterScheme = trimmed.slice(schemeEnd + 3)
  const authorityEnd = afterScheme.search(/[/?#]/)
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd)
  if (authority.includes('@')) return null

  try {
    const url = new URL(trimmed)
    if (url.username || url.password) return null
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    return { url, authorityEnd, afterScheme }
  } catch {
    return null
  }
}

/** Parses and validates a Supabase origin for `user_avatars` storage URLs. */
export function parseAllowedStorageOrigin(
  supabaseUrl?: string | null,
  options?: StorageOriginOptions
): string | null {
  const parsed = parseHttpUrlWithAuthority(supabaseUrl)
  if (!parsed) return null

  const { url } = parsed
  if (url.protocol === 'https:') return url.origin
  if (
    (options?.allowLocalhostHttp ?? true) &&
    url.protocol === 'http:' &&
    isLocalhostHost(url.hostname)
  ) {
    return url.origin
  }
  return null
}

function hasSafeBucketPath(rawPath: string, normalizedPath: string): boolean {
  for (const path of [rawPath, normalizedPath]) {
    if (!path.startsWith(AVATAR_BUCKET_PREFIX)) return false
    if (path.includes('//') || path.includes('..') || ENCODED_TRAVERSAL_PATTERN.test(path)) {
      return false
    }
    const tail = path.slice(AVATAR_BUCKET_PREFIX.length)
    if (!tail || tail.split('/').some((seg) => !seg || seg === '.' || seg === '..')) return false
  }

  try {
    const decoded = decodeURIComponent(normalizedPath.slice(AVATAR_BUCKET_PREFIX.length))
    if (
      !decoded.trim() ||
      hasControlOrBackslash(decoded) ||
      decoded.includes('..') ||
      decoded.includes('//') ||
      ENCODED_TRAVERSAL_PATTERN.test(decoded)
    ) {
      return false
    }
    if (decoded.split('/').some((seg) => !seg.trim() || seg === '.' || seg === '..')) return false
  } catch {
    return false
  }

  return true
}

/** Allows only Google OAuth avatars and the configured Supabase `user_avatars` bucket. */
export function trustedAvatarUrl(
  raw: unknown,
  allowedStorageOrigin?: string | null,
  options?: StorageOriginOptions
): string | null {
  const parsed = parseHttpUrlWithAuthority(raw)
  if (!parsed) return null

  const { url, authorityEnd, afterScheme } = parsed
  if (
    url.protocol === 'https:' &&
    url.port === '' &&
    OAUTH_AVATAR_HOST_PATTERN.test(url.hostname)
  ) {
    return url.href
  }

  const storageOrigin = parseAllowedStorageOrigin(allowedStorageOrigin, options)
  if (!storageOrigin || url.origin !== storageOrigin) return null

  if (authorityEnd === -1 || afterScheme[authorityEnd] !== '/') return null
  const rawPathAndRest = afterScheme.slice(authorityEnd)
  const queryOrHash = rawPathAndRest.search(/[?#]/)
  const rawPath = queryOrHash === -1 ? rawPathAndRest : rawPathAndRest.slice(0, queryOrHash)

  return hasSafeBucketPath(rawPath, url.pathname) ? url.href : null
}

/**
 * Builds and validates a public `user_avatars/{userId}/avatar.png` URL against the
 * normalized Supabase origin, preventing trailing-slash `//storage/` and path-injection bugs.
 */
export function buildAvatarBucketUrl(
  supabaseUrl: string | null | undefined,
  userId: string,
  cacheBust?: string | number | null,
  options?: StorageOriginOptions
): string | null {
  const origin = parseAllowedStorageOrigin(supabaseUrl, options)
  if (!origin) return null

  const trimmedId = typeof userId === 'string' ? userId.trim() : ''
  if (!trimmedId || hasControlOrBackslash(trimmedId)) return null

  const stamp = cacheBust != null ? String(cacheBust).trim() : ''
  if (hasControlOrBackslash(stamp)) return null

  const query = stamp ? `?${encodeURIComponent(stamp)}` : ''
  const candidate = `${origin}${AVATAR_BUCKET_PREFIX}${encodeURIComponent(trimmedId)}/avatar.png${query}`
  return trustedAvatarUrl(candidate, origin, options)
}

export interface UserAvatarInput {
  id?: string | null
  avatarUrl?: string | null
  avatarUpdatedAt?: string | number | null
}

/**
 * Resolves a user's email- and browser-safe avatar URL with webapp `Avatar.tsx` parity:
 * 1. Uploaded `user_avatars/{id}/avatar.png?{avatarUpdatedAt}` when `id` and `avatarUpdatedAt` exist.
 * 2. Trusted `avatarUrl` (Google OAuth or configured Supabase `user_avatars` bucket).
 * 3. `null` when no real user image is available.
 */
export function resolveUserAvatarUrl(
  user: UserAvatarInput,
  supabaseUrl?: string | null,
  options?: StorageOriginOptions
): string | null {
  if (user.id && user.avatarUpdatedAt != null && String(user.avatarUpdatedAt).trim() !== '') {
    const bucketUrl = buildAvatarBucketUrl(supabaseUrl, user.id, user.avatarUpdatedAt, options)
    if (bucketUrl) return bucketUrl
  }
  return trustedAvatarUrl(user.avatarUrl, supabaseUrl, options)
}
