import { afterAll, beforeAll, describe, expect, test, mock } from 'bun:test'

import * as realUtils from '../../src/api/utils/supabase'
import * as realSupabase from '../../src/lib/supabase'
import { createMockPrisma, stubGetUser, TestServer } from '../helpers/test-server'

const ADMIN_ID = '00000000-0000-4000-8000-000000000001'
const NON_ADMIN_ID = '00000000-0000-4000-8000-000000000002'
const FUTURE_EXP = Math.floor(Date.now() / 1000) + 3600

// Unsigned: the stubbed getUser stands in for Supabase's signature check.
const makeUnsignedJwt = (payload: Record<string, unknown>) =>
  `e30.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`

const ADMIN_TOKEN = makeUnsignedJwt({ sub: ADMIN_ID, exp: FUTURE_EXP })
const NON_ADMIN_TOKEN = makeUnsignedJwt({ sub: NON_ADMIN_ID, exp: FUTURE_EXP })
const CONNECTED_APP_TOKEN = makeUnsignedJwt({ sub: ADMIN_ID, exp: FUTURE_EXP, client_id: 'app' })

const ADMIN_TOKENS: Record<string, string> = {
  [ADMIN_TOKEN]: ADMIN_ID,
  [NON_ADMIN_TOKEN]: NON_ADMIN_ID,
  // An admin, so only the client_id check can refuse it.
  [CONNECTED_APP_TOKEN]: ADMIN_ID
}

// Null outside this file, so the mock left behind matches documents.test.ts.
let serviceRoleClient: unknown = null

const adminUsersStub = {
  from: (table: string) => {
    let userId: unknown
    const query = {
      select: () => query,
      eq: (_column: string, value: unknown) => {
        userId = value
        return query
      },
      maybeSingle: async () => ({
        data: table === 'admin_users' && userId === ADMIN_ID ? { user_id: ADMIN_ID } : null,
        error: null
      })
    }
    return query
  },
  rpc: async () => ({ data: null, error: null }),
  auth: {
    admin: {
      oauth: {
        listClients: async () => ({ data: { clients: [] }, error: null })
      }
    }
  }
}

const mockedSupabase = () => ({
  ...realSupabase,
  getAnonClient: () => ({
    auth: { getUser: (token: string) => stubGetUser(token, ADMIN_TOKENS) }
  }),
  getServiceRoleClient: () => serviceRoleClient
})

// Do NOT mock `lib/auth`: the real guard must verify the token.
mock.module('../../src/lib/supabase', mockedSupabase)
// `getSupabaseClient` is a copy of `getServiceRoleClient` taken at first import,
// so an earlier suite can pin it. Point it back at this file's stub.
const realGetSupabaseClient = realUtils.getSupabaseClient
mock.module('../../src/api/utils/supabase', () => ({
  ...realUtils,
  getSupabaseClient: () => serviceRoleClient ?? realGetSupabaseClient()
}))

import { Hono } from 'hono'

import adminRouter from '../../src/api/routers/admin.router'

// A dropped `admin.use('*', adminAuthMiddleware)` lets anyone delete users.
describe('admin guard', () => {
  let server: TestServer

  beforeAll(() => {
    serviceRoleClient = adminUsersStub
    const app = new Hono()
    app.use('*', async (c, next) => {
      c.set('prisma', createMockPrisma() as never)
      await next()
    })
    app.route('/api/admin', adminRouter)
    server = new TestServer(app)
  })

  afterAll(() => {
    serviceRoleClient = null
  })

  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` })

  test('no Authorization header gets 401', async () => {
    const response = await server.get('/api/admin/overview')
    expect(response.status).toBe(401)
    expect((await response.json()).error).toBe('Authorization header required')
  })

  test('a signed-in non-admin gets 403', async () => {
    const response = await server.get('/api/admin/overview', bearer(NON_ADMIN_TOKEN))
    expect(response.status).toBe(403)
    expect((await response.json()).error).toBe('Admin access required')
  })

  test("an admin's connected-app token gets 403", async () => {
    const response = await server.get('/api/admin/overview', bearer(CONNECTED_APP_TOKEN))
    expect(response.status).toBe(403)
    expect((await response.json()).error).toBe('Connected apps cannot use admin routes')
  })

  test('an admin gets 200', async () => {
    const response = await server.get('/api/admin/overview', bearer(ADMIN_TOKEN))
    expect(response.status).toBe(200)
    expect((await response.json()).documents).toHaveProperty('total', 0)
  })
})
