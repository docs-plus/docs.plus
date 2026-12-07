import {
  buildAvatarBucketUrl,
  isLocalhostHost,
  parseAllowedStorageOrigin,
  type StorageOriginOptions,
  trustedAvatarUrl
} from '@docs.plus/pad-url'

export {
  buildAvatarBucketUrl,
  isLocalhostHost,
  parseAllowedStorageOrigin,
  type StorageOriginOptions,
  trustedAvatarUrl
}

/** Builds `/sw.js` with the configured Supabase origin for push avatar checks. */
export function getServiceWorkerUrl(
  supabaseUrl: string | undefined = process.env.NEXT_PUBLIC_SUPABASE_URL,
  options?: StorageOriginOptions
): string {
  const allowLocalhostHttp =
    options?.allowLocalhostHttp ??
    (typeof window === 'undefined' ? true : isLocalhostHost(window.location.hostname))
  const origin = parseAllowedStorageOrigin(supabaseUrl, { allowLocalhostHttp })
  return origin ? `/sw.js?supabaseOrigin=${encodeURIComponent(origin)}` : '/sw.js'
}
