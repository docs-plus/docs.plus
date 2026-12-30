import { applySafeMarked } from '@docs.plus/doc-diff/inlineMarkdownTags'
import { Marked, type marked } from 'marked'

/**
 * Suppresses raw HTML tokens, so `@tiptap/markdown` never falls back to `DOMParser` -> `parseHTML()`.
 * It types `marked` as the callable module export but uses only `Marked` methods, hence the cast.
 */
export function createSafeMarked(): typeof marked {
  return applySafeMarked(new Marked(), {
    blockHtmlMode: 'suppress-all'
  }) as unknown as typeof marked
}
