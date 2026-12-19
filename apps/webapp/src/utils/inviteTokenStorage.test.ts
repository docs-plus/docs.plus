import {
  clearStashedInviteToken,
  extractInviteTokenFromHash,
  hasInviteFragmentPrefix,
  INVITE_TOKEN_STORAGE_KEY,
  INVITE_TOKEN_TTL_MS,
  isValidInviteToken,
  mirrorInviteTokenForEmailSignIn,
  readStashedInviteToken,
  stashInviteToken
} from './inviteTokenStorage'

const VALID_LINK_TOKEN = 'dpi_550e8400-e29b-41d4-a716-446655440000.sig_ABC-123'
const VALID_EMAIL_TOKEN = 'dpe_550e8400-e29b-41d4-a716-446655440001.sig_XYZ-789'
const VALID_TRANSFER_TOKEN = 'dpt_550e8400-e29b-41d4-a716-446655440002.sig_OWN-456'

describe('inviteTokenStorage', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
    window.localStorage.clear()
  })

  it('validates dpi_, dpe_, and dpt_ tokens and rejects malformed values', () => {
    expect(isValidInviteToken(VALID_LINK_TOKEN)).toBe(true)
    expect(isValidInviteToken(VALID_EMAIL_TOKEN)).toBe(true)
    expect(isValidInviteToken(VALID_TRANSFER_TOKEN)).toBe(true)
    expect(extractInviteTokenFromHash(`#${VALID_LINK_TOKEN}`)).toBe(VALID_LINK_TOKEN)
    expect(extractInviteTokenFromHash(`#${VALID_TRANSFER_TOKEN}`)).toBe(VALID_TRANSFER_TOKEN)

    expect(isValidInviteToken('')).toBe(false)
    expect(isValidInviteToken('dpi_missing_signature')).toBe(false)
    expect(isValidInviteToken('dpi_a.b.c')).toBe(false)
    expect(isValidInviteToken('dpx_unknown.sig')).toBe(false)
    expect(isValidInviteToken('token_hash=abc&type=email')).toBe(false)
    expect(isValidInviteToken('dpi_bad spaces.sig')).toBe(false)
    expect(extractInviteTokenFromHash('#token_hash=abc')).toBeNull()
    expect(hasInviteFragmentPrefix('#dpt_transfer.sig')).toBe(true)
    expect(hasInviteFragmentPrefix('#token_hash=abc')).toBe(false)
  })

  it('stashes and recovers dpt_ ownership transfer tokens across sign-in redirects', () => {
    const now = 1_700_000_000_000
    expect(stashInviteToken(VALID_TRANSFER_TOKEN, now)).toBe(true)
    expect(readStashedInviteToken(now + 1000)).toBe(VALID_TRANSFER_TOKEN)
    expect(mirrorInviteTokenForEmailSignIn(VALID_TRANSFER_TOKEN, now + 2000)).toBe(true)
    window.sessionStorage.clear()
    expect(readStashedInviteToken(now + 3000)).toBe(VALID_TRANSFER_TOKEN)
    expect(window.localStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).toBeNull()
  })

  it('stashes in sessionStorage only without writing to localStorage', () => {
    const now = 1_700_000_000_000
    expect(stashInviteToken(VALID_LINK_TOKEN, now)).toBe(true)

    expect(window.sessionStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).not.toBeNull()
    expect(window.localStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).toBeNull()
    expect(readStashedInviteToken(now + 1000)).toBe(VALID_LINK_TOKEN)
  })

  it('rejects malformed tokens without touching storage', () => {
    expect(stashInviteToken('not-a-valid-token')).toBe(false)
    expect(mirrorInviteTokenForEmailSignIn('dpi_no_dot')).toBe(false)
    expect(window.sessionStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).toBeNull()
    expect(window.localStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).toBeNull()
  })

  it('supports cross-tab email sign-in fallback via localStorage and deletes localStorage immediately on pickup', () => {
    const now = 1_700_000_000_000
    expect(stashInviteToken(VALID_EMAIL_TOKEN, now)).toBe(true)
    expect(mirrorInviteTokenForEmailSignIn(VALID_EMAIL_TOKEN, now + 5_000)).toBe(true)

    expect(window.localStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).not.toBeNull()

    // Simulate opening the magic link in a fresh browser tab where sessionStorage is empty.
    window.sessionStorage.clear()

    expect(readStashedInviteToken(now + 60_000)).toBe(VALID_EMAIL_TOKEN)
    expect(window.localStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).toBeNull()
    expect(window.sessionStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).not.toBeNull()
  })

  it('enforces the 30-minute TTL and deletes expired tokens from both stores', () => {
    const now = 1_700_000_000_000
    stashInviteToken(VALID_LINK_TOKEN, now)
    mirrorInviteTokenForEmailSignIn(VALID_LINK_TOKEN, now)

    expect(readStashedInviteToken(now + INVITE_TOKEN_TTL_MS - 1)).toBe(VALID_LINK_TOKEN)
    expect(readStashedInviteToken(now + INVITE_TOKEN_TTL_MS)).toBeNull()
    expect(window.sessionStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).toBeNull()
    expect(window.localStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).toBeNull()
  })

  it('clears both sessionStorage and localStorage on explicit clear', () => {
    const now = 1_700_000_000_000
    mirrorInviteTokenForEmailSignIn(VALID_LINK_TOKEN, now)
    clearStashedInviteToken()
    expect(window.sessionStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).toBeNull()
    expect(window.localStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).toBeNull()
  })
})
