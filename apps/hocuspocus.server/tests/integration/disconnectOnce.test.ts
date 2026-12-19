/**
 * Pins #601 / #702: Hocuspocus 4.11.0 fixes ueberdosis/hocuspocus#1199 so one
 * client close fires `onDisconnect` once. A real bare Hocuspocus + Bun.serve
 * instance and a real provider close once, and each disconnect RPC counts once.
 */
import { afterAll, beforeAll, describe, expect, mock, setSystemTime, test } from 'bun:test'
import { type Extension, Hocuspocus } from '@hocuspocus/server'
import * as Y from 'yjs'

import { startBunHocuspocusServer } from '../../src/lib/bunHocuspocusServer'
import { MAX_WS_MESSAGE_BYTES } from '../../src/modules/document-content/types'

const USER = '83bac16e-8ba7-4c1c-88c0-6e0a024b52c7'
const DOC = 'disconnect-once'
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15'
const REPO_ROOT = new URL('../../../../', import.meta.url).pathname

const rpcCalls: string[] = []
const disconnectServiceRoleStub = {
  rpc: async (name: string) => {
    rpcCalls.push(name)
    return { data: name === 'enqueue_document_view' ? { view_id: 'view-1' } : true, error: null }
  }
}
let serviceRoleClient: typeof disconnectServiceRoleStub | null = null

// Sticky across files in one `bun test` run, so keep every export other suites read
// and scope the stub to this suite's lifecycle so later files do not hit an rpc-only client.
mock.module('../../src/lib/supabase', () => ({
  SUPABASE_FETCH_TIMEOUT_MS: 10_000,
  getAnonClient: () => null,
  getServiceRoleClient: () => serviceRoleClient
}))

const { DocumentViewsExtension } = await import('../../src/extensions/document-views.extension')
const { DocumentOccupancyExtension, READ_DWELL_MS } =
  await import('../../src/extensions/document-occupancy.extension')
const { documentLastLeftStampsTotal } = await import('../../src/lib/metrics/ws')

// The provider is a webapp dependency, so it is resolved there, as the e2e scripts do.
const { HocuspocusProvider } = (await import(
  Bun.resolveSync('@hocuspocus/provider', `${REPO_ROOT}apps/webapp`)
)) as { HocuspocusProvider: new (config: Record<string, unknown>) => any }

// Bun's WebSocket takes headers; the views hook skips a socket with no browser agent.
class BrowserSocket extends WebSocket {
  constructor(url: string) {
    super(url, { headers: { 'user-agent': BROWSER_UA } } as unknown as string[])
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const count = (name: string) => rpcCalls.filter((call) => call === name).length
const stamped = async () =>
  (await documentLastLeftStampsTotal.get()).values.find((v) => v.labels.outcome === 'stamped')
    ?.value ?? 0

let hookRuns = 0
const probe: Extension = {
  async onDisconnect() {
    hookRuns += 1
  }
}

const hocuspocus = new Hocuspocus({
  quiet: true,
  async onAuthenticate() {
    return { user: { sub: USER }, deviceType: 'desktop' }
  },
  extensions: [probe, new DocumentViewsExtension(), new DocumentOccupancyExtension()]
})

let wsServer: ReturnType<typeof startBunHocuspocusServer>

describe('one client close', () => {
  let stampedBefore = 0

  beforeAll(async () => {
    serviceRoleClient = disconnectServiceRoleStub
    wsServer = startBunHocuspocusServer({
      hocuspocus,
      port: 0,
      maxPayloadLength: MAX_WS_MESSAGE_BYTES
    })
    stampedBefore = await stamped()

    const provider = new HocuspocusProvider({
      url: `ws://127.0.0.1:${wsServer.port}`,
      name: DOC,
      document: new Y.Doc(),
      token: 'test',
      WebSocketPolyfill: BrowserSocket
    })
    await new Promise((resolve) => provider.on('synced', resolve))
    await sleep(100)

    // Past the dwell, the next client message marks the visit as read, so the close stamps.
    setSystemTime(new Date(Date.now() + READ_DWELL_MS + 1000))
    provider.setAwarenessField('user', { name: 'reader' })
    await sleep(200)

    // Awareness is still set here, which used to trigger the duplicate disconnect hook in 3.4.4.
    provider.disconnect()
    await sleep(500)
    provider.destroy()
    // A real server and provider: the first sync can pass Bun's 5 s hook default on a loaded machine.
  }, 20_000)

  afterAll(async () => {
    serviceRoleClient = null
    setSystemTime()
    wsServer.stopAccepting()
    await hocuspocus.destroy()
    await wsServer.closeAll()
  })

  test('CONTROL Hocuspocus v4 runs onDisconnect once for this close (#1199)', () => {
    expect(hookRuns).toBe(1)
  })

  test('CONTROL the socket opened a view, so the duration write was reachable', () => {
    expect(count('enqueue_document_view')).toBe(1)
  })

  test('the view duration is written once', () => {
    expect(count('update_view_duration')).toBe(1)
  })

  test('Last left is stamped once, and the metric counts once', async () => {
    expect(count('mark_document_connection_closed')).toBe(1)
    expect((await stamped()) - stampedBefore).toBe(1)
  })
})
