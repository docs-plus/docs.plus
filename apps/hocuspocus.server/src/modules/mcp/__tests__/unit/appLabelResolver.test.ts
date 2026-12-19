import { describe, expect, test } from 'bun:test'

import { createAppLabelResolver } from '../../infra/appLabelResolver'
import type { ClientRedirectsLookupResult } from '../../infra/grantRedirects'

describe('createAppLabelResolver', () => {
  test('classifies verified Claude and ChatGPT redirect URIs and downgrades loopback, mixed, unknown, and blank clients to AI', async () => {
    const redirectsByClient: Record<string, string[]> = {
      'claude-1': [
        'https://claude.ai/api/mcp/auth_callback',
        'https://claude.com/api/mcp/auth_callback'
      ],
      'chatgpt-1': ['https://chatgpt.com/connector/oauth/abc-123'],
      'cursor-1': [
        'https://www.cursor.com/agents/mcp/oauth/callback',
        'http://localhost:8787/callback'
      ],
      'mixed-1': ['https://claude.ai/api/mcp/auth_callback', 'https://evil.test/callback'],
      'unknown-1': ['https://thirdparty.example/callback'],
      'empty-1': []
    }
    const calls: string[] = []
    const resolve = createAppLabelResolver({
      lookupRedirects: async (clientId): Promise<ClientRedirectsLookupResult> => {
        calls.push(clientId)
        return { ok: true, redirectUris: redirectsByClient[clientId] ?? [] }
      }
    })

    expect(await resolve('claude-1')).toBe('Claude')
    expect(await resolve('chatgpt-1')).toBe('ChatGPT')
    expect(await resolve('cursor-1')).toBe('AI')
    expect(await resolve('mixed-1')).toBe('AI')
    expect(await resolve('unknown-1')).toBe('AI')
    expect(await resolve('empty-1')).toBe('AI')
    expect(await resolve('   ')).toBe('AI')
    expect(calls).not.toContain('')
    expect(calls).toHaveLength(6)
  })

  test('caches positive entries until TTL expiry and deduplicates concurrent in-flight lookups', async () => {
    let clock = 1_000
    let lookups = 0
    let releaseLookup!: () => void
    let currentRedirects = ['https://claude.ai/api/mcp/auth_callback']

    const resolve = createAppLabelResolver({
      now: () => clock,
      ttlMs: 10_000,
      lookupRedirects: async () => {
        lookups += 1
        if (lookups === 1) {
          await new Promise<void>((r) => {
            releaseLookup = r
          })
        }
        return { ok: true, redirectUris: currentRedirects }
      }
    })

    const p1 = resolve('c-1')
    const p2 = resolve('c-1')
    releaseLookup()
    expect(await Promise.all([p1, p2])).toEqual(['Claude', 'Claude'])
    expect(lookups).toBe(1)

    clock += 9_999
    currentRedirects = ['https://chatgpt.com/connector/oauth/new']
    expect(await resolve('c-1')).toBe('Claude')
    expect(lookups).toBe(1)

    clock += 1
    expect(await resolve('c-1')).toBe('ChatGPT')
    expect(lookups).toBe(2)
  })

  test('degrades lookup failures to AI with short failure TTL so transient outages recover quickly', async () => {
    let clock = 1_000
    let attempt = 0
    const resolve = createAppLabelResolver({
      now: () => clock,
      ttlMs: 300_000,
      failureTtlMs: 5_000,
      lookupRedirects: async () => {
        attempt += 1
        if (attempt === 1) return { ok: false }
        if (attempt === 2) throw new Error('network error')
        return { ok: true, redirectUris: ['https://claude.ai/api/mcp/auth_callback'] }
      }
    })

    expect(await resolve('c-flaky')).toBe('AI')
    expect(attempt).toBe(1)

    clock += 4_000
    expect(await resolve('c-flaky')).toBe('AI')
    expect(attempt).toBe(1)

    clock += 2_000
    expect(await resolve('c-flaky')).toBe('AI')
    expect(attempt).toBe(2)

    clock += 6_000
    expect(await resolve('c-flaky')).toBe('Claude')
    expect(attempt).toBe(3)
  })

  test('evicts least-recently-used entries when cache exceeds maxEntries', async () => {
    const calls: string[] = []
    const resolve = createAppLabelResolver({
      maxEntries: 2,
      ttlMs: 60_000,
      lookupRedirects: async (id) => {
        calls.push(id)
        return { ok: true, redirectUris: ['https://claude.ai/api/mcp/auth_callback'] }
      }
    })

    await resolve('c-1')
    await resolve('c-2')
    await resolve('c-1')
    await resolve('c-3')
    await resolve('c-1')
    await resolve('c-2')

    expect(calls).toEqual(['c-1', 'c-2', 'c-3', 'c-2'])
  })
})
