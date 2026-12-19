import { isReservedSlug } from '@docs.plus/pad-url'
import slugify from 'slugify'

export const MIN_SLUG_LENGTH = 3
export const MAX_SLUG_LENGTH = 60
export const CUSTOM_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const SLUG_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz'
const RANDOM_SLUG_LENGTH = 11
// 252 is 36 x 7. A byte at or above it would favour the start of the alphabet.
const UNBIASED_BYTE_LIMIT = 252

export type LinkNameDraftValidation =
  | { status: 'empty'; message: 'Type a name for the link.' }
  | { status: 'too-short'; message: 'Use at least 3 characters.' }
  | { status: 'trailing-dash'; message: 'A link name cannot end with a dash.' }
  | { status: 'same'; message: 'This is the current name.' }
  | { status: 'checkable' }

/**
 * Normalizes live Link name input: lowercase, spaces/underscores to dashes, collapses
 * repeated dashes, strips leading dashes, and keeps a single trailing dash while typing.
 */
export function normalizeLinkNameInput(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+/, '')
    .slice(0, MAX_SLUG_LENGTH)
}

/** Validates a normalized Link name draft locally before querying server availability. */
export function validateLinkNameDraft(value: string, currentSlug: string): LinkNameDraftValidation {
  if (!value) return { status: 'empty', message: 'Type a name for the link.' }
  if (value.length < MIN_SLUG_LENGTH) {
    return { status: 'too-short', message: 'Use at least 3 characters.' }
  }
  if (value.endsWith('-') || !CUSTOM_SLUG_RE.test(value)) {
    return { status: 'trailing-dash', message: 'A link name cannot end with a dash.' }
  }
  if (value === currentSlug) {
    return { status: 'same', message: 'This is the current name.' }
  }
  return { status: 'checkable' }
}

/** Suggests a taken link name with `-2` added while staying inside `MAX_SLUG_LENGTH`. */
export function suggestAlternativeLinkName(value: string): string {
  const base = value.replace(/-+$/, '')
  const trimmed = base.slice(0, MAX_SLUG_LENGTH - 2).replace(/-+$/, '')
  return `${trimmed}-2`
}

/** The first signed-in edit owns a new document, so its slug must not be guessable. */
export function randomDocumentSlug(): string {
  let slug = ''
  while (slug.length < RANDOM_SLUG_LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
      if (byte < UNBIASED_BYTE_LIMIT && slug.length < RANDOM_SLUG_LENGTH) {
        slug += SLUG_ALPHABET[byte % SLUG_ALPHABET.length]
      }
    }
  }
  return slug
}

export function sanitizeDocumentSlug(input?: string): string {
  const trimmed = input?.trim()
  if (!trimmed) {
    return randomDocumentSlug()
  }

  let sanitized = slugify(trimmed, { lower: true, strict: true })

  if (sanitized.length < MIN_SLUG_LENGTH) {
    sanitized = sanitized.padEnd(MIN_SLUG_LENGTH, 'x')
  } else if (sanitized.length > MAX_SLUG_LENGTH) {
    sanitized = sanitized.substring(0, MAX_SLUG_LENGTH)
  }

  if (isReservedSlug(sanitized)) {
    return randomDocumentSlug()
  }

  return sanitized
}
