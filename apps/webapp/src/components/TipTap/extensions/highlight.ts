import { createSemanticMarkdownHooks } from '@docs.plus/doc-diff/inlineMarkdownTags'
import { hexToSemanticHighlight, isSemanticDocColor } from '@docs.plus/doc-diff/semanticColors'
import { Highlight as BaseHighlight } from '@tiptap/extension-highlight'

// Hex or a numeric rgb()/rgba(), as `style.backgroundColor` serializes it.
// Kept for backwards compatibility with legacy stored hex/rgb values; semantic keys
// render via `[data-color="<hue>"]` with zero inline `style`.
const SAFE_COLOR = /^(#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|rgba?\([\d\s.,]+\))$/i

const parseHighlightColor = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if (isSemanticDocColor(trimmed)) return trimmed
  const semantic = hexToSemanticHighlight(trimmed)
  if (semantic) return semantic
  return SAFE_COLOR.test(trimmed) ? trimmed : null
}

/**
 * Semantic keys render with no inline `style`, so theme tokens recolor them in each theme and print.
 * Unknown legacy values fail closed to a bare `<mark>`, and to `==text==` in Markdown.
 */
export const Highlight = BaseHighlight.extend({
  // The server stores `color`. Upstream adds it only with multicolor on.
  addAttributes() {
    return {
      ...this.parent?.(),
      color: {
        default: null,
        parseHTML: (element: HTMLElement) =>
          parseHighlightColor(element.getAttribute('data-color')) ??
          parseHighlightColor(element.style.backgroundColor),
        // Stored marks and raw Yjs updates skip parseHTML, so render checks too.
        renderHTML: (attributes: { color?: string | null }) =>
          isSemanticDocColor(attributes.color) ? { 'data-color': attributes.color } : {}
      }
    }
  },

  ...createSemanticMarkdownHooks('highlight')
})
