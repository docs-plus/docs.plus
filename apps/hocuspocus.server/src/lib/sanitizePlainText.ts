const WHITESPACE_RUN = /\s+/g

// Order matters. Whitespace collapses first so a newline becomes a word break,
// then C0/C1 and Bidi override/isolate controls go. Reversed, `a\nb` would strip to `ab`.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g

const clean = (value: string): string =>
  value.replace(WHITESPACE_RUN, ' ').replace(CONTROL_CHARS, '').trim()

/** Truncates by Unicode code points so surrogate pairs (emoji, astral CJK) are never split. */
const sliceCodePoints = (value: string, maxCodePoints: number): { text: string; count: number } => {
  if (maxCodePoints <= 0) return { text: '', count: 0 }
  let count = 0
  let i = 0
  while (i < value.length && count < maxCodePoints) {
    const code = value.charCodeAt(i)
    const isHighSurrogate = code >= 0xd800 && code <= 0xdbff
    const nextIsLow =
      isHighSurrogate &&
      i + 1 < value.length &&
      value.charCodeAt(i + 1) >= 0xdc00 &&
      value.charCodeAt(i + 1) <= 0xdfff
    i += nextIsLow ? 2 : 1
    count++
  }
  return { text: value.slice(0, i), count }
}

/**
 * A caller may pass a whole pasted page, so the head goes first. The cleaned head is a prefix
 * of the cleaned whole, so when it already reaches `maxChars` code points the result is identical.
 */
export const sanitizePlainText = (value: string, maxChars: number): string => {
  if (maxChars <= 0) return ''
  const headLength = maxChars * 4 + 256
  if (value.length > headLength) {
    const head = sliceCodePoints(clean(value.slice(0, headLength)), maxChars)
    if (head.count >= maxChars) return head.text
  }
  return sliceCodePoints(clean(value), maxChars).text
}
