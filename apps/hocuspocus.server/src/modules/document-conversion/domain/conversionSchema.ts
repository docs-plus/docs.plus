import {
  hexToSemanticHighlight,
  hexToSemanticTextColor,
  isSemanticDocColor,
  SEMANTIC_HIGHLIGHT_HEX,
  SEMANTIC_TEXT_COLOR_HEX,
  type SemanticDocColor
} from '@docs.plus/doc-diff/semanticColors'
import { Hyperlink } from '@docs.plus/extension-hyperlink'
import { type Extensions, getSchema, Mark, mergeAttributes } from '@tiptap/core'
import type { Schema } from '@tiptap/pm/model'

import { migrationExtensions } from '../../../lib/migration-extensions'

type StyleReadableElement = {
  getAttribute?: (name: string) => string | null
  style?: { color?: string; backgroundColor?: string }
}

interface ConversionColorMarkConfig {
  name: 'textStyle' | 'highlight'
  tag: 'span' | 'mark'
  dataAttr: 'data-text-color' | 'data-color'
  cssProp: 'color' | 'background-color'
  styleProp: 'color' | 'backgroundColor'
  styleRe: RegExp
  hexMap: Record<SemanticDocColor, string>
  hexToSemantic: (hex: string) => SemanticDocColor | null
  requireColor: boolean
  fallbackHex?: string
}

const STYLE_COLOR_RE = /(?:^|;)\s*color\s*:\s*([^;]+)/i
const STYLE_BG_COLOR_RE = /(?:^|;)\s*background-color\s*:\s*([^;]+)/i

const readInlineStyleValue = (element: StyleReadableElement, pattern: RegExp): string | null => {
  const style = element.getAttribute?.('style')
  if (!style) return null
  const match = pattern.exec(style)
  return match?.[1]?.trim() ?? null
}

const createConversionColorMark = (config: ConversionColorMarkConfig) => {
  const parseColor = (element: StyleReadableElement): SemanticDocColor | null => {
    const dataColor = element.getAttribute?.(config.dataAttr)?.trim()
    if (isSemanticDocColor(dataColor)) return dataColor
    if (dataColor) {
      const fromDataHex = config.hexToSemantic(dataColor)
      if (fromDataHex) return fromDataHex
    }
    const styleValue =
      readInlineStyleValue(element, config.styleRe) ?? element.style?.[config.styleProp] ?? ''
    return styleValue ? config.hexToSemantic(styleValue) : null
  }

  return Mark.create({
    name: config.name,
    addAttributes() {
      return {
        color: {
          default: null,
          // Resolved once in `parseHTML().getAttrs` so untrusted `color="..."` HTML attrs never leak.
          parseHTML: () => null,
          renderHTML: (attributes) => {
            if (isSemanticDocColor(attributes.color)) {
              return {
                [config.dataAttr]: attributes.color,
                style: `${config.cssProp}: ${config.hexMap[attributes.color]}`
              }
            }
            return config.fallbackHex ? { style: `${config.cssProp}: ${config.fallbackHex}` } : {}
          }
        }
      }
    },
    parseHTML() {
      return [
        {
          tag: config.tag,
          getAttrs: (node) => {
            if (typeof node === 'string') return false
            const color = parseColor(node as StyleReadableElement)
            if (config.requireColor && !color) return false
            return { color }
          }
        }
      ]
    },
    renderHTML({ HTMLAttributes }) {
      return [config.tag, mergeAttributes(HTMLAttributes), 0]
    }
  })
}

const ConversionTextStyle = createConversionColorMark({
  name: 'textStyle',
  tag: 'span',
  dataAttr: 'data-text-color',
  cssProp: 'color',
  styleProp: 'color',
  styleRe: STYLE_COLOR_RE,
  hexMap: SEMANTIC_TEXT_COLOR_HEX,
  hexToSemantic: hexToSemanticTextColor,
  requireColor: true
})

// Emits resolved light-paper hex WITHOUT `color: inherit`, because `@turbodocx/html-to-docx`
// maps `color: inherit` to `#000000` and clobbers nested `textStyle` colors. Uncolored (`null`)
// and legacy/non-semantic colors fall back to the default yellow tint so highlights show in Word.
const ConversionHighlight = createConversionColorMark({
  name: 'highlight',
  tag: 'mark',
  dataAttr: 'data-color',
  cssProp: 'background-color',
  styleProp: 'backgroundColor',
  styleRe: STYLE_BG_COLOR_RE,
  hexMap: SEMANTIC_HIGHLIGHT_HEX,
  hexToSemantic: hexToSemanticHighlight,
  requireColor: false,
  fallbackHex: SEMANTIC_HIGHLIGHT_HEX.yellow
})

// The migration set declares `hyperlink`, `textStyle`, and `highlight` as
// attribute-only stubs with no `toDOM`, so DOMSerializer silently drops them.
// Conversion is the only path that serializes, so it swaps in the real
// extensions instead of editing the shared storage set.
const STUB_MARKS = new Set(['hyperlink', 'textStyle', 'highlight'])

// Order matters: `DOMSerializer` nests earlier marks outside later ones, and
// `@turbodocx/html-to-docx` propagates outer `<span>` text color into inner
// `<mark>` shading, whereas `<mark>` outside `<span>` drops `<w:shd>`.
const renderExtensions: Extensions = [
  ...migrationExtensions.filter((extension) => !STUB_MARKS.has(extension.name)),
  Hyperlink,
  ConversionTextStyle,
  ConversionHighlight
]

// StarterKit's `link` and Hyperlink both claim `a[href]`, and neither declares a
// priority. StarterKit therefore wins, and imported links land on a mark the
// editor cannot edit. Storage keeps `link` — stored documents still contain it.
const parseExtensions: Extensions = renderExtensions.map((extension) =>
  extension.name === 'starterKit' ? extension.configure({ link: false }) : extension
)

// Built lazily: the module must have no top-level side effects. Nodes are bound
// to the schema that made them. These two schemas and `encodeContent`'s validation
// schema only ever hand each other JSON, never a live `PMNode`.
let renderSchema: Schema | null = null
let parseSchema: Schema | null = null

export const getRenderSchema = (): Schema => (renderSchema ??= getSchema(renderExtensions))

export const getParseSchema = (): Schema => (parseSchema ??= getSchema(parseExtensions))
