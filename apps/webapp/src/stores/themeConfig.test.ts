import {
  flipThemeFamily,
  PREFERENCE_TO_THEME,
  type ResolvedTheme,
  THEME_LABELS,
  THEME_TO_PREFERENCE
} from './themeConfig'

describe('flipThemeFamily', () => {
  const cases: readonly [ResolvedTheme, ResolvedTheme][] = [
    ['docsplus', 'docsplus-dark'],
    ['docsplus-dark', 'docsplus'],
    ['docsplus-dark-hc', 'docsplus'],
    ['docsplus-graphite', 'docsplus-graphite-dark'],
    ['docsplus-graphite-dark', 'docsplus-graphite'],
    ['docsplus-paper', 'docsplus-paper-dark'],
    ['docsplus-paper-dark', 'docsplus-paper']
  ]

  it('flips light and dark within each theme family and maps dark-hc to docsplus', () => {
    for (const [current, expected] of cases) {
      const next = flipThemeFamily(current)
      expect(next).toBe(expected)
      expect(PREFERENCE_TO_THEME[THEME_TO_PREFERENCE[next]]).toBe(next)
      expect(THEME_LABELS[next].length).toBeGreaterThan(0)
    }
  })
})
