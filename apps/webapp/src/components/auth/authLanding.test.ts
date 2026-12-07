jest.mock('@utils/supabase', () => ({
  supabaseClient: {
    auth: {
      verifyOtp: jest.fn(),
      getSession: jest.fn(),
      initialize: jest.fn()
    }
  }
}))

jest.mock('@components/toast', () => ({
  Error: jest.fn(),
  Info: jest.fn(),
  Success: jest.fn()
}))

jest.mock('@utils/openInlineSignInDialog', () => ({
  openInlineSignInDialog: jest.fn()
}))

jest.mock('@utils/observability', () => ({
  captureUnknown: jest.fn()
}))

import {
  encodeNextHashRedirect,
  isEmbeddedWebView,
  NEXT_HASH_PARAM,
  restoreNextHashOnUrl,
  sanitizeNextHash
} from './authLanding'

describe('authLanding next_hash fragment preservation', () => {
  it('encodes #history?compare=since and restores it cleanly without clobbering search params', () => {
    const encoded = encodeNextHashRedirect(
      '/my-pad?chatroom=h1&msg_id=m1#history?compare=since',
      'https://docs.plus'
    )
    expect(encoded.hash).toBe('')
    expect(encoded.searchParams.get('chatroom')).toBe('h1')
    expect(encoded.searchParams.get('msg_id')).toBe('m1')
    expect(encoded.searchParams.get(NEXT_HASH_PARAM)).toBe('history?compare=since')

    // Simulate Supabase magic link appending #token_hash=
    encoded.hash = 'token_hash=abc123&type=email'
    const { restoredHash, hadParam } = restoreNextHashOnUrl(encoded, { overwriteHash: true })
    expect(hadParam).toBe(true)
    expect(restoredHash).toBe('#history?compare=since')
    expect(encoded.searchParams.has(NEXT_HASH_PARAM)).toBe(false)
    expect(encoded.hash).toBe('#history?compare=since')
    expect(encoded.searchParams.get('chatroom')).toBe('h1')
  })

  it('preserves #settings?tab=notifications across OAuth ?code= return', () => {
    const encoded = encodeNextHashRedirect('/#settings?tab=notifications', 'https://docs.plus')
    encoded.searchParams.set('code', 'pkce-code')

    const { restoredHash } = restoreNextHashOnUrl(encoded)
    expect(restoredHash).toBe('#settings?tab=notifications')
    expect(encoded.searchParams.get('code')).toBe('pkce-code')
    expect(encoded.searchParams.has(NEXT_HASH_PARAM)).toBe(false)
    expect(encoded.hash).toBe('#settings?tab=notifications')
  })

  it('rejects auth token fragments and control characters in sanitizeNextHash', () => {
    expect(sanitizeNextHash('#token_hash=abc')).toBe('')
    expect(sanitizeNextHash('access_token=secret')).toBe('')
    expect(sanitizeNextHash('settings\r\nLocation: evil')).toBe('')
    expect(sanitizeNextHash('#notifications')).toBe('notifications')
  })
})

describe('isEmbeddedWebView', () => {
  it('detects mail and social in-app WebViews where Google OAuth is blocked', () => {
    expect(
      isEmbeddedWebView(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/300.0 Mobile/15E148'
      )
    ).toBe(true)
    expect(
      isEmbeddedWebView(
        'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'
      )
    ).toBe(true)
    expect(isEmbeddedWebView('Mozilla/5.0 Outlook/4.2401')).toBe(true)
    expect(isEmbeddedWebView('Mozilla/5.0 Instagram 310.0')).toBe(true)
    expect(isEmbeddedWebView('Mozilla/5.0 [FBAN/FBIOS;FBAV/440.0]')).toBe(true)
    expect(isEmbeddedWebView('Mozilla/5.0 [FB_IAB/FB4A;FBAV/440.0]')).toBe(true)
    expect(isEmbeddedWebView('Mozilla/5.0 WhatsApp/2.24.1')).toBe(true)
    expect(isEmbeddedWebView('Mozilla/5.0 Gmail/6.0')).toBe(true)
    expect(isEmbeddedWebView('Mozilla/5.0 Line/14.1.0')).toBe(true)
  })

  it('does not flag standard desktop or mobile browsers', () => {
    expect(
      isEmbeddedWebView(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
      )
    ).toBe(false)
    expect(
      isEmbeddedWebView(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
      )
    ).toBe(false)
  })
})
