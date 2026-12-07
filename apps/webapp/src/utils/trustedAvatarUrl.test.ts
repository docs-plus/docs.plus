import Config from '@config'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { buildAvatarBucketUrl, getServiceWorkerUrl, trustedAvatarUrl } from './trustedAvatarUrl'

const PROD_SUPABASE = 'https://tglymsfloxmouzjuoycu.supabase.co'
const LOCAL_SUPABASE = 'http://localhost:54321'
const LOOPBACK_SUPABASE = 'http://127.0.0.1:54321'
const USER_ID = '550e8400-e29b-41d4-a716-446655440000'
const FALLBACK_ICON = '/icons/android-chrome-192x192.png'

const CANONICAL_AVATAR_VECTORS: readonly unknown[] = [
  // Allowed Google OAuth avatars
  'https://lh3.googleusercontent.com/a/foo',
  'https://lh12.googleusercontent.com/a/ACg8ocK=s96-c',
  'HTTPS://LH3.GOOGLEUSERCONTENT.COM/a/foo',
  // Storage URLs across prod / local / loopback
  `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/abc.png`,
  `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/${USER_ID}/avatar.png?1700000000`,
  `${LOCAL_SUPABASE}/storage/v1/object/public/user_avatars/abc.png`,
  `${LOOPBACK_SUPABASE}/storage/v1/object/public/user_avatars/abc.png`,
  // Subdomain, userinfo (including empty @), port, and protocol spoofs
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
  'https://tglymsfloxmouzjuoycu.supabase.co@evil.test/storage/v1/object/public/user_avatars/abc.png',
  'https://evil.test@tglymsfloxmouzjuoycu.supabase.co/storage/v1/object/public/user_avatars/abc.png',
  'https://@tglymsfloxmouzjuoycu.supabase.co/storage/v1/object/public/user_avatars/abc.png',
  `${PROD_SUPABASE}:8443/storage/v1/object/public/user_avatars/abc.png`,
  'http://tglymsfloxmouzjuoycu.supabase.co/storage/v1/object/public/user_avatars/abc.png',
  'http://remote.supabase.co/storage/v1/object/public/user_avatars/abc.png',
  'https://other.supabase.co/storage/v1/object/public/user_avatars/abc.png',
  'https://evil.example/storage/v1/object/public/user_avatars/x.png',
  'https://tracker.evil.test/pixel.png',
  // Wrong buckets, empty names, traversal, and double slashes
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
  `${PROD_SUPABASE}?/storage/v1/object/public/user_avatars/abc.png`,
  // Non-strings, empty values, control chars, and smuggled schemes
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
  'javascript://lh3.googleusercontent.com/x.png',
  'ftp://lh3.googleusercontent.com/x.png',
  'data:image/svg+xml,<svg onload=alert(1)>',
  'data:text/plain,https://lh3.googleusercontent.com/x.png',
  'blob:https://lh3.googleusercontent.com/abc',
  'vbscript:msgbox(1)',
  'https://lh3.googleusercontent.com/a\n/foo',
  'https://lh3.googleusercontent.com/a\\foo'
]

describe('webapp avatar URL helpers', () => {
  const originalSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL

  afterEach(() => {
    if (originalSupabaseUrl === undefined) {
      delete process.env.NEXT_PUBLIC_SUPABASE_URL
    } else {
      process.env.NEXT_PUBLIC_SUPABASE_URL = originalSupabaseUrl
    }
  })

  it('normalizes trailing slashes in Config.app.profile.getAvatarURL so trustedAvatarUrl accepts it', () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = `${PROD_SUPABASE}/`
    const built = Config.app.profile.getAvatarURL(USER_ID, '1700000000')
    expect(built).toBe(
      `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/${USER_ID}/avatar.png?1700000000`
    )
    expect(trustedAvatarUrl(built, process.env.NEXT_PUBLIC_SUPABASE_URL)).toBe(built)
    expect(buildAvatarBucketUrl(`${PROD_SUPABASE}/`, USER_ID, '1700000000')).toBe(built)
  })

  it('builds /sw.js registration URLs with only valid Supabase origins', () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL
    expect(getServiceWorkerUrl(PROD_SUPABASE)).toBe(
      `/sw.js?supabaseOrigin=${encodeURIComponent(PROD_SUPABASE)}`
    )
    expect(getServiceWorkerUrl(`${PROD_SUPABASE}/rest/v1`)).toBe(
      `/sw.js?supabaseOrigin=${encodeURIComponent(PROD_SUPABASE)}`
    )
    expect(getServiceWorkerUrl(LOCAL_SUPABASE)).toBe(
      `/sw.js?supabaseOrigin=${encodeURIComponent(LOCAL_SUPABASE)}`
    )
    // Production HTTPS hosts never forward an http://localhost override.
    expect(getServiceWorkerUrl(LOCAL_SUPABASE, { allowLocalhostHttp: false })).toBe('/sw.js')
    expect(getServiceWorkerUrl(LOOPBACK_SUPABASE, { allowLocalhostHttp: false })).toBe('/sw.js')
    expect(getServiceWorkerUrl(undefined)).toBe('/sw.js')
    expect(getServiceWorkerUrl('')).toBe('/sw.js')
    expect(getServiceWorkerUrl('http://remote.supabase.co')).toBe('/sw.js')
    expect(getServiceWorkerUrl('https://user:pass@evil.example')).toBe('/sw.js')
    expect(getServiceWorkerUrl('https://@tglymsfloxmouzjuoycu.supabase.co')).toBe('/sw.js')
    expect(getServiceWorkerUrl('javascript://evil.example')).toBe('/sw.js')
  })
})

describe('service-worker.js parity with canonical trustedAvatarUrl', () => {
  const swSource = readFileSync(resolve(__dirname, '../../public/service-worker.js'), 'utf8')

  function createSwPushRunner(swUrl: string) {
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

    return (senderAvatar: unknown) => {
      shown.length = 0
      pushHandler({
        data: { json: () => ({ type: 'mention', sender_avatar: senderAvatar }) },
        waitUntil: () => {}
      })
      return shown[0]?.options.icon
    }
  }

  const contexts: Array<{
    name: string
    swUrl: string
    configuredOrigin: string | null
    allowLocalhostHttp: boolean
  }> = [
    {
      name: 'HTTPS production with configured Supabase origin',
      swUrl: `https://docs.plus${getServiceWorkerUrl(PROD_SUPABASE, { allowLocalhostHttp: false })}`,
      configuredOrigin: PROD_SUPABASE,
      allowLocalhostHttp: false
    },
    {
      name: 'HTTP localhost with configured local Supabase origin',
      swUrl: `http://localhost:3000${getServiceWorkerUrl(LOCAL_SUPABASE, { allowLocalhostHttp: true })}`,
      configuredOrigin: LOCAL_SUPABASE,
      allowLocalhostHttp: true
    },
    {
      name: 'HTTP 127.0.0.1 with configured loopback Supabase origin',
      swUrl: `http://127.0.0.1:3000${getServiceWorkerUrl(LOOPBACK_SUPABASE, { allowLocalhostHttp: true })}`,
      configuredOrigin: LOOPBACK_SUPABASE,
      allowLocalhostHttp: true
    },
    {
      name: 'HTTPS production with no supabaseOrigin query param',
      swUrl: 'https://docs.plus/sw.js',
      configuredOrigin: null,
      allowLocalhostHttp: false
    },
    {
      name: 'HTTPS production ignoring forged http://localhost supabaseOrigin query param',
      swUrl: `https://docs.plus/sw.js?supabaseOrigin=${encodeURIComponent(LOCAL_SUPABASE)}`,
      configuredOrigin: LOCAL_SUPABASE,
      allowLocalhostHttp: false
    },
    {
      name: 'HTTPS production rejecting empty-@ userinfo in supabaseOrigin query param',
      swUrl: `https://docs.plus/sw.js?supabaseOrigin=${encodeURIComponent('https://@tglymsfloxmouzjuoycu.supabase.co')}`,
      configuredOrigin: 'https://@tglymsfloxmouzjuoycu.supabase.co',
      allowLocalhostHttp: false
    }
  ]

  for (const ctx of contexts) {
    it(`matches canonical trustedAvatarUrl across all ${CANONICAL_AVATAR_VECTORS.length} vectors (${ctx.name})`, () => {
      const runPush = createSwPushRunner(ctx.swUrl)
      for (const candidate of CANONICAL_AVATAR_VECTORS) {
        const expected =
          trustedAvatarUrl(candidate, ctx.configuredOrigin, {
            allowLocalhostHttp: ctx.allowLocalhostHttp
          }) ?? FALLBACK_ICON
        expect(runPush(candidate)).toBe(expected)
      }
    })
  }
})
