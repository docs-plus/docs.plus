import { sanitizePlainText } from '../../../lib/sanitizePlainText'

const WHITESPACE_RUN = /\s+/g

// JS `\s` covers U+00A0. The zero-width space, non-joiner and joiner, the word
// joiner, the bidi marks (LRM, RLM, ALM) and the emoji variation selector draw
// nothing alone. An edit made only of them is not a change. An alternation,
// because ESLint rejects a class that holds U+200D or U+FE0F.
const INVISIBLE = /\s|\u200b|\u200c|\u200d|\u2060|\u200e|\u200f|\u061c|\ufe0f/gu

/**
 * The plain-text MIME part of an email has no escaping to offer, and a public
 * document takes anonymous writes. A newline here forges a whole entry.
 */
export const sanitizeText = (value: string, maxChars: number): string =>
  sanitizePlainText(value, maxChars)

export const countWords = (value: string): number =>
  value.split(WHITESPACE_RUN).filter((word) => word.length > 0).length

export const hasVisibleText = (text: string): boolean => text.replace(INVISIBLE, '').length > 0
