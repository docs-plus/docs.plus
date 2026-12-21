/**
 * Shared semantic text-color and highlight palette for editor marks and server
 * document conversion (DOCX, ODT, HTML round-trip, print).
 *
 * Kept strictly zero-dependency so lightweight consumers (e.g. Home `/`) never
 * pull Yjs or ProseMirror through `@docs.plus/doc-diff`.
 */

export const SEMANTIC_DOC_COLORS = [
  'gray',
  'red',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
  'pink'
] as const

export type SemanticDocColor = (typeof SEMANTIC_DOC_COLORS)[number]

const SEMANTIC_DOC_COLOR_SET: ReadonlySet<string> = new Set(SEMANTIC_DOC_COLORS)

export function isSemanticDocColor(value: unknown): value is SemanticDocColor {
  return typeof value === 'string' && SEMANTIC_DOC_COLOR_SET.has(value)
}

/** Light-paper ink hexes for exports (DOCX, ODT, print) and HTML round-trips. */
export const SEMANTIC_TEXT_COLOR_HEX: Record<SemanticDocColor, string> = {
  gray: '#525866',
  red: '#bd2327',
  orange: '#aa4205',
  yellow: '#8a5a00',
  green: '#157347',
  blue: '#145cc2',
  purple: '#6f3bc7',
  pink: '#b5256a'
}

/** Light-paper highlight tint hexes for exports (DOCX, ODT, print) and HTML round-trips. */
export const SEMANTIC_HIGHLIGHT_HEX: Record<SemanticDocColor, string> = {
  gray: '#e8ecf0',
  red: '#fde2e2',
  orange: '#ffedd5',
  yellow: '#fef08a',
  green: '#dcfce7',
  blue: '#dbeafe',
  purple: '#ede9fe',
  pink: '#fce7f3'
}

const HEX_6_RE = /^#([0-9a-f]{6})$/
const RGB_RE = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/

function normalizeColorToHex(value: string): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().toLowerCase()
  if (HEX_6_RE.test(trimmed)) return trimmed

  const rgb = RGB_RE.exec(trimmed)
  if (rgb) {
    const r = Number(rgb[1])
    const g = Number(rgb[2])
    const b = Number(rgb[3])
    if (r <= 255 && g <= 255 && b <= 255) {
      return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`
    }
  }

  return null
}

function invertHexMap(
  map: Record<SemanticDocColor, string>
): ReadonlyMap<string, SemanticDocColor> {
  const inverse = new Map<string, SemanticDocColor>()
  for (const hue of SEMANTIC_DOC_COLORS) {
    inverse.set(map[hue].toLowerCase(), hue)
  }
  return inverse
}

const TEXT_HEX_TO_SEMANTIC = invertHexMap(SEMANTIC_TEXT_COLOR_HEX)
const HIGHLIGHT_HEX_TO_SEMANTIC = invertHexMap(SEMANTIC_HIGHLIGHT_HEX)

export function hexToSemanticTextColor(hex: string): SemanticDocColor | null {
  const normalized = normalizeColorToHex(hex)
  return normalized ? (TEXT_HEX_TO_SEMANTIC.get(normalized) ?? null) : null
}

export function hexToSemanticHighlight(hex: string): SemanticDocColor | null {
  const normalized = normalizeColorToHex(hex)
  return normalized ? (HIGHLIGHT_HEX_TO_SEMANTIC.get(normalized) ?? null) : null
}
