import { applySafeMarked } from '@docs.plus/doc-diff/inlineMarkdownTags'
import { Marked, type marked } from 'marked'

/**
 * Builds a per-editor `Marked` instance (#781) with raw block/inline HTML tokens
 * suppressed via `applySafeMarked` (`blockHtmlMode: 'suppress-all'`) so browser
 * `@tiptap/markdown` never falls back to `DOMParser` -> `parseHTML()`.
 * Only allowlisted custom inline tokenizers (`TextColor`, `Highlight`, `Superscript`,
 * `Subscript`) produce marks, matching server Bun Markdown import parity while keeping
 * unclosed tag floods linear and preserving `<https://...>` autolinks.
 *
 * `@tiptap/markdown` types its `marked` option as the callable module export (`typeof marked`),
 * though `MarkdownManager` uses only methods a `Marked` instance provides; confine that cast once here.
 */
export function createSafeMarked(): typeof marked {
  return applySafeMarked(new Marked(), {
    blockHtmlMode: 'suppress-all'
  }) as unknown as typeof marked
}
