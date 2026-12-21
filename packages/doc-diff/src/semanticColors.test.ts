import { describe, expect, test } from 'bun:test'

import {
  hexToSemanticHighlight,
  hexToSemanticTextColor,
  isSemanticDocColor,
  SEMANTIC_DOC_COLORS,
  SEMANTIC_HIGHLIGHT_HEX,
  SEMANTIC_TEXT_COLOR_HEX
} from './semanticColors'

describe('semanticColors', () => {
  test('validates all 8 semantic hues and rejects unsafe or unknown values', () => {
    expect(SEMANTIC_DOC_COLORS).toEqual([
      'gray',
      'red',
      'orange',
      'yellow',
      'green',
      'blue',
      'purple',
      'pink'
    ])

    for (const hue of SEMANTIC_DOC_COLORS) {
      expect(isSemanticDocColor(hue)).toBe(true)
    }

    const rejected: unknown[] = [
      null,
      undefined,
      '',
      'RED',
      ' red ',
      '#bd2327',
      'cyan',
      'red; position: fixed',
      'url(javascript:alert(1))',
      'expression(alert(1))',
      123,
      {},
      []
    ]
    for (const value of rejected) {
      expect(isSemanticDocColor(value)).toBe(false)
    }
  })

  test('round-trips every semantic text color and highlight hex case-insensitively and via rgb()', () => {
    for (const hue of SEMANTIC_DOC_COLORS) {
      const textHex = SEMANTIC_TEXT_COLOR_HEX[hue]
      expect(hexToSemanticTextColor(textHex)).toBe(hue)
      expect(hexToSemanticTextColor(`  ${textHex.toUpperCase()}  `)).toBe(hue)

      const highlightHex = SEMANTIC_HIGHLIGHT_HEX[hue]
      expect(hexToSemanticHighlight(highlightHex)).toBe(hue)
      expect(hexToSemanticHighlight(`  ${highlightHex.toUpperCase()}  `)).toBe(hue)
    }

    // Browser/DOM computed style normalization (rgb() -> hex)
    expect(hexToSemanticTextColor('rgb(189, 35, 39)')).toBe('red')
    expect(hexToSemanticTextColor('RGB(20, 92, 194)')).toBe('blue')
    expect(hexToSemanticHighlight('rgb(254, 240, 138)')).toBe('yellow')
    expect(hexToSemanticHighlight('rgb(219, 234, 254)')).toBe('blue')
  })

  test('does not cross-match text color hexes with highlight hexes and rejects malformed inputs', () => {
    for (const hue of SEMANTIC_DOC_COLORS) {
      expect(hexToSemanticHighlight(SEMANTIC_TEXT_COLOR_HEX[hue])).toBeNull()
      expect(hexToSemanticTextColor(SEMANTIC_HIGHLIGHT_HEX[hue])).toBeNull()
    }

    const invalid = [
      '',
      'red',
      '#000000',
      '#fff',
      '#bd2327; color: red',
      'rgb(999, 0, 0)',
      'rgba(189, 35, 39, 0.5)',
      'url(https://evil.example/x.png)'
    ]
    for (const value of invalid) {
      expect(hexToSemanticTextColor(value)).toBeNull()
      expect(hexToSemanticHighlight(value)).toBeNull()
    }
  })
})
