export { countCodePoints, sanitizePlainText, sliceCodePoints } from '@docs.plus/doc-diff'

const WHITESPACE_RUN = /\s+/g

// Zero-width space, non-joiner and joiner, word joiner, bidi marks (LRM, RLM, ALM),
// and emoji variation selector draw nothing alone. An alternation, because ESLint
// rejects a character class that holds U+200D or U+FE0F.
const INVISIBLE_MARKS = /(?:\u200b|\u200c|\u200d|\u2060|\u200e|\u200f|\u061c|\ufe0f)/g

export const stripInvisibleMarks = (text: string): string => text.replace(INVISIBLE_MARKS, '')

/** Strips invisible marks and collapses whitespace so visual comparisons never misfire. */
export const normalizeVisibleText = (text: string): string =>
  stripInvisibleMarks(text).replace(WHITESPACE_RUN, ' ').trim()

export const countWords = (value: string): number =>
  value.split(WHITESPACE_RUN).filter((word) => word.length > 0).length

export const hasVisibleText = (text: string): boolean => normalizeVisibleText(text).length > 0
