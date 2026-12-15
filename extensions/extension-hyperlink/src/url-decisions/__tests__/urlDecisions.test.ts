import { describe, expect, it } from 'bun:test'

import { composeGate, createURLDecisions, type URLDecisions, type WriteResult } from '../index'

/**
 * Pins the URL Decision Pipeline — the single module every other write
 * and read surface routes through. Tests are organized by method
 * (`forWrite` / `forRead`) and within each by input shape so a regression
 * tells you exactly which boundary drifted.
 *
 * `forWrite` matrix: { text | href | match } × { gate | validate | shouldAutoLink }
 * `forRead`  matrix: { safe | unsafe } × { default-gate | composed-gate } → `navigable`
 */

const ds = (overrides?: Parameters<typeof createURLDecisions>[0]): URLDecisions =>
  createURLDecisions(overrides)

const onlyHrefs = (results: WriteResult[]): string[] => results.map((r) => r.href)

describe('createURLDecisions', () => {
  describe('forWrite — kind: href (explicit user-supplied)', () => {
    it('normalizes a bare domain using defaultProtocol', () => {
      const out = ds().forWrite({ kind: 'href', href: 'google.com' })
      expect(onlyHrefs(out)).toEqual(['https://google.com'])
    })

    it('honors a custom defaultProtocol', () => {
      const out = ds({ defaultProtocol: 'http' }).forWrite({ kind: 'href', href: 'google.com' })
      expect(onlyHrefs(out)).toEqual(['http://google.com'])
    })

    it('passes through an absolute URL unchanged', () => {
      const out = ds().forWrite({ kind: 'href', href: 'https://example.com/path' })
      expect(onlyHrefs(out)).toEqual(['https://example.com/path'])
    })

    it('canonicalizes a bare email to mailto:', () => {
      const out = ds().forWrite({ kind: 'href', href: 'user@example.com' })
      expect(onlyHrefs(out)).toEqual(['mailto:user@example.com'])
    })

    it('canonicalizes an E.164 phone to tel:', () => {
      const out = ds().forWrite({ kind: 'href', href: '+1 555 123 4567' })
      expect(onlyHrefs(out)).toEqual(['tel:+15551234567'])
    })

    it('rejects empty / whitespace input', () => {
      expect(ds().forWrite({ kind: 'href', href: '' })).toEqual([])
      expect(ds().forWrite({ kind: 'href', href: '   ' })).toEqual([])
    })

    it('rejects dangerous schemes regardless of options', () => {
      for (const dangerous of [
        'javascript:alert(1)',
        'data:text/html,foo',
        'vbscript:msgbox',
        'file:///etc/passwd',
        'blob:http://example.com/abc'
      ]) {
        expect(ds().forWrite({ kind: 'href', href: dangerous })).toEqual([])
      }
    })

    it('runs a per-call validate veto', () => {
      const veto = ds().forWrite(
        { kind: 'href', href: 'https://example.com' },
        { validate: () => false }
      )
      expect(veto).toEqual([])

      const accept = ds().forWrite(
        { kind: 'href', href: 'https://example.com' },
        { validate: () => true }
      )
      expect(onlyHrefs(accept)).toEqual(['https://example.com'])
    })

    it('runs the controller-level validate when no per-call override is given', () => {
      const decisions = ds({ validate: (u) => u.includes('example.com') })
      expect(decisions.forWrite({ kind: 'href', href: 'https://other.com' })).toEqual([])
      expect(onlyHrefs(decisions.forWrite({ kind: 'href', href: 'https://example.com' }))).toEqual([
        'https://example.com'
      ])
    })

    it('does NOT apply shouldAutoLink to explicit href writes', () => {
      const veto = createURLDecisions({ shouldAutoLink: () => false })
      const out = veto.forWrite({ kind: 'href', href: 'https://example.com' })
      expect(onlyHrefs(out)).toEqual(['https://example.com'])
    })

    it('runs the composed gate (composeGate + isAllowedUri)', () => {
      const decisions = createURLDecisions({
        gate: composeGate({
          isAllowedUri: (uri) => uri.includes('allowed.com'),
          defaultProtocol: 'https'
        })
      })
      expect(decisions.forWrite({ kind: 'href', href: 'https://blocked.com' })).toEqual([])
      expect(onlyHrefs(decisions.forWrite({ kind: 'href', href: 'https://allowed.com' }))).toEqual([
        'https://allowed.com'
      ])
    })

    it('keeps explicit kind: href writes for bare filenames untouched (#632)', () => {
      expect(onlyHrefs(ds().forWrite({ kind: 'href', href: 'SKILL.md' }))).toEqual([
        'https://SKILL.md'
      ])
      expect(onlyHrefs(ds().forWrite({ kind: 'href', href: 'https://skill.md' }))).toEqual([
        'https://skill.md'
      ])
    })
  })

  describe('forWrite — kind: text (full extraction)', () => {
    it('detects a single URL inside a sentence', () => {
      const out = ds().forWrite({ kind: 'text', text: 'visit https://example.com today' })
      expect(out).toHaveLength(1)
      expect(out[0].href).toBe('https://example.com')
      expect(out[0].start).toBe('visit '.length)
    })

    it('detects multiple links in one input', () => {
      const out = ds().forWrite({
        kind: 'text',
        text: 'see https://a.com and https://b.com'
      })
      expect(onlyHrefs(out).sort()).toEqual(['https://a.com', 'https://b.com'])
    })

    it('detects bare phones in single-token text', () => {
      const out = ds().forWrite({ kind: 'text', text: '+15551234567' })
      expect(out).toHaveLength(1)
      expect(out[0].href).toBe('tel:+15551234567')
    })

    it('returns an empty array when no link is found', () => {
      expect(ds().forWrite({ kind: 'text', text: 'plain prose with no link' })).toEqual([])
    })

    it('applies shouldAutoLink to text input', () => {
      const out = createURLDecisions({
        shouldAutoLink: (uri) => !uri.includes('blocked')
      }).forWrite({ kind: 'text', text: 'https://allowed.com and https://blocked.com' })
      expect(onlyHrefs(out)).toEqual(['https://allowed.com'])
    })

    it('applies the gate to text input', () => {
      const decisions = createURLDecisions({
        gate: composeGate({ isAllowedUri: (u) => !u.includes('blocked.com') })
      })
      const out = decisions.forWrite({
        kind: 'text',
        text: 'https://ok.com https://blocked.com'
      })
      expect(onlyHrefs(out)).toEqual(['https://ok.com'])
    })

    it('skips bare filenames whose extension collides with a TLD (#632)', () => {
      for (const filename of [
        'SKILL.md',
        'SKILL.md:12',
        'README.MD',
        'main.py:88',
        'v1.2.md',
        'archive.zip',
        'my.archive.zip',
        'install.sh',
        'clip.mov',
        'lib.rs',
        'script.pl',
        'notes.ps',
        'libfoo.so',
        'docs/SKILL.md',
        'src/utils/main.py:88'
      ]) {
        expect(ds().forWrite({ kind: 'text', text: filename })).toEqual([])
      }
    })

    it('keeps explicit schemes, www., paths, emails, and .ai/.io domains (#632)', () => {
      const cases: Array<[string, string]> = [
        ['https://skill.md', 'https://skill.md'],
        ['https://skill.md:443', 'https://skill.md:443'],
        ['www.skill.md', 'https://www.skill.md'],
        ['news.md/article', 'https://news.md/article'],
        ['news.md?q=1', 'https://news.md?q=1'],
        ['news.md#top', 'https://news.md#top'],
        ['claude.ai', 'https://claude.ai'],
        ['github.io', 'https://github.io'],
        ['user@example.md', 'mailto:user@example.md'],
        ['mailto:user@example.md', 'mailto:user@example.md']
      ]
      for (const [text, expectedHref] of cases) {
        expect(onlyHrefs(ds().forWrite({ kind: 'text', text }))).toEqual([expectedHref])
      }
    })
  })

  describe('forWrite — kind: match (pre-detected linkify match)', () => {
    it('normalizes the match href and applies the auto-gate stack', () => {
      const out = ds().forWrite({
        kind: 'match',
        match: { type: 'url', value: 'google.com', href: 'http://google.com' }
      })
      expect(onlyHrefs(out)).toEqual(['https://google.com'])
    })

    it('applies shouldAutoLink to match input', () => {
      const out = createURLDecisions({ shouldAutoLink: () => false }).forWrite({
        kind: 'match',
        match: { type: 'url', value: 'example.com', href: 'http://example.com' }
      })
      expect(out).toEqual([])
    })

    it('skips bare filenames on pre-detected linkify matches (#632)', () => {
      for (const value of ['SKILL.md', 'SKILL.md:12', 'main.py:88', 'v1.2.md', 'archive.zip']) {
        expect(
          ds().forWrite({
            kind: 'match',
            match: { type: 'url', value, href: `http://${value}` }
          })
        ).toEqual([])
      }
    })

    it('keeps explicit schemes, www., paths, and .ai/.io on match input (#632)', () => {
      const cases: Array<[string, string]> = [
        ['https://skill.md', 'https://skill.md'],
        ['https://skill.md:443', 'https://skill.md:443'],
        ['www.skill.md', 'https://www.skill.md'],
        ['news.md/article', 'https://news.md/article'],
        ['claude.ai', 'https://claude.ai'],
        ['github.io', 'https://github.io']
      ]
      for (const [value, expectedHref] of cases) {
        expect(
          onlyHrefs(
            ds().forWrite({
              kind: 'match',
              match: { type: 'url', value, href: expectedHref }
            })
          )
        ).toEqual([expectedHref])
      }
    })
  })

  describe('detect (pure shape check)', () => {
    it('returns true for text containing a URL', () => {
      expect(ds().detect('visit https://example.com today')).toBe(true)
    })

    it('returns true for a bare phone token', () => {
      expect(ds().detect('+15551234567')).toBe(true)
    })

    it('returns true for a special-scheme URL', () => {
      expect(ds().detect('whatsapp://send?text=hi')).toBe(true)
    })

    it('returns false for plain prose', () => {
      expect(ds().detect('plain prose with no link')).toBe(false)
    })

    it('rejects bare filenames while keeping explicit-scheme URLs (#632)', () => {
      expect(ds().detect('SKILL.md')).toBe(false)
      expect(ds().detect('https://SKILL.md')).toBe(true)
    })

    it('IGNORES gate / validate / shouldAutoLink — detection only', () => {
      const decisions = createURLDecisions({
        gate: (_href): _href is string => false,
        validate: () => false,
        shouldAutoLink: () => false
      })
      expect(decisions.detect('https://example.com')).toBe(true)
    })
  })

  describe('forRead', () => {
    it('marks navigable for a plain https URL with the default gate', () => {
      expect(ds().forRead('https://example.com')).toEqual({ navigable: true })
    })

    it('marks non-navigable for dangerous schemes', () => {
      for (const dangerous of [
        'javascript:alert(1)',
        'data:text/html,foo',
        'vbscript:msgbox',
        'file:///etc/passwd',
        'blob:http://example.com/abc'
      ]) {
        expect(ds().forRead(dangerous).navigable).toBe(false)
      }
    })

    it('marks non-navigable for nullish inputs', () => {
      for (const empty of [null, undefined, '']) {
        expect(ds().forRead(empty)).toEqual({ navigable: false })
      }
    })

    it('respects the composed gate for navigability', () => {
      const decisions = createURLDecisions({
        gate: composeGate({ isAllowedUri: (u) => u.includes('allowed.com') })
      })
      expect(decisions.forRead('https://blocked.com').navigable).toBe(false)
      expect(decisions.forRead('https://allowed.com').navigable).toBe(true)
    })
  })
})

describe('composeGate', () => {
  it('blocks dangerous schemes regardless of isAllowedUri', () => {
    const gate = composeGate({ isAllowedUri: () => true })
    expect(gate('javascript:alert(1)')).toBe(false)
    expect(gate('data:text/html,foo')).toBe(false)
  })

  it('passes safe schemes when no isAllowedUri is set', () => {
    const gate = composeGate()
    expect(gate('https://example.com')).toBe(true)
  })

  it('threads context to isAllowedUri', () => {
    // Collected in an array, not a `let`: control-flow analysis cannot see a
    // closure assignment and would narrow the variable back to `null`.
    const seen: Array<{ defaultValidate: unknown; protocols: unknown; defaultProtocol: string }> =
      []
    const gate = composeGate({
      isAllowedUri: (uri, ctx) => {
        seen.push(ctx)
        return uri.includes('ok')
      },
      defaultProtocol: 'http',
      protocols: ['custom']
    })
    expect(gate('https://ok.com')).toBe(true)
    expect(gate('https://blocked.com')).toBe(false)
    expect(seen).toHaveLength(2)
    expect(seen[0].defaultProtocol).toBe('http')
    expect(seen[0].protocols).toEqual(['custom'])
    expect(typeof seen[0].defaultValidate).toBe('function')
  })
})
