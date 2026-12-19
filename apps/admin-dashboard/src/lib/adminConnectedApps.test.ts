import { describe, expect, it } from 'bun:test'

import {
  connectedAppKey,
  formatConnectedAppOrigins,
  resolveUserConnectedApps,
  USER_CONNECTED_APPS_QUERY_KEY
} from './adminConnectedApps'

describe('resolveUserConnectedApps', () => {
  it('uses the admin users query prefix so page Refresh auto-invalidates it', () => {
    expect(USER_CONNECTED_APPS_QUERY_KEY).toEqual(['admin', 'users', 'connected-apps'])
  })

  it('returns loading while pending with no earlier data', () => {
    expect(
      resolveUserConnectedApps({ data: undefined, isPending: true, isError: false }, 'user-1')
    ).toEqual({ kind: 'loading' })
  })

  it('returns error only when isError is true and no earlier data exists', () => {
    expect(
      resolveUserConnectedApps({ data: undefined, isPending: false, isError: true }, 'user-1')
    ).toEqual({ kind: 'error' })
  })

  it('preserves earlier data instead of showing error when a background refetch fails', () => {
    const apps = [{ name: 'Claude', origins: ['https://claude.ai', 'https://claude.com'] }]
    expect(
      resolveUserConnectedApps(
        {
          data: { available: true, users: { 'user-1': apps } },
          isPending: false,
          isError: true
        },
        'user-1'
      )
    ).toEqual({ kind: 'apps', apps })
  })

  it('returns unavailable when the backend reports available: false', () => {
    expect(
      resolveUserConnectedApps(
        { data: { available: false, users: {} }, isPending: false, isError: false },
        'user-1'
      )
    ).toEqual({ kind: 'unavailable' })
  })

  it('returns none when user has no grants, an empty list, a missing id, or a prototype key', () => {
    const data = { available: true, users: { 'user-empty': [] } }
    expect(resolveUserConnectedApps({ data, isPending: false, isError: false }, 'user-1')).toEqual({
      kind: 'none'
    })
    expect(
      resolveUserConnectedApps({ data, isPending: false, isError: false }, 'user-empty')
    ).toEqual({ kind: 'none' })
    expect(resolveUserConnectedApps({ data, isPending: false, isError: false }, null)).toEqual({
      kind: 'none'
    })
    expect(
      resolveUserConnectedApps({ data, isPending: false, isError: false }, 'constructor')
    ).toEqual({ kind: 'none' })
  })

  it('returns all grants including same-name apps with distinct origins', () => {
    const apps = [
      { name: 'Claude', origins: ['https://claude.ai'] },
      { name: 'Claude', origins: ['https://evil.test'] }
    ]
    expect(
      resolveUserConnectedApps(
        { data: { available: true, users: { 'user-1': apps } }, isPending: false, isError: false },
        'user-1'
      )
    ).toEqual({ kind: 'apps', apps })
  })
})

describe('formatConnectedAppOrigins and connectedAppKey', () => {
  it('joins multiple origins with ", " and preserves custom-scheme origins', () => {
    expect(formatConnectedAppOrigins(['https://claude.ai', 'https://claude.com'])).toBe(
      'https://claude.ai, https://claude.com'
    )
    expect(formatConnectedAppOrigins(['cursor://anysphere.cursor-mcp'])).toBe(
      'cursor://anysphere.cursor-mcp'
    )
    expect(formatConnectedAppOrigins([])).toBe('No redirect origin')
  })

  it('produces distinct keys for same-name apps with different origins', () => {
    const leg = connectedAppKey({ name: 'Claude', origins: ['https://claude.ai'] })
    const spoof = connectedAppKey({ name: 'Claude', origins: ['https://evil.test'] })
    expect(leg).not.toBe(spoof)
  })
})
