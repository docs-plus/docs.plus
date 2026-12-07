import { describe, expect, it } from 'bun:test'

import {
  buildAvatarBucketUrl,
  parseAllowedStorageOrigin,
  resolveUserAvatarUrl,
  trustedAvatarUrl
} from './trustedAvatarUrl'

const PROD_SUPABASE = 'https://tglymsfloxmouzjuoycu.supabase.co'
const LOCAL_SUPABASE = 'http://localhost:54321'
const LOOPBACK_SUPABASE = 'http://127.0.0.1:54321'
const USER_ID = '550e8400-e29b-41d4-a716-446655440000'

describe('parseAllowedStorageOrigin', () => {
  it('normalizes HTTPS and localhost HTTP Supabase origins and strips paths/trailing slashes', () => {
    expect(parseAllowedStorageOrigin(PROD_SUPABASE)).toBe(PROD_SUPABASE)
    expect(parseAllowedStorageOrigin(`${PROD_SUPABASE}/`)).toBe(PROD_SUPABASE)
    expect(parseAllowedStorageOrigin(`${PROD_SUPABASE}/rest/v1`)).toBe(PROD_SUPABASE)
    expect(parseAllowedStorageOrigin(LOCAL_SUPABASE)).toBe(LOCAL_SUPABASE)
    expect(parseAllowedStorageOrigin(LOOPBACK_SUPABASE)).toBe(LOOPBACK_SUPABASE)
  })

  it('rejects localhost HTTP when allowLocalhostHttp is false', () => {
    expect(parseAllowedStorageOrigin(LOCAL_SUPABASE, { allowLocalhostHttp: false })).toBeNull()
    expect(parseAllowedStorageOrigin(LOOPBACK_SUPABASE, { allowLocalhostHttp: false })).toBeNull()
    expect(parseAllowedStorageOrigin(PROD_SUPABASE, { allowLocalhostHttp: false })).toBe(
      PROD_SUPABASE
    )
  })

  it('rejects remote HTTP, userinfo (including empty @), control chars, and non-http(s) schemes', () => {
    const invalid = [
      null,
      undefined,
      '',
      '   ',
      'http://remote.supabase.co',
      'https://user:pass@tglymsfloxmouzjuoycu.supabase.co',
      'https://@tglymsfloxmouzjuoycu.supabase.co',
      'https://evil.test@tglymsfloxmouzjuoycu.supabase.co',
      'javascript://tglymsfloxmouzjuoycu.supabase.co',
      'ftp://tglymsfloxmouzjuoycu.supabase.co',
      'https://tglymsfloxmouzjuoycu.supabase.co\n/foo',
      'https://tglymsfloxmouzjuoycu.supabase.co\\foo',
      '//tglymsfloxmouzjuoycu.supabase.co'
    ]
    for (const candidate of invalid) {
      expect(parseAllowedStorageOrigin(candidate)).toBeNull()
    }
  })
})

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
    const userFolderPhoto = `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/${USER_ID}/avatar.png?1700000000`
    expect(trustedAvatarUrl(prodPhoto, PROD_SUPABASE)).toBe(prodPhoto)
    expect(trustedAvatarUrl(prodPhoto, `${PROD_SUPABASE}/`)).toBe(prodPhoto)
    expect(trustedAvatarUrl(userFolderPhoto, PROD_SUPABASE)).toBe(userFolderPhoto)
  })

  it('allows http localhost and 127.0.0.1 only when configured and permitted', () => {
    const localPhoto = `${LOCAL_SUPABASE}/storage/v1/object/public/user_avatars/abc.png`
    const loopbackPhoto = `${LOOPBACK_SUPABASE}/storage/v1/object/public/user_avatars/abc.png`

    expect(trustedAvatarUrl(localPhoto, LOCAL_SUPABASE)).toBe(localPhoto)
    expect(trustedAvatarUrl(loopbackPhoto, LOOPBACK_SUPABASE)).toBe(loopbackPhoto)
    expect(trustedAvatarUrl(localPhoto, LOCAL_SUPABASE, { allowLocalhostHttp: false })).toBeNull()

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
      `https://@tglymsfloxmouzjuoycu.supabase.co/storage/v1/object/public/user_avatars/abc.png`,
      `${PROD_SUPABASE}:8443/storage/v1/object/public/user_avatars/abc.png`,
      'http://tglymsfloxmouzjuoycu.supabase.co/storage/v1/object/public/user_avatars/abc.png',
      'https://other.supabase.co/storage/v1/object/public/user_avatars/abc.png',
      'https://tracker.evil.test/pixel.png'
    ]

    for (const url of cases) {
      expect(trustedAvatarUrl(url, PROD_SUPABASE)).toBeNull()
    }
    // Empty userinfo in configured storage origin must also be rejected.
    expect(
      trustedAvatarUrl(
        `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/abc.png`,
        'https://@tglymsfloxmouzjuoycu.supabase.co'
      )
    ).toBeNull()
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
      'ftp://lh3.googleusercontent.com/x.png',
      'data:image/svg+xml,<svg onload=alert(1)>',
      'data:text/plain,https://lh3.googleusercontent.com/x.png',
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

describe('buildAvatarBucketUrl', () => {
  it('strips trailing slashes and paths from supabaseUrl so bucket URLs pass trustedAvatarUrl', () => {
    const expected = `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/${USER_ID}/avatar.png?1700000000`
    expect(buildAvatarBucketUrl(PROD_SUPABASE, USER_ID, '1700000000')).toBe(expected)
    expect(buildAvatarBucketUrl(`${PROD_SUPABASE}/`, USER_ID, 1700000000)).toBe(expected)
    expect(buildAvatarBucketUrl(`${PROD_SUPABASE}///rest/v1`, USER_ID, '1700000000')).toBe(expected)
    expect(buildAvatarBucketUrl(LOCAL_SUPABASE, USER_ID)).toBe(
      `${LOCAL_SUPABASE}/storage/v1/object/public/user_avatars/${USER_ID}/avatar.png`
    )
    expect(trustedAvatarUrl(expected, `${PROD_SUPABASE}/`)).toBe(expected)
  })

  it('rejects invalid origins, traversal userIds, and control characters', () => {
    expect(buildAvatarBucketUrl(undefined, USER_ID, '1')).toBeNull()
    expect(buildAvatarBucketUrl('http://remote.supabase.co', USER_ID, '1')).toBeNull()
    expect(buildAvatarBucketUrl('https://@abc.supabase.co', USER_ID, '1')).toBeNull()
    expect(buildAvatarBucketUrl(PROD_SUPABASE, '', '1')).toBeNull()
    expect(buildAvatarBucketUrl(PROD_SUPABASE, '.', '1')).toBeNull()
    expect(buildAvatarBucketUrl(PROD_SUPABASE, '..', '1')).toBeNull()
    expect(buildAvatarBucketUrl(PROD_SUPABASE, '../media', '1')).toBeNull()
    expect(buildAvatarBucketUrl(PROD_SUPABASE, 'a/b', '1')).toBeNull()
    expect(buildAvatarBucketUrl(PROD_SUPABASE, USER_ID, '123\n456')).toBeNull()
  })
})

describe('resolveUserAvatarUrl', () => {
  it('prefers uploaded user_avatars bucket URL when id and avatarUpdatedAt exist, falling back to trusted avatarUrl', () => {
    const google = 'https://lh3.googleusercontent.com/a/real-photo'
    const updatedAt = '2026-12-07T10:00:00.000Z'
    const expectedBucket = `${PROD_SUPABASE}/storage/v1/object/public/user_avatars/${USER_ID}/avatar.png?${encodeURIComponent(updatedAt)}`

    expect(
      resolveUserAvatarUrl(
        { id: USER_ID, avatarUrl: google, avatarUpdatedAt: updatedAt },
        PROD_SUPABASE
      )
    ).toBe(expectedBucket)

    expect(
      resolveUserAvatarUrl(
        { id: USER_ID, avatarUrl: null, avatarUpdatedAt: updatedAt },
        PROD_SUPABASE
      )
    ).toBe(expectedBucket)

    expect(
      resolveUserAvatarUrl({ id: USER_ID, avatarUrl: google, avatarUpdatedAt: null }, PROD_SUPABASE)
    ).toBe(google)

    // Without configured supabaseUrl, falls through cleanly to trusted Google OAuth URL.
    expect(
      resolveUserAvatarUrl({ id: USER_ID, avatarUrl: google, avatarUpdatedAt: updatedAt }, null)
    ).toBe(google)

    expect(
      resolveUserAvatarUrl(
        { id: USER_ID, avatarUrl: 'https://tracker.evil.test/pixel.png', avatarUpdatedAt: null },
        PROD_SUPABASE
      )
    ).toBeNull()
  })
})
