import { escapeHtml } from './escapeHtml'
import { logger } from './logger'

/**
 * The single source of truth for clipboard writes. React components should use
 * the `useCopyToClipboard` hook instead of calling this directly.
 */
export const copyToClipboard = async (text: string): Promise<boolean> => {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch (err) {
      logger.debug('Clipboard API failed', { error: err })
    }
  }

  return copyToClipboardLegacy(text)
}

/** @internal execCommand path for browsers without the Clipboard API. */
const copyToClipboardLegacy = (text: string): boolean => {
  const textArea = document.createElement('textarea')
  textArea.value = text

  // Off-screen rather than hidden: `display: none` would break `select()`.
  textArea.style.position = 'fixed'
  textArea.style.left = '-9999px'
  textArea.style.top = '-9999px'
  textArea.style.opacity = '0'

  document.body.appendChild(textArea)
  textArea.focus()
  textArea.select()

  try {
    const successful = document.execCommand('copy')
    document.body.removeChild(textArea)
    return successful
  } catch (err) {
    logger.debug('Legacy clipboard copy failed', { error: err })
    document.body.removeChild(textArea)
    return false
  }
}

/**
 * The `?h=` trail as people read it. Only `%3E` is decoded: a `%20` or `%26` turned raw
 * would end or split the link in many paste targets. Display text only, never an href.
 */
export const readable = (href: string): string => href.replace(/%3E/gi, '>')

/**
 * Plain text keeps the encoded link, because some linkifiers end a link at a raw `>`.
 * Rich paste targets get a link whose text shows the readable `>` trail.
 */
export const copyLinkToClipboard = (url: string): Promise<boolean> => {
  const label = readable(url)
  if (label === url) return copyToClipboard(url)
  return copyRichContentToClipboard(`<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`, url)
}

/**
 * Writes both HTML and plain text so rich paste targets preserve formatting, falling back
 * to plain text when `ClipboardItem` or `navigator.clipboard.write` is unavailable or denied.
 */
export const copyRichContentWithMode = async (
  html: string,
  plainText: string
): Promise<'rich' | 'plain' | 'failed'> => {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.write === 'function' &&
    typeof ClipboardItem !== 'undefined'
  ) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([plainText], { type: 'text/plain' })
        })
      ])
      return 'rich'
    } catch (err) {
      logger.debug('Rich clipboard copy failed, falling back to plain text', { error: err })
    }
  }

  return (await copyToClipboard(plainText)) ? 'plain' : 'failed'
}

/** Writes both flavours so a paste target can keep the formatting. */
export const copyRichContentToClipboard = async (
  html: string,
  plainText: string
): Promise<boolean> => (await copyRichContentWithMode(html, plainText)) !== 'failed'
