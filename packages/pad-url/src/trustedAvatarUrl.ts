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

function extractAuthority(
  trimmed: string
): { authority: string; authorityEnd: number; afterScheme: string } | null {
  const schemeEnd = trimmed.indexOf('://')
  if (schemeEnd === -1) return null
  const afterScheme = trimmed.slice(schemeEnd + 3)
  const authorityEnd = afterScheme.search(/[/?#]/)
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd)
  return { authority, authorityEnd, afterScheme }
}

/** Parses and validates a Supabase origin for `user_avatars` storage URLs. */
export function parseAllowedStorageOrigin(
  supabaseUrl?: string | null,
  options?: StorageOriginOptions
): string | null {
  if (typeof supabaseUrl !== 'string') return null
  const trimmed = supabaseUrl.trim()
  if (!trimmed || hasControlOrBackslash(trimmed) || !HTTPS_OR_HTTP_PREFIX.test(trimmed)) return null

  const parts = extractAuthority(trimmed)
  if (!parts || parts.authority.includes('@')) return null

  try {
    const parsed = new URL(trimmed)
    if (parsed.username || parsed.password) return null
    if (parsed.protocol === 'https:') return parsed.origin
    if (
      (options?.allowLocalhostHttp ?? true) &&
      parsed.protocol === 'http:' &&
      isLocalhostHost(parsed.hostname)
    ) {
      return parsed.origin
    }
    return null
  } catch {
    return null
  }
}

function hasSafeBucketPath(rawPath: string, normalizedPath: string): boolean {
  if (!rawPath.startsWith(AVATAR_BUCKET_PREFIX)) return false
  if (!normalizedPath.startsWith(AVATAR_BUCKET_PREFIX)) return false
  if (rawPath.includes('//') || normalizedPath.includes('//')) return false
  if (rawPath.includes('..') || normalizedPath.includes('..')) return false
  if (ENCODED_TRAVERSAL_PATTERN.test(rawPath) || ENCODED_TRAVERSAL_PATTERN.test(normalizedPath)) {
    return false
  }

  const rawTail = rawPath.slice(AVATAR_BUCKET_PREFIX.length)
  const normalizedTail = normalizedPath.slice(AVATAR_BUCKET_PREFIX.length)
  if (!rawTail || !normalizedTail) return false

  if (rawTail.split('/').some((seg) => !seg || seg === '.' || seg === '..')) return false
  if (normalizedTail.split('/').some((seg) => !seg || seg === '.' || seg === '..')) return false

  try {
    const decoded = decodeURIComponent(normalizedTail)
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
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || hasControlOrBackslash(trimmed) || !HTTPS_OR_HTTP_PREFIX.test(trimmed)) return null

  const parts = extractAuthority(trimmed)
  if (!parts || parts.authority.includes('@')) return null

  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return null
  }

  if (url.username || url.password) return null
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null

  if (
    url.protocol === 'https:' &&
    url.port === '' &&
    OAUTH_AVATAR_HOST_PATTERN.test(url.hostname)
  ) {
    return url.href
  }

  const storageOrigin = parseAllowedStorageOrigin(allowedStorageOrigin, options)
  if (!storageOrigin || url.origin !== storageOrigin) return null

  if (parts.authorityEnd === -1 || parts.afterScheme[parts.authorityEnd] !== '/') return null
  const rawPathAndRest = parts.afterScheme.slice(parts.authorityEnd)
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
