import { describe, expect, test } from 'bun:test'

import {
  AI_APP_PROVENANCE_LABELS,
  appLabelFromRedirectUris,
  appLabelFromTrust,
  appTrust,
  clientTrust,
  displayClientName,
  groupApps,
  isAiAppProvenanceLabel,
  originOf,
  parseRedirectOrigin,
  parseSafeRedirectUrl,
  resolveAutoRedirect,
  resolveConsentTrust
} from '../index'

const CLAUDE = 'https://claude.ai/api/mcp/auth_callback'
const CLAUDE_COM = 'https://claude.com/api/mcp/auth_callback'
const CHATGPT = 'https://chatgpt.com/connector/oauth/abc-123'
const CURSOR = 'https://www.cursor.com/agents/mcp/oauth/callback'
const LOCAL = 'http://localhost:6274/oauth/callback'
const EVIL = 'https://evil.com/callback'

describe('displayClientName', () => {
  test('strips control and bidi override characters and trims whitespace', () => {
    expect(displayClientName('  \u202EClaude\u202C\n\t  ')).toBe('Claude')
    expect(displayClientName('   \u200E\u200F  ')).toBe('Unnamed app')
  })

  test('truncates long names at 80 characters with an ellipsis', () => {
    const longName = 'a'.repeat(85)
    expect(displayClientName(longName)).toBe(`${'a'.repeat(80)}…`)
  })
})

describe('appTrust & clientTrust', () => {
  test('matches exact Claude, ChatGPT, and Cursor callbacks and rejects lookalikes', () => {
    expect(appTrust(CLAUDE)).toEqual({
      kind: 'known',
      app: 'claude',
      name: 'Claude',
      host: 'claude.ai'
    })
    expect(appTrust(CLAUDE_COM)).toEqual({
      kind: 'known',
      app: 'claude',
      name: 'Claude',
      host: 'claude.com'
    })
    expect(appTrust(CHATGPT)).toEqual({
      kind: 'known',
      app: 'chatgpt',
      name: 'ChatGPT',
      host: 'chatgpt.com'
    })
    expect(appTrust(CURSOR)).toEqual({
      kind: 'known',
      app: 'cursor',
      name: 'Cursor',
      host: 'www.cursor.com'
    })

    expect(appTrust('http://claude.ai/api/mcp/auth_callback').kind).toBe('unknown')
    expect(appTrust('https://claude.ai.evil.com/api/mcp/auth_callback').kind).toBe('unknown')
    expect(appTrust('https://chatgpt.com/connector/oauth/a/b').kind).toBe('unknown')
    expect(appTrust('https://cursor.com/agents/mcp/oauth/callback').kind).toBe('unknown')
  })

  test('marks http loopback callbacks as local and downgrades multi-URI clients to weakest trust', () => {
    expect(appTrust(LOCAL)).toEqual({ kind: 'local', origin: 'http://localhost:6274' })
    expect(clientTrust([CLAUDE, CLAUDE_COM])).toEqual({
      kind: 'known',
      app: 'claude',
      name: 'Claude',
      host: 'claude.ai'
    })
    expect(clientTrust([CURSOR, LOCAL])).toEqual({ kind: 'local', origin: 'http://localhost:6274' })
    expect(clientTrust([CLAUDE, EVIL])).toEqual({ kind: 'unknown', origin: 'https://evil.com' })
    expect(clientTrust([CLAUDE, CHATGPT])).toEqual({ kind: 'unknown', origin: 'https://claude.ai' })
    expect(clientTrust([])).toEqual({ kind: 'unknown', origin: '' })
  })
})

describe('provenance brand classification (#899)', () => {
  test('aligns stored provenance labels to Claude, ChatGPT, and AI only', () => {
    expect(AI_APP_PROVENANCE_LABELS).toEqual(['Claude', 'ChatGPT', 'AI'])
    expect(appLabelFromRedirectUris([CLAUDE])).toBe('Claude')
    expect(appLabelFromRedirectUris([CLAUDE, CLAUDE_COM])).toBe('Claude')
    expect(appLabelFromRedirectUris([CHATGPT])).toBe('ChatGPT')
    // Cursor DCR clients also register loopback URIs and map to AI even on exact callback.
    expect(appLabelFromRedirectUris([CURSOR])).toBe('AI')
    expect(appLabelFromRedirectUris([CURSOR, LOCAL])).toBe('AI')
    expect(appLabelFromRedirectUris([LOCAL])).toBe('AI')
    expect(appLabelFromRedirectUris([EVIL])).toBe('AI')
    expect(appLabelFromRedirectUris([CLAUDE, CHATGPT])).toBe('AI')
    expect(appLabelFromRedirectUris([])).toBe('AI')
    expect(
      appLabelFromTrust({ kind: 'known', app: 'cursor', name: 'Cursor', host: 'www.cursor.com' })
    ).toBe('AI')
  })

  test('validates stored provenance labels strictly', () => {
    expect(isAiAppProvenanceLabel('Claude')).toBe(true)
    expect(isAiAppProvenanceLabel('ChatGPT')).toBe(true)
    expect(isAiAppProvenanceLabel('AI')).toBe(true)
    expect(isAiAppProvenanceLabel('Cursor')).toBe(false)
    expect(isAiAppProvenanceLabel('')).toBe(false)
    expect(isAiAppProvenanceLabel(null)).toBe(false)
  })
})

describe('redirect, consent, origin, and grouping helpers', () => {
  test('blocks script schemes and resolves auto-redirect and consent trust', () => {
    expect(parseSafeRedirectUrl('javascript:alert(1)')).toBeNull()
    expect(parseSafeRedirectUrl('java\tscript:alert(1)')).toBeNull()
    expect(resolveAutoRedirect('javascript:alert(1)')).toEqual({ kind: 'invalid' })
    expect(resolveAutoRedirect(`${CLAUDE}?code=1`)).toEqual({
      kind: 'redirect',
      url: `${CLAUDE}?code=1`
    })
    expect(resolveAutoRedirect(`${EVIL}?code=2`)).toEqual({
      kind: 'confirm',
      url: `${EVIL}?code=2`,
      origin: 'https://evil.com'
    })
    expect(resolveConsentTrust(CLAUDE, [CLAUDE, CHATGPT])).toEqual({
      trust: { kind: 'unknown', origin: 'https://claude.ai' },
      activeOrigin: 'https://claude.ai',
      extraOrigins: ['https://chatgpt.com']
    })
    expect(originOf('cursor://anysphere.cursor-retrieval/oauth/callback')).toBe(
      'cursor://anysphere.cursor-retrieval'
    )
  })

  test('parses valid http(s) and custom-scheme redirect origins and drops blank or invalid URIs', () => {
    expect(parseRedirectOrigin(` ${CLAUDE} `)).toBe('https://claude.ai')
    expect(parseRedirectOrigin(LOCAL)).toBe('http://localhost:6274')
    expect(parseRedirectOrigin('cursor://anysphere.cursor-mcp/oauth/callback')).toBe(
      'cursor://anysphere.cursor-mcp'
    )
    expect(parseRedirectOrigin('')).toBeNull()
    expect(parseRedirectOrigin('   ')).toBeNull()
    expect(parseRedirectOrigin('not-a-valid-url')).toBeNull()
  })

  test('separates spoofed names from verified known apps in groupApps', () => {
    const grouped = groupApps({
      grants: [
        { client: { id: 'c1', name: 'Claude' }, granted_at: '2026-09-01T00:00:00Z' },
        { client: { id: 'evil', name: 'Claude' }, granted_at: '2026-09-02T00:00:00Z' }
      ],
      redirects: { c1: [CLAUDE], evil: [EVIL] }
    })
    expect(grouped.map((g) => ({ key: g.key, clientIds: g.clientIds }))).toEqual([
      { key: 'unknown:Claude', clientIds: ['evil'] },
      { key: 'known:Claude', clientIds: ['c1'] }
    ])
  })
})
