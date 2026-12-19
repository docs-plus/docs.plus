import { describe, expect, test } from 'bun:test'
import type { Hocuspocus } from '@hocuspocus/server'
import pino from 'pino'
import * as Y from 'yjs'

import type { PrismaClient } from '../../../../generated/prisma/client'
import type { RedisClient } from '../../../../types'
import { createLiveWrite } from '../../infra/liveWrite'

const silentLogger = pino({ level: 'silent' })

const makeDocStub = (documentId: string) => {
  const ydoc = new Y.Doc()
  const documents = new Map<string, Y.Doc>()
  const hocuspocus = {
    documents,
    openDirectConnection: async () => {
      documents.set(documentId, ydoc)
      return {
        document: ydoc,
        transact: async (fn: (doc: Y.Doc) => void) => {
          fn(ydoc)
        },
        disconnect: async () => {}
      }
    }
  } as unknown as Hocuspocus

  const prisma = {
    documentMetadata: {
      findUnique: async () => ({
        documentId,
        slug: 'test-doc',
        ownerId: null,
        email: null,
        deletedAt: null
      })
    },
    documents: {
      findFirst: async () => ({ version: 1 })
    }
  } as unknown as PrismaClient

  return { hocuspocus, prisma }
}

describe('liveWrite Redis cross-replica write lease', () => {
  test('returns busy when another replica holds the lease and releases via Lua token on success', async () => {
    const held = new Map<string, string>()
    const evalCalls: Array<{ key: string; token: string }> = []

    const fakeRedis = {
      status: 'ready',
      set: async (key: string, value: string, _px: string, _ttl: number, _nx: string) => {
        if (held.has(key)) return null
        held.set(key, value)
        return 'OK'
      },
      eval: async (_script: string, _n: number, key: string, token: string) => {
        evalCalls.push({ key, token })
        if (held.get(key) === token) {
          held.delete(key)
          return 1
        }
        return 0
      }
    } as unknown as RedisClient

    const { hocuspocus: hpA, prisma: prismaA } = makeDocStub('doc-381-a')
    const { hocuspocus: hpB, prisma: prismaB } = makeDocStub('doc-381-a')
    const writerA = createLiveWrite({
      hocuspocus: hpA,
      prisma: prismaA,
      logger: silentLogger,
      redis: fakeRedis
    })
    const writerB = createLiveWrite({
      hocuspocus: hpB,
      prisma: prismaB,
      logger: silentLogger,
      redis: fakeRedis
    })

    let releaseA!: () => void
    let enteredResolve!: () => void
    const enteredA = new Promise<void>((resolve) => {
      enteredResolve = resolve
    })
    const writeA = writerA.write('doc-381-a', {
      prepare: async () => {
        enteredResolve()
        await new Promise<void>((r) => {
          releaseA = r
        })
        return undefined
      },
      mutate: () => ({ ok: true })
    })
    await enteredA

    // While replica A holds the lease, replica B fails fast with busy.
    const outcomeB = await writerB.write('doc-381-a', {
      mutate: () => ({ ok: true })
    })
    expect(outcomeB).toEqual({ status: 'busy' })

    releaseA()
    const outcomeA = await writeA
    expect(outcomeA.status).toBe('done')
    expect(held.size).toBe(0)
    expect(evalCalls.length).toBe(1)
    expect(evalCalls[0]?.key).toBe('ws:doc-write-lock:doc-381-a')

    // After release, replica B acquires and completes cleanly.
    const retryB = await writerB.write('doc-381-a', {
      mutate: () => ({ ok: true })
    })
    expect(retryB.status).toBe('done')
    expect(held.size).toBe(0)
  })

  test('falls back to local lock when Redis is not ready', async () => {
    let setCalled = false
    const notReadyRedis = {
      status: 'reconnecting',
      set: async () => {
        setCalled = true
        return 'OK'
      }
    } as unknown as RedisClient

    const { hocuspocus, prisma } = makeDocStub('doc-381-b')
    const writer = createLiveWrite({
      hocuspocus,
      prisma,
      logger: silentLogger,
      redis: notReadyRedis
    })

    const outcome = await writer.write('doc-381-b', {
      mutate: () => ({ ok: true })
    })
    expect(outcome.status).toBe('done')
    expect(setCalled).toBe(false)
  })

  test('releases a late Redis SET NX win after acquire timeout so no orphan lock stays behind', async () => {
    const held = new Map<string, string>()
    const evalCalls: Array<{ key: string; token: string }> = []
    let resolveSet!: (reply: string | null) => void
    let setKey = ''
    let setToken = ''
    let notifyLateRelease!: () => void
    const lateReleased = new Promise<void>((resolve) => {
      notifyLateRelease = resolve
    })

    const slowSetRedis = {
      status: 'ready',
      set: (key: string, value: string) => {
        setKey = key
        setToken = value
        return new Promise<string | null>((resolve) => {
          resolveSet = resolve
        })
      },
      eval: async (_script: string, _n: number, key: string, token: string) => {
        evalCalls.push({ key, token })
        if (held.get(key) === token) {
          held.delete(key)
          notifyLateRelease()
          return 1
        }
        return 0
      }
    } as unknown as RedisClient

    const { hocuspocus, prisma } = makeDocStub('doc-381-late')
    const writer = createLiveWrite({
      hocuspocus,
      prisma,
      logger: silentLogger,
      redis: slowSetRedis
    })

    // SET NX times out after WRITE_LOCK_OP_TIMEOUT_MS, so the write completes on the local lock.
    const outcome = await writer.write('doc-381-late', {
      mutate: () => ({ ok: true })
    })
    expect(outcome.status).toBe('done')
    expect(evalCalls).toHaveLength(1)
    expect(evalCalls[0]).toEqual({ key: setKey, token: setToken })

    // Simulate Redis finishing the slow SET NX with OK after write() already returned.
    held.set(setKey, setToken)
    resolveSet('OK')
    await lateReleased

    expect(held.size).toBe(0)
    expect(evalCalls).toHaveLength(2)
    expect(evalCalls[1]).toEqual({ key: setKey, token: setToken })
  })
})

describe('liveWrite version stamp & viaApp lifecycle', () => {
  const makeStampHarness = () => {
    const ydoc = new Y.Doc()
    const documents = new Map<string, Y.Doc>()
    let disconnectContext: Record<string, unknown> | null = null
    let liveContext: Record<string, unknown> | null = null

    const hocuspocus = {
      documents,
      openDirectConnection: async (_id: string, context: Record<string, unknown>) => {
        liveContext = context
        documents.set('doc-stamp', ydoc)
        return {
          document: ydoc,
          transact: async (fn: (doc: Y.Doc) => void) => {
            fn(ydoc)
          },
          disconnect: async () => {
            // Snapshot context at disconnect time (Hocuspocus v4 runs storeDocumentHooks here).
            disconnectContext = { ...context }
          }
        }
      }
    } as unknown as Hocuspocus

    const prisma = {
      documentMetadata: {
        findUnique: async () => ({
          documentId: 'doc-stamp',
          slug: 'stamp-doc',
          ownerId: 'owner-1',
          email: null,
          deletedAt: null
        })
      },
      documents: { findFirst: async () => ({ version: 1 }) }
    } as unknown as PrismaClient

    const writer = createLiveWrite({ hocuspocus, prisma, logger: silentLogger })
    return {
      writer,
      getDisconnectContext: () => disconnectContext,
      getLiveContext: () => liveContext
    }
  }

  test('keeps versionViaApp and stamp intact during disconnect() on success, then scrubs after', async () => {
    const { writer, getDisconnectContext, getLiveContext } = makeStampHarness()

    const res = await writer.write('doc-stamp', {
      stamp: {
        name: 'MCP write',
        trigger: 'mcp',
        triggeredBy: 'user-1',
        viaApp: 'Claude',
        forceKey: 'req-1'
      },
      mutate: () => ({ ok: true })
    })

    expect(res.status).toBe('done')
    expect(getDisconnectContext()).toMatchObject({
      versionName: 'MCP write',
      versionTrigger: 'mcp',
      versionTriggeredBy: 'user-1',
      versionViaApp: 'Claude',
      versionForceKey: 'req-1'
    })
    expect(getLiveContext()?.versionName).toBeUndefined()
    expect(getLiveContext()?.versionTrigger).toBeUndefined()
    expect(getLiveContext()?.versionViaApp).toBeUndefined()
    expect(getLiveContext()?.versionTriggeredBy).toBeNull()
  })

  test('scrubs versionViaApp and stamp before disconnect() when mutate refuses or throws', async () => {
    const { writer, getDisconnectContext } = makeStampHarness()

    await writer.write('doc-stamp', {
      stamp: { trigger: 'mcp', triggeredBy: 'user-1', viaApp: 'ChatGPT', forceKey: 'req-2' },
      mutate: () => ({ ok: false })
    })
    expect(getDisconnectContext()?.versionViaApp).toBeUndefined()
    expect(getDisconnectContext()?.versionTrigger).toBeUndefined()
    expect(getDisconnectContext()?.versionForceKey).toBeUndefined()

    const failed = await writer.write('doc-stamp', {
      stamp: { trigger: 'mcp', triggeredBy: 'user-1', viaApp: 'Claude', forceKey: 'req-3' },
      mutate: () => {
        throw new Error('boom')
      }
    })
    expect(failed).toEqual({ status: 'persist-failed' })
    expect(getDisconnectContext()?.versionViaApp).toBeUndefined()
    expect(getDisconnectContext()?.versionTrigger).toBeUndefined()
    expect(getDisconnectContext()?.versionForceKey).toBeUndefined()
  })
})
