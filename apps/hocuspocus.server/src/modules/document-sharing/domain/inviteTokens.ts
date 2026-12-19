import { createHmac, timingSafeEqual } from 'node:crypto'

import type { VerifiedInviteToken } from '../types'

export const INVITE_TOKEN_SECRET_MIN_LEN = 32

const HMAC_BYTE_LENGTH = 32
const LINK_PREFIX = 'dpi_'
const EMAIL_PREFIX = 'dpe_'
const TRANSFER_PREFIX = 'dpt_'

type TokenDomain = 'dpi' | 'dpe' | 'dpt'

/** Empty or short secrets fail closed so weak keys cannot mint or verify invites. */
export function isUsableInviteSecret(secret: string | undefined | null): secret is string {
  return typeof secret === 'string' && secret.length >= INVITE_TOKEN_SECRET_MIN_LEN
}

const computeDigest = (domain: TokenDomain, id: string, secret: string): Buffer =>
  createHmac('sha256', Buffer.from(secret, 'utf8')).update(`${domain}:${id}`, 'utf8').digest()

const signDomainToken = (domain: TokenDomain, id: string, secret: string): string => {
  if (!isUsableInviteSecret(secret)) {
    throw new Error('INVITE_LINK_SECRET is not set or too short')
  }
  if (!id || id.includes('.')) {
    throw new Error('Invite id must be non-empty and dot-free')
  }
  const sig = computeDigest(domain, id, secret).toString('base64url')
  return `${domain}_${id}.${sig}`
}

const verifyDomainToken = (domain: TokenDomain, token: string, secret: string): string | null => {
  if (!isUsableInviteSecret(secret) || typeof token !== 'string') return null
  const prefix = `${domain}_`
  if (!token.startsWith(prefix)) return null

  const body = token.slice(prefix.length)
  const dot = body.indexOf('.')
  if (dot <= 0 || dot !== body.lastIndexOf('.')) return null

  const id = body.slice(0, dot)
  const providedSig = body.slice(dot + 1)
  if (!providedSig) return null

  const providedBuf = Buffer.from(providedSig, 'base64url')
  // Reject non-canonical base64url strings and mismatched digest lengths before compare.
  if (
    providedBuf.length !== HMAC_BYTE_LENGTH ||
    providedBuf.toString('base64url') !== providedSig
  ) {
    return null
  }

  const expectedBuf = computeDigest(domain, id, secret)
  if (expectedBuf.length !== providedBuf.length) return null
  return timingSafeEqual(expectedBuf, providedBuf) ? id : null
}

/** Signs a role-scoped bearer invite link id with `dpi:` domain separation. */
export function signInviteLinkToken(id: string, secret: string): string {
  return signDomainToken('dpi', id, secret)
}

/** Signs a direct email invite id with `dpe:` domain separation. */
export function signEmailInviteToken(id: string, secret: string): string {
  return signDomainToken('dpe', id, secret)
}

/** Signs an ownership transfer id with `dpt:` domain separation. */
export function signOwnershipTransferToken(id: string, secret: string): string {
  return signDomainToken('dpt', id, secret)
}

/** Verifies a `dpi_` invite link token in constant time; strictly rejects other domains. */
export function verifyInviteLinkToken(token: string, secret: string): string | null {
  return verifyDomainToken('dpi', token, secret)
}

/** Verifies a `dpe_` email invite token in constant time; strictly rejects other domains. */
export function verifyEmailInviteToken(token: string, secret: string): string | null {
  return verifyDomainToken('dpe', token, secret)
}

/** Verifies a `dpt_` ownership transfer token in constant time; strictly rejects other domains. */
export function verifyOwnershipTransferToken(token: string, secret: string): string | null {
  return verifyDomainToken('dpt', token, secret)
}

/** Verifies a `dpi_`, `dpe_`, or `dpt_` token under its own HMAC domain. */
export function verifyInviteToken(token: string, secret: string): VerifiedInviteToken | null {
  if (typeof token !== 'string') return null
  if (token.startsWith(LINK_PREFIX)) {
    const id = verifyInviteLinkToken(token, secret)
    return id ? { kind: 'link', id } : null
  }
  if (token.startsWith(EMAIL_PREFIX)) {
    const id = verifyEmailInviteToken(token, secret)
    return id ? { kind: 'email', id } : null
  }
  if (token.startsWith(TRANSFER_PREFIX)) {
    const id = verifyOwnershipTransferToken(token, secret)
    return id ? { kind: 'transfer', id } : null
  }
  return null
}

/** Builds `/invite#<token>` so secret tokens stay in URL fragments, never query strings. */
export function buildInviteUrl(appUrl: string, token: string): string {
  const base = appUrl.replace(/\/+$/, '')
  return `${base}/invite#${token}`
}
