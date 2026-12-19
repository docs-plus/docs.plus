import { describe, expect, it } from 'bun:test'
import { type beforeSyncPayload, Hocuspocus } from '@hocuspocus/server'
import * as Y from 'yjs'

import { startBunHocuspocusServer } from '../../lib/bunHocuspocusServer'
import { wsSyncBudgetExceededTotal } from '../../lib/metrics/ws'
import {
  chargeSyncWindow,
  createSyncBytesExtension,
  endSyncWindow,
  SYNC_BUDGET_CLOSE_CODE,
  SYNC_BUDGET_CLOSE_REASON,
  type SyncWindow
} from '../syncBytes.extension'

type Ctx = { syncWindow?: SyncWindow }
const T0 = 1_000_000_000
const REPO_ROOT = new URL('../../../../../', import.meta.url).pathname

const { HocuspocusProvider } = (await import(
  Bun.resolveSync('@hocuspocus/provider', `${REPO_ROOT}apps/webapp`)
)) as { HocuspocusProvider: new (config: Record<string, unknown>) => any }

const exceededCount = async (): Promise<number> =>
  (await wsSyncBudgetExceededTotal.get()).values[0]?.value ?? 0

const makeBeforeSyncPayload = (opts: {
  type: number
  bytes: number
  context: Record<string, unknown>
  closeSpy: Array<{ code?: number; reason?: string }>
}): beforeSyncPayload =>
  ({
    type: opts.type,
    payload: new Uint8Array(opts.bytes),
    context: opts.context,
    documentName: 'doc-budget-test',
    clientsCount: 1,
    document: {} as beforeSyncPayload['document'],
    connection: {
      socketId: 'sock-1',
      webSocket: {
        readyState: WebSocket.OPEN,
        send: () => {},
        close: (code?: number, reason?: string) => {
          opts.closeSpy.push({ code, reason })
        }
      }
    } as unknown as beforeSyncPayload['connection']
  }) as beforeSyncPayload

describe('chargeSyncWindow', () => {
  it('keeps one rolling sum across a minute boundary that a fixed window would split', () => {
    const ctx: Ctx = {}
    chargeSyncWindow(ctx, T0, 1) // the minute opens
    chargeSyncWindow(ctx, T0 + 50_000, 400)
    // 70 s: the minute closes, and its peak is 401.
    expect(chargeSyncWindow(ctx, T0 + 70_000, 500)).toBe(401)
    // 400 (at 50 s) and 500 (at 70 s) are 20 s apart, so the rolling sum holds both.
    expect(ctx.syncWindow?.peak).toBe(900)
  })

  it('drops bytes older than 60 s from the rolling sum', () => {
    const ctx: Ctx = {}
    chargeSyncWindow(ctx, T0, 300)
    chargeSyncWindow(ctx, T0 + 30_000, 100)
    // 61 s: the 300 at 0 s has left the window; this message closes the first minute.
    expect(chargeSyncWindow(ctx, T0 + 61_000, 5)).toBe(400)
    expect(ctx.syncWindow?.peak).toBe(105)
  })

  it('reuses a bucket slot one minute later without keeping its old bytes', () => {
    const ctx: Ctx = {}
    chargeSyncWindow(ctx, T0, 1000)
    chargeSyncWindow(ctx, T0 + 60_000, 7) // same slot, next minute
    chargeSyncWindow(ctx, T0 + 60_500, 3)
    expect(ctx.syncWindow?.peak).toBe(10)
  })
})

describe('endSyncWindow', () => {
  it('returns the open peak once, so a second onDisconnect records nothing', () => {
    const ctx: Ctx = {}
    chargeSyncWindow(ctx, T0, 42)
    expect(endSyncWindow(ctx)).toBe(42)
    expect(endSyncWindow(ctx)).toBeNull()
  })
})

describe('createSyncBytesExtension (#836)', () => {
  it('measures only and never closes when budget is 0', async () => {
    let now = T0
    const ext = createSyncBytesExtension(
      () => 0,
      () => now
    )
    const context: Record<string, unknown> = {}
    const closes: Array<{ code?: number; reason?: string }> = []
    const before = await exceededCount()

    await ext.beforeSync!(
      makeBeforeSyncPayload({ type: 2, bytes: 10_000, context, closeSpy: closes })
    )
    await ext.beforeSync!(
      makeBeforeSyncPayload({ type: 2, bytes: 10_000, context, closeSpy: closes })
    )
    now += 1000
    await ext.beforeSync!(
      makeBeforeSyncPayload({ type: 2, bytes: 10_000, context, closeSpy: closes })
    )

    expect(closes).toEqual([])
    expect(await exceededCount()).toBe(before)
  })

  it('exempts the first SyncStep2 and first Update, then enforces rolling budget on subsequent frames', async () => {
    let now = T0
    const ext = createSyncBytesExtension(
      () => 1_000,
      () => now
    )
    const context: Record<string, unknown> = {}
    const closes: Array<{ code?: number; reason?: string }> = []
    const before = await exceededCount()

    // First SyncStep2 (type 1) and first Update (type 2) over budget are exempt and uncharged.
    await ext.beforeSync!(
      makeBeforeSyncPayload({ type: 1, bytes: 5_000, context, closeSpy: closes })
    )
    await ext.beforeSync!(
      makeBeforeSyncPayload({ type: 2, bytes: 5_000, context, closeSpy: closes })
    )

    // Next two updates sum to exactly the 1,000 B budget: allowed.
    await ext.beforeSync!(makeBeforeSyncPayload({ type: 2, bytes: 600, context, closeSpy: closes }))
    now += 10_000
    await ext.beforeSync!(makeBeforeSyncPayload({ type: 2, bytes: 400, context, closeSpy: closes }))
    expect(closes).toEqual([])

    // One more byte inside the 60 s window crosses 1,000 B: closes socket 1008 and throws.
    now += 10_000
    let caught: unknown
    try {
      await ext.beforeSync!(makeBeforeSyncPayload({ type: 2, bytes: 1, context, closeSpy: closes }))
    } catch (err) {
      caught = err
    }

    expect(caught).toEqual({ code: SYNC_BUDGET_CLOSE_CODE, reason: SYNC_BUDGET_CLOSE_REASON })
    expect(closes).toEqual([{ code: SYNC_BUDGET_CLOSE_CODE, reason: SYNC_BUDGET_CLOSE_REASON }])
    expect(await exceededCount()).toBe(before + 1)
  })

  it('drops aged bytes past 60 s so steady traffic under budget never trips', async () => {
    let now = T0
    const ext = createSyncBytesExtension(
      () => 1_000,
      () => now
    )
    const context: Record<string, unknown> = {}
    const closes: Array<{ code?: number; reason?: string }> = []

    await ext.beforeSync!(
      makeBeforeSyncPayload({ type: 2, bytes: 1_000, context, closeSpy: closes })
    )
    await ext.beforeSync!(makeBeforeSyncPayload({ type: 2, bytes: 900, context, closeSpy: closes }))
    now += 61_000
    await ext.beforeSync!(makeBeforeSyncPayload({ type: 2, bytes: 900, context, closeSpy: closes }))

    expect(closes).toEqual([])
  })

  it('closes an over-budget live Hocuspocus client with RFC 6455 1008 without applying the frame', async () => {
    const budgetBytes = 400
    const hocuspocus = new Hocuspocus({
      quiet: true,
      extensions: [createSyncBytesExtension(() => budgetBytes)]
    })
    const wsServer = startBunHocuspocusServer({
      hocuspocus,
      port: 0,
      maxPayloadLength: 1024 * 1024
    })

    const offenderDoc = new Y.Doc()
    const observerDoc = new Y.Doc()
    let offenderProvider: any
    let observerProvider: any

    try {
      const before = await exceededCount()
      const closed: { code: number | null; reason: string } = { code: null, reason: '' }

      class TrackingSocket extends WebSocket {
        constructor(url: string) {
          super(url)
          this.addEventListener('close', (event) => {
            if (closed.code === null) {
              closed.code = event.code
              closed.reason = event.reason
            }
          })
        }
      }

      observerProvider = new HocuspocusProvider({
        url: `ws://127.0.0.1:${wsServer.port}`,
        name: 'budget-live-room',
        document: observerDoc,
        WebSocketPolyfill: WebSocket
      })
      offenderProvider = new HocuspocusProvider({
        url: `ws://127.0.0.1:${wsServer.port}`,
        name: 'budget-live-room',
        document: offenderDoc,
        WebSocketPolyfill: TrackingSocket,
        // Disable auto-reconnect so we inspect the exact 1008 close cleanly.
        connect: true
      })

      await Promise.all([
        new Promise((resolve) => observerProvider.on('synced', resolve)),
        new Promise((resolve) => offenderProvider.on('synced', resolve))
      ])

      // First Update on the connection is exempt even though it exceeds 400 B.
      const firstText = `FIRST:${'a'.repeat(600)}`
      offenderDoc.getText('content').insert(0, firstText)
      const firstDeadline = Date.now() + 3_000
      while (
        observerDoc.getText('content').toString() !== firstText &&
        Date.now() < firstDeadline
      ) {
        await Bun.sleep(25)
      }
      expect(observerDoc.getText('content').toString()).toBe(firstText)

      // Second Update exceeds the 400 B budget: must close with 1008 and never land on Y.Doc.
      const blockedText = `BLOCKED:${'b'.repeat(800)}`
      offenderDoc.getText('content').insert(firstText.length, blockedText)

      const closeDeadline = Date.now() + 3_000
      while (closed.code === null && Date.now() < closeDeadline) {
        await Bun.sleep(25)
      }

      expect(closed.code).toBe(SYNC_BUDGET_CLOSE_CODE)
      expect(closed.reason).toBe(SYNC_BUDGET_CLOSE_REASON)
      expect(await exceededCount()).toBe(before + 1)

      // Give any stray broadcast time to settle: blocked update must not exist on server or peer.
      await Bun.sleep(150)
      const serverDoc = hocuspocus.documents.get('budget-live-room')
      expect(serverDoc?.getText('content').toString()).toBe(firstText)
      expect(observerDoc.getText('content').toString()).toBe(firstText)
    } finally {
      offenderProvider?.destroy()
      observerProvider?.destroy()
      wsServer.stopAccepting()
      await hocuspocus.destroy()
      await wsServer.closeAll()
    }
  }, 15_000)
})
