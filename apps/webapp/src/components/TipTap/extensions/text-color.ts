import { createSemanticMarkdownHooks } from '@docs.plus/doc-diff/inlineMarkdownTags'
import {
  hexToSemanticTextColor,
  isSemanticDocColor,
  type SemanticDocColor
} from '@docs.plus/doc-diff/semanticColors'
import { Mark, mergeAttributes } from '@tiptap/core'

export interface TextColorOptions {
  HTMLAttributes: Record<string, unknown>
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    textColor: {
      setTextColor: (color: SemanticDocColor) => ReturnType
      unsetTextColor: () => ReturnType
    }
  }
}

function parseSemanticTextColor(element: HTMLElement): SemanticDocColor | null {
  const attr = element.getAttribute('data-text-color')?.trim()
  if (isSemanticDocColor(attr)) return attr
  const inlineColor = element.style.color
  if (inlineColor) return hexToSemanticTextColor(inlineColor)
  return null
}

/**
 * Semantic inline text color mark stored under TipTap's standard `textStyle` mark name
 * (`{ type: 'textStyle', attrs: { color: '<hue>' } }`). Renders `<span data-text-color="<hue>">`
 * with zero inline `style` so theme tokens (`--prose-fg-<hue>`) adapt across all 7 themes + print,
 * and shares its priority + Markdown hooks with server `markdownExport.ts` via `createSemanticMarkdownHooks`.
 */
export const TextColor = Mark.create<TextColorOptions>({
  name: 'textStyle',

  addOptions() {
    return {
      HTMLAttributes: {}
    }
  },

  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (element: HTMLElement) => parseSemanticTextColor(element),
        // Stored marks and raw Yjs updates skip parseHTML, so render checks too.
        renderHTML: (attributes: { color?: string | null }) =>
          isSemanticDocColor(attributes.color) ? { 'data-text-color': attributes.color } : {}
      }
    }
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-text-color]',
        getAttrs: (element) =>
          element instanceof HTMLElement && parseSemanticTextColor(element) !== null ? {} : false
      },
      {
        tag: 'span[style]',
        getAttrs: (element) =>
          element instanceof HTMLElement && parseSemanticTextColor(element) !== null ? {} : false
      }
    ]
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(this.options.HTMLAttributes, HTMLAttributes), 0]
  },

  ...createSemanticMarkdownHooks('textStyle'),

  addCommands() {
    return {
      setTextColor:
        (color: SemanticDocColor) =>
        ({ commands }) => {
          if (!isSemanticDocColor(color)) return false
          return commands.setMark(this.name, { color })
        },
      unsetTextColor:
        () =>
        ({ commands }) =>
          commands.unsetMark(this.name)
    }
  }
})
