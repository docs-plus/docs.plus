import { describe, expect, test } from 'bun:test'

import {
  buildInviteUrl,
  INVITE_TOKEN_SECRET_MIN_LEN,
  isUsableInviteSecret,
  signEmailInviteToken,
  signInviteLinkToken,
  verifyEmailInviteToken,
  verifyInviteLinkToken,
  verifyInviteToken
} from '../../domain/inviteTokens'

const SECRET_A = 'unit-test-invite-secret-alpha-32chars'
const SECRET_B = 'unit-test-invite-secret-bravo-32chars'
const SAMPLE_ID = '550e8400-e29b-41d4-a716-446655440000'

describe('inviteTokens constant-time domain-separated HMAC', () => {
  test('signs and verifies dpi_ and dpe_ tokens under their matching domain', () => {
    const linkToken = signInviteLinkToken(SAMPLE_ID, SECRET_A)
    const emailToken = signEmailInviteToken(SAMPLE_ID, SECRET_A)

    expect(linkToken.startsWith(`dpi_${SAMPLE_ID}.`)).toBe(true)
    expect(emailToken.startsWith(`dpe_${SAMPLE_ID}.`)).toBe(true)
    expect(verifyInviteLinkToken(linkToken, SECRET_A)).toBe(SAMPLE_ID)
    expect(verifyEmailInviteToken(emailToken, SECRET_A)).toBe(SAMPLE_ID)
    expect(verifyInviteToken(linkToken, SECRET_A)).toEqual({ kind: 'link', id: SAMPLE_ID })
    expect(verifyInviteToken(emailToken, SECRET_A)).toEqual({ kind: 'email', id: SAMPLE_ID })
  })

  test('strictly rejects cross-domain tokens even if prefixes are swapped', () => {
    const linkToken = signInviteLinkToken(SAMPLE_ID, SECRET_A)
    const emailToken = signEmailInviteToken(SAMPLE_ID, SECRET_A)

    expect(verifyEmailInviteToken(linkToken, SECRET_A)).toBeNull()
    expect(verifyInviteLinkToken(emailToken, SECRET_A)).toBeNull()

    // Swapping the prefix reuses a signature computed over the other HMAC domain.
    const swappedToEmail = `dpe_${linkToken.slice(4)}`
    const swappedToLink = `dpi_${emailToken.slice(4)}`
    expect(verifyEmailInviteToken(swappedToEmail, SECRET_A)).toBeNull()
    expect(verifyInviteLinkToken(swappedToLink, SECRET_A)).toBeNull()
    expect(verifyInviteToken(swappedToEmail, SECRET_A)).toBeNull()
    expect(verifyInviteToken(swappedToLink, SECRET_A)).toBeNull()
  })

  test('rejects tampered ids, tampered signatures, wrong secrets, and non-canonical base64url', () => {
    const token = signInviteLinkToken(SAMPLE_ID, SECRET_A)
    const [prefixAndId, sig] = token.split('.')
    const flippedChar = sig[0] === 'A' ? 'B' : 'A'

    expect(
      verifyInviteLinkToken(`${prefixAndId}.${flippedChar}${sig.slice(1)}`, SECRET_A)
    ).toBeNull()
    expect(verifyInviteLinkToken(`dpi_other-id.${sig}`, SECRET_A)).toBeNull()
    expect(verifyInviteLinkToken(token, SECRET_B)).toBeNull()
    expect(verifyInviteLinkToken(`${token}=`, SECRET_A)).toBeNull()
    expect(verifyInviteLinkToken(`${token}.extra`, SECRET_A)).toBeNull()
    expect(verifyInviteLinkToken('dpi_.onlydot', SECRET_A)).toBeNull()
    expect(verifyInviteToken('unknown_abc.def', SECRET_A)).toBeNull()
  })

  test('fails closed on missing or short secrets', () => {
    const tooShort = 'x'.repeat(INVITE_TOKEN_SECRET_MIN_LEN - 1)
    expect(isUsableInviteSecret('')).toBe(false)
    expect(isUsableInviteSecret(undefined)).toBe(false)
    expect(isUsableInviteSecret(tooShort)).toBe(false)
    expect(isUsableInviteSecret(SECRET_A)).toBe(true)

    expect(() => signInviteLinkToken(SAMPLE_ID, tooShort)).toThrow()
    expect(() => signEmailInviteToken(SAMPLE_ID, '')).toThrow()

    const validToken = signInviteLinkToken(SAMPLE_ID, SECRET_A)
    expect(verifyInviteLinkToken(validToken, tooShort)).toBeNull()
    expect(verifyInviteToken(validToken, '')).toBeNull()
  })

  test('places invite tokens in URL fragments so servers and referrers never log them', () => {
    const token = signInviteLinkToken(SAMPLE_ID, SECRET_A)
    expect(buildInviteUrl('https://docs.plus/', token)).toBe(`https://docs.plus/invite#${token}`)
  })
})
