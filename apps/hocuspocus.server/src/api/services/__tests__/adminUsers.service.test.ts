import { describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'

import * as supabaseLib from '../../../lib/supabase'
import type { AppSupabaseClient } from '../../../lib/supabase'
import * as adminController from '../../controllers/admin.controller'
import { createAdminRouter } from '../../routers/admin.router'
import { getUserConnectedApps } from '../adminUsers.service'

const makeRpcSupabase = (
  impl: (fn: string) => Promise<{ data: unknown; error: { message: string } | null }>
): AppSupabaseClient =>
  ({
    rpc: (fn: string) => impl(fn)
  }) as unknown as AppSupabaseClient

describe('getUserConnectedApps', () => {
  test('returns available: false when OAuth tables are absent (RPC returns null)', async () => {
    const supabase = makeRpcSupabase(async (fn) => {
      expect(fn).toBe('admin_get_user_connected_apps')
      return { data: null, error: null }
    })

    expect(await getUserConnectedApps(supabase)).toEqual({
      available: false,
      users: {}
    })
  })

  test('normalizes names, sorts and deduplicates origins, preserves custom schemes, and separates distinct-origin spoofed names', async () => {
    const longName = 'A'.repeat(90)
    const supabase = makeRpcSupabase(async () => ({
      data: {
        'user-1': [
          {
            name: ' \u202EClaude\u0007 ',
            redirectUris:
              'https://claude.com/api/mcp/auth_callback, https://claude.ai/api/mcp/auth_callback, https://claude.ai/other, not-a-url, '
          },
          // Duplicate grant with same cleaned name and same origin set -> collapsed
          {
            name: 'Claude',
            redirectUris: 'https://claude.ai/cb,https://claude.com/cb'
          },
          // Borrowed name with a different origin -> kept as its own badge
          {
            name: 'Claude',
            redirectUris: 'https://evil.test/cb'
          },
          // Custom-scheme origin + nameless fallback
          {
            name: null,
            redirectUris: 'cursor://anysphere.cursor-mcp/oauth/callback'
          },
          // Control-only name falls back to Unnamed app (same origins collapsed if identical)
          {
            name: '\u200E\t ',
            redirectUris: ''
          },
          // Long name truncated at 80 chars with ellipsis
          {
            name: longName,
            redirectUris: 'https://example.org/cb'
          }
        ],
        __proto__: [{ name: 'Pollute', redirectUris: 'https://bad.test/cb' }]
      },
      error: null
    }))

    const result = await getUserConnectedApps(supabase)
    expect(result).toEqual({
      available: true,
      users: {
        'user-1': [
          { name: 'Claude', origins: ['https://claude.ai', 'https://claude.com'] },
          { name: 'Claude', origins: ['https://evil.test'] },
          { name: 'Unnamed app', origins: ['cursor://anysphere.cursor-mcp'] },
          { name: 'Unnamed app', origins: [] },
          { name: `${'A'.repeat(80)}…`, origins: ['https://example.org'] }
        ]
      }
    })
  })

  test('throws on RPC error or malformed non-object/non-array payloads', async () => {
    await expect(
      getUserConnectedApps(
        makeRpcSupabase(async () => ({ data: null, error: { message: 'boom' } }))
      )
    ).rejects.toThrow('boom')

    await expect(
      getUserConnectedApps(makeRpcSupabase(async () => ({ data: ['not-a-map'], error: null })))
    ).rejects.toThrow('Unexpected connected apps response shape')

    await expect(
      getUserConnectedApps(
        makeRpcSupabase(async () => ({ data: { 'user-1': 'not-an-array' }, error: null }))
      )
    ).rejects.toThrow('Unexpected connected apps response shape')

    await expect(
      getUserConnectedApps(
        makeRpcSupabase(async () => ({ data: { 'user-1': [null] }, error: null }))
      )
    ).rejects.toThrow('Unexpected connected apps grant shape')
  })
})

describe('GET /api/admin/users/connected-apps router & controller', () => {
  const buildApp = () => {
    const app = new Hono()
    app.route(
      '/api/admin',
      createAdminRouter({
        authMiddleware: async (_c, next) => next(),
        resendConfirmationLimiter: async (_c, next) => next(),
        controller: adminController
      })
    )
    return app
  }

  test('answers 200 house envelope for available and unavailable states without being shadowed by /users/:id', async () => {
    const spy = spyOn(supabaseLib, 'getServiceRoleClient').mockReturnValue(
      makeRpcSupabase(async () => ({
        data: {
          'user-1': [{ name: 'Claude', redirectUris: 'https://claude.ai/api/mcp/auth_callback' }]
        },
        error: null
      }))
    )

    try {
      const app = buildApp()
      const okRes = await app.request('/api/admin/users/connected-apps')
      expect(okRes.status).toBe(200)
      expect(await okRes.json()).toEqual({
        success: true,
        data: {
          available: true,
          users: {
            'user-1': [{ name: 'Claude', origins: ['https://claude.ai'] }]
          }
        }
      })

      spy.mockReturnValue(makeRpcSupabase(async () => ({ data: null, error: null })))
      const unavailableRes = await app.request('/api/admin/users/connected-apps')
      expect(unavailableRes.status).toBe(200)
      expect(await unavailableRes.json()).toEqual({
        success: true,
        data: { available: false, users: {} }
      })
    } finally {
      spy.mockRestore()
    }
  })

  test('answers 500 CONNECTED_APPS_FAILED when Supabase is unconfigured or RPC errors', async () => {
    const spy = spyOn(supabaseLib, 'getServiceRoleClient').mockReturnValue(null)
    try {
      const app = buildApp()
      const missingRes = await app.request('/api/admin/users/connected-apps')
      expect(missingRes.status).toBe(500)
      expect(await missingRes.json()).toEqual({
        success: false,
        error: {
          code: 'CONNECTED_APPS_FAILED',
          message: 'Failed to read connected apps'
        }
      })

      spy.mockReturnValue(
        makeRpcSupabase(async () => ({
          data: null,
          error: { message: 'permission denied for function admin_get_user_connected_apps' }
        }))
      )
      const errRes = await app.request('/api/admin/users/connected-apps')
      expect(errRes.status).toBe(500)
      expect(await errRes.json()).toEqual({
        success: false,
        error: {
          code: 'CONNECTED_APPS_FAILED',
          message: 'Failed to read connected apps'
        }
      })
    } finally {
      spy.mockRestore()
    }
  })
})
