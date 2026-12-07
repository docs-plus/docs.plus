import { getServiceWorkerUrl } from '@hooks/useServiceWorker'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { trustedAvatarUrl } from './trustedAvatarUrl'

const PROD_SUPABASE = 'https://tglymsfloxmouzjuoycu.supabase.co'
const LOCAL_SUPABASE = 'http://localhost:54321'
const LOOPBACK_SUPABASE = 'http://127.0.0.1:54321'

describe('trustedAvatarUrl', () => {
  it('allows HTTPS Google OAuth avatars on lhN hosts with default port', () => {
    expect(trustedAvatarUrl('https://lh3.googleusercontent.com/a/foo', PROD_SUPABASE)).toBe(
      'https://lh3.googleusercontent.com/a/foo'
    )
    expect(trustedAvatarUrl('https://lh12.googleusercontent.com/a/ACg8ocK=s96-c')).toBe(
      'https://lh12.googleusercontent.com/a/ACg8ocK=s96-c'
    )
    expect(trustedAvatarUrl('HTTPS://LH3.GOOGLEUSERCONTENT.COM/a/foo')).toBe(
      'https://lh3.googleusercontent.com/a/foo'
    )
  })

  it('allows configured Supabase user_avatars storage paths', () => {
    const prodPhoto = `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/abc.png`
    const userFolderPhoto = `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/550e8400-e29b-41d4-a716-446655440000/avatar.png?1700000000`
    expect(trustedAvatarUrl(prodPhoto, PROD_SUPABASE)).toBe(prodPhoto)
    expect(trustedAvatarUrl(prodPhoto, `${PROD_SUPABASE}/`)).toBe(prodPhoto)
    expect(trustedAvatarUrl(userFolderPhoto, PROD_SUPABASE)).toBe(userFolderPhoto)
  })

  it('allows http localhost and 127.0.0.1 only when configured as the Supabase origin', () => {
    const localPhoto = `${LOCAL_SUPABASE}/storage/v1/object/public/user_avatars/abc.png`
    const loopbackPhoto = `${LOOPBACK_SUPABASE}/storage/v1/object/public/user_avatars/abc.png`

    expect(trustedAvatarUrl(localPhoto, LOCAL_SUPABASE)).toBe(localPhoto)
    expect(trustedAvatarUrl(loopbackPhoto, LOOPBACK_SUPABASE)).toBe(loopbackPhoto)

    expect(trustedAvatarUrl(localPhoto, PROD_SUPABASE)).toBeNull()
    expect(trustedAvatarUrl(loopbackPhoto, PROD_SUPABASE)).toBeNull()
    expect(trustedAvatarUrl(localPhoto, LOOPBACK_SUPABASE)).toBeNull()
    expect(trustedAvatarUrl(localPhoto, undefined)).toBeNull()
    expect(
      trustedAvatarUrl(
        'http://remote.supabase.co/storage/v1/object/public/user_avatars/abc.png',
        'http://remote.supabase.co'
      )
    ).toBeNull()
  })

  it('rejects subdomain, userinfo, port, and protocol spoofs', () => {
    const cases = [
      'https://lh3.googleusercontent.com.evil.test/x.png',
      'https://evil-lh3.googleusercontent.com/x.png',
      'https://sub.lh3.googleusercontent.com/x.png',
      'https://lh.googleusercontent.com/x.png',
      'https://lh3.googleusercontent.com./x.png',
      'https://lh3.googleusercontent.com@evil.test/x.png',
      'https://evil.test@lh3.googleusercontent.com/x.png',
      'https://@lh3.googleusercontent.com/x.png',
      'https://user:pass@lh3.googleusercontent.com/x.png',
      'https://lh3.googleusercontent.com:8443/x.png',
      'http://lh3.googleusercontent.com/x.png',
      `${PROD_SUPABASE}.evil.test/storage/v1/object/public/user_avatars/abc.png`,
      `https://tglymsfloxmouzjuoycu.supabase.co@evil.test/storage/v1/object/public/user_avatars/abc.png`,
      `https://evil.test@tglymsfloxmouzjuoycu.supabase.co/storage/v1/object/public/user_avatars/abc.png`,
      `${PROD_SUPABASE}:8443/storage/v1/object/public/user_avatars/abc.png`,
      'http://tglymsfloxmouzjuoycu.supabase.co/storage/v1/object/public/user_avatars/abc.png',
      'https://other.supabase.co/storage/v1/object/public/user_avatars/abc.png',
      'https://tracker.evil.test/pixel.png'
    ]

    for (const url of cases) {
      expect(trustedAvatarUrl(url, PROD_SUPABASE)).toBeNull()
    }
  })

  it('rejects wrong buckets, empty object names, and path traversal tricks', () => {
    const cases = [
      `${PROD_SUPABASE}/storage/v1/object/public/media/x.png`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars_evil/x.png`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/%20`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/folder/`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/../media/x.png`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/a/../b.png`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/./a.png`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/%2e%2e/media/x.png`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/%2E%2e/media/x.png`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/a%2f..%2fmedia/x.png`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/..%5cmedia%5cx.png`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/%252e%252e/media/x.png`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/..\\media\\x.png`,
      `${PROD_SUPABASE}//storage/v1/object/public/user_avatars/abc.png`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars//abc.png`,
      `${PROD_SUPABASE}?/storage/v1/object/public/user_avatars/abc.png`
    ]

    for (const url of cases) {
      expect(trustedAvatarUrl(url, PROD_SUPABASE)).toBeNull()
    }
  })

  it('rejects non-strings, empty values, control chars, and smuggled schemes', () => {
    const cases: unknown[] = [
      null,
      undefined,
      123,
      {},
      '',
      '   ',
      'not a url',
      '//lh3.googleusercontent.com/a/foo',
      'javascript:alert(1)',
      'javascript://lh3.googleusercontent.com/%0aalert(1)',
      'data:image/svg+xml,<svg onload=alert(1)>',
      'blob:https://lh3.googleusercontent.com/abc',
      'vbscript:msgbox(1)',
      'https://lh3.googleusercontent.com/a\n/foo',
      'https://lh3.googleusercontent.com/a\\foo'
    ]

    for (const input of cases) {
      expect(trustedAvatarUrl(input, PROD_SUPABASE)).toBeNull()
    }
  })
})

describe('service worker push icon filtering', () => {
  const swSource = readFileSync(resolve(__dirname, '../../public/service-worker.js'), 'utf8')

  function runPush(swUrl: string, payload: Record<string, unknown>) {
    const listeners = new Map<string, (event: unknown) => void>()
    const shown: Array<{ title: string; options: Record<string, unknown> }> = []
    const mockSelf = {
      location: new URL(swUrl),
      navigator: {},
      registration: {
        showNotification: (title: string, options: Record<string, unknown>) => {
          shown.push({ title, options })
          return Promise.resolve()
        }
      },
      addEventListener: (name: string, fn: (event: unknown) => void) => {
        listeners.set(name, fn)
      }
    }
    const runner = new Function('self', 'clients', 'caches', 'console', swSource)
    runner(mockSelf, {}, {}, { info: () => {}, warn: () => {}, error: () => {} })

    const pushHandler = listeners.get('push')
    if (!pushHandler) throw new Error('push listener not registered')
    pushHandler({
      data: { json: () => payload },
      waitUntil: () => {}
    })
    return shown[0]?.options.icon
  }

  it('builds /sw.js registration URLs with only valid Supabase origins', () => {
    expect(getServiceWorkerUrl(PROD_SUPABASE)).toBe(
      `/sw.js?supabaseOrigin=${encodeURIComponent(PROD_SUPABASE)}`
    )
    expect(getServiceWorkerUrl(`${PROD_SUPABASE}/rest/v1`)).toBe(
      `/sw.js?supabaseOrigin=${encodeURIComponent(PROD_SUPABASE)}`
    )
    expect(getServiceWorkerUrl(LOCAL_SUPABASE)).toBe(
      `/sw.js?supabaseOrigin=${encodeURIComponent(LOCAL_SUPABASE)}`
    )
    expect(getServiceWorkerUrl(undefined)).toBe('/sw.js')
    expect(getServiceWorkerUrl('')).toBe('/sw.js')
    expect(getServiceWorkerUrl('http://remote.supabase.co')).toBe('/sw.js')
    expect(getServiceWorkerUrl('https://user:pass@evil.example')).toBe('/sw.js')
    expect(getServiceWorkerUrl('javascript://evil.example')).toBe('/sw.js')
  })

  it('allows only configured Supabase storage origin and Google OAuth icons', () => {
    const fallbackIcon = '/icons/android-chrome-192x192.png'
    const googleAvatar = 'https://lh3.googleusercontent.com/a/foo'
    const storageAvatar = `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/abc.png`
    const evilBucketAvatar = 'https://evil.example/storage/v1/object/public/user_avatars/x.png'
    const localAvatar = `${LOCAL_SUPABASE}/storage/v1/object/public/user_avatars/abc.png`

    const prodSwUrl = `https://docs.plus${getServiceWorkerUrl(PROD_SUPABASE)}`
    const localSwUrl = `http://localhost:3000${getServiceWorkerUrl(LOCAL_SUPABASE)}`
    const unconfiguredSwUrl = 'https://docs.plus/sw.js'

    expect(runPush(prodSwUrl, { type: 'mention', sender_avatar: googleAvatar })).toBe(googleAvatar)
    expect(runPush(prodSwUrl, { type: 'mention', sender_avatar: storageAvatar })).toBe(
      storageAvatar
    )
    expect(runPush(localSwUrl, { type: 'mention', sender_avatar: localAvatar })).toBe(localAvatar)

    // Without supabaseOrigin, only Google OAuth avatars pass; storage bucket URLs are rejected.
    expect(runPush(unconfiguredSwUrl, { type: 'mention', sender_avatar: googleAvatar })).toBe(
      googleAvatar
    )
    expect(runPush(unconfiguredSwUrl, { type: 'mention', sender_avatar: storageAvatar })).toBe(
      fallbackIcon
    )
    expect(runPush(unconfiguredSwUrl, { type: 'mention', sender_avatar: evilBucketAvatar })).toBe(
      fallbackIcon
    )

    // http localhost origin is ignored when the service worker itself runs on HTTPS production.
    const prodWithLocalOrigin = `https://docs.plus/sw.js?supabaseOrigin=${encodeURIComponent(LOCAL_SUPABASE)}`
    expect(runPush(prodWithLocalOrigin, { type: 'mention', sender_avatar: localAvatar })).toBe(
      fallbackIcon
    )

    const blocked = [
      evilBucketAvatar,
      'https://tracker.evil.test/pixel.png',
      'http://lh3.googleusercontent.com/x.png',
      'https://lh3.googleusercontent.com.evil.test/x.png',
      'https://lh3.googleusercontent.com@evil.test/x.png',
      'https://lh3.googleusercontent.com:8443/x.png',
      `${PROD_SUPABASE}/storage/v1/object/public/media/x.png`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/../media/x.png`,
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/%2e%2e/media/x.png`,
      localAvatar,
      'javascript:alert(1)',
      'javascript://lh3.googleusercontent.com/x.png',
      'data:image/svg+xml,<svg/>'
    ]
    for (const avatar of blocked) {
      expect(runPush(prodSwUrl, { type: 'mention', sender_avatar: avatar })).toBe(fallbackIcon)
    }
  })
})
