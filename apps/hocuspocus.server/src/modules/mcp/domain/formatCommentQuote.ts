import { sanitizePlainText } from '../../../lib/sanitizePlainText'
import { type ChatCommentQuote, MAX_COMMENT_QUOTE_CHARS } from '../types'

/**
 * Validates and sanitizes raw `metadata->comment->>kind` and `->>content` fields.
 * Strips control chars and line breaks, caps text at 200 code points, and never
 * passes through `src`, `html`, `caption`, or `preview`.
 */
export const parseCommentQuote = (kind: unknown, content: unknown): ChatCommentQuote | null => {
  if (kind === 'media') return { kind: 'media' }
  if (kind === 'text' && typeof content === 'string') {
    const clean = sanitizePlainText(content, MAX_COMMENT_QUOTE_CHARS)
    return clean.length > 0 ? { kind: 'text', content: clean } : null
  }
  return null
}

/** Formats a Comment quote tag for `read_chat_thread` (rendered inside `frameChatText`). */
export const formatCommentQuote = (comment: ChatCommentQuote | null | undefined): string | null => {
  if (!comment) return null
  if (comment.kind === 'media') return 'comment on media'
  const clean = sanitizePlainText(comment.content, MAX_COMMENT_QUOTE_CHARS)
  return clean.length > 0 ? `comment on: "${clean}"` : null
}
