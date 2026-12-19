import { describe, expect, test } from 'bun:test'

import type { SupabaseUser, TokenVerifyOutcome } from '../../../lib/auth'
import type { EffectiveRole } from '../../../lib/documentAccess'
import type { HistorySectionReply, HistorySectionRequest } from '../../../lib/historySectionTypes'
import type { WsDocumentAccessState } from '../../../lib/wsAccess'
import type { RevertOutcome } from '../../document-versions/types'
import {
  createWatchBudget,
  createWsRoomProtocol,
  decideStatelessRelay,
  decodeHocuspocusMessageType,
  HISTORY_FAILED,
  type HistoryListResult,
  type HistorySnapshotRow,
  LIST_COOLDOWN_MS,
  LIST_TYPE,
  MAX_AWARENESS_FRAME_BYTES,
  MAX_STATELESS_RELAY_BYTES,
  READING_MSG,
  REVERT_TYPE,
  SECTION_TIMELINE_COOLDOWN_ANON_MS,
  SECTION_TIMELINE_COOLDOWN_SIGNED_IN_MS,
  SECTION_TYPE,
  type StatelessRelayDropReason,
  WATCH_MAX,
  WATCH_MAX_BYTES,
  WATCH_TYPE,
  WATCH_WINDOW_MS,
  type WsAuthRejectionReason,
  type WsRoomProtocolPorts,
  type WsStatelessConnection,
  type WsStatelessDocument
} from '../index'

const DOC_ID = 'doc_abc123_XYZ'

// Base64 frame of the largest stored head (5,357,733 B raw -> 7,143,644 B base64).
const LARGEST_RAW_HEAD_BYTES = 5_357_733

const makeJwt = (claims: Record<string, unknown>): string => {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
  return `${header}.${payload}.sig`
}

const encodeVarUint = (value: number): number[] => {
  const out: number[] = []
  let v = value
  while (v > 0x7f) {
    out.push((v & 0x7f) | 0x80)
    v = Math.floor(v / 128)
  }
  out.push(v)
  return out
}

const encodeHocuspocusFrame = (docName: string, messageType: number, tailBytes = 0): Uint8Array => {
  const nameBytes = Buffer.from(docName, 'utf8')
  const header = [...encodeVarUint(nameBytes.length), ...nameBytes, ...encodeVarUint(messageType)]
  const frame = new Uint8Array(header.length + tailBytes)
  frame.set(header, 0)
  return frame
}

const makePublicAccess = (
  overrides: Partial<WsDocumentAccessState> = {}
): WsDocumentAccessState => ({
  generalAccess: 'edit',
  isPrivate: false,
  readOnly: false,
  ownerId: 'owner-1',
  deleted: false,
  purged: false,
  grant: null,
  ...overrides
})

const makeConnection = (
  overrides: Partial<{
    readOnly: boolean
    user: { sub?: string; is_anonymous?: boolean } | null
    effectiveRole: EffectiveRole
    arrivedAt: number
  }> = {}
) => {
  const sent: Record<string, unknown>[] = []
  const connection: WsStatelessConnection & { sent: Record<string, unknown>[] } = {
    readOnly: overrides.readOnly ?? false,
    context: {
      ...(overrides.user !== undefined ? { user: overrides.user } : {}),
      ...(overrides.effectiveRole !== undefined ? { effectiveRole: overrides.effectiveRole } : {}),
      ...(overrides.arrivedAt !== undefined ? { arrivedAt: overrides.arrivedAt } : {})
    },
    sendStateless(raw: string) {
      sent.push(JSON.parse(raw) as Record<string, unknown>)
    },
    sent
  }
  return connection
}

const makeDocument = (name: string | undefined = DOC_ID) => {
  const broadcasts: string[] = []
  const document: WsStatelessDocument & { broadcasts: string[] } = {
    name,
    broadcastStateless(payload: string) {
      broadcasts.push(payload)
    },
    broadcasts
  }
  return document
}

const makeHarness = (overrides: Partial<WsRoomProtocolPorts> = {}) => {
  let clock = 1_700_000_000_000
  const authRejections: WsAuthRejectionReason[] = []
  const statelessMessages: string[] = []
  let awarenessDrops = 0
  const relayDrops: StatelessRelayDropReason[] = []
  const capturedErrors: unknown[] = []
  const sealedDocs = new WeakSet<object>()
  const evictedConns = new WeakSet<object>()

  const defaultListResult: HistoryListResult = {
    versions: [],
    hasMore: false,
    profiles: {},
    clientAuthors: []
  }

  const ports: WsRoomProtocolPorts = {
    isProduction: true,
    sectionChangeLineEnabled: true,
    verifyToken: async (): Promise<TokenVerifyOutcome> => ({ kind: 'invalid' }),
    loadDocumentAccess: async () => makePublicAccess(),
    roomState: {
      isRoomSealed: (doc) => sealedDocs.has(doc),
      isConnectionEvicted: (conn) => evictedConns.has(conn)
    },
    historyRead: {
      listVersions: async () => defaultListResult,
      readVersionSnapshot: async () => null
    },
    sectionReader: {
      handle: async (req: HistorySectionRequest): Promise<HistorySectionReply> => {
        if (req.mode === 'changed-toc') {
          return { mode: 'changed-toc', changedTocIds: ['h1'], anchorVersion: 1, headVersion: 2 }
        }
        if (req.mode === 'heading-status') {
          return {
            mode: 'heading-status',
            tocId: req.tocId ?? '',
            status: 'changed',
            changedAt: '2026-12-01T10:00:00.000Z'
          }
        }
        return {
          mode: 'section-timeline',
          tocId: req.tocId ?? '',
          headVersion: 2,
          entries: [],
          hasMoreOlder: false,
          nextBeforeVersion: null,
          coverage: 'complete',
          oldestTrackedVersion: 1,
          profiles: {}
        }
      }
    },
    revertCooldown: { coolingDown: async () => false },
    revertVersion: async (): Promise<RevertOutcome> => ({
      status: 'reverted',
      restoredFrom: 3,
      backupVersion: 10
    }),
    metrics: {
      wsAuthRejectionsTotal: { inc: ({ reason }) => authRejections.push(reason) },
      wsMessagesTotal: { inc: ({ type }) => statelessMessages.push(type) },
      wsAwarenessFramesDroppedTotal: {
        inc: () => {
          awarenessDrops += 1
        }
      },
      statelessRelayDroppedTotal: { inc: ({ reason }) => relayDrops.push(reason) }
    },
    logger: {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {}
    },
    captureUnknown: (err) => capturedErrors.push(err),
    now: () => clock,
    ...overrides
  }

  const protocol = createWsRoomProtocol(ports)

  return {
    protocol,
    ports,
    sealedDocs,
    evictedConns,
    authRejections,
    statelessMessages,
    getAwarenessDrops: () => awarenessDrops,
    relayDrops,
    capturedErrors,
    getNow: () => clock,
    setNow: (ms: number) => {
      clock = ms
    },
    advanceNow: (deltaMs: number) => {
      clock += deltaMs
    }
  }
}

describe('onAuthenticate', () => {
  test('emits all 7 wsAuthRejectionsTotal reason labels with exact precedence', async () => {
    // 1. invalid-document-id
    {
      const h = makeHarness()
      await expect(
        h.protocol.onAuthenticate({
          token: '',
          documentName: '../escape',
          connectionConfig: { readOnly: false }
        })
      ).rejects.toThrow('Invalid document ID')
      expect(h.authRejections).toEqual(['invalid-document-id'])
    }

    // 2. invalid-token (malformed JSON in production)
    {
      const h = makeHarness({ isProduction: true })
      await expect(
        h.protocol.onAuthenticate({
          token: '{not-json',
          documentName: DOC_ID,
          connectionConfig: { readOnly: false }
        })
      ).rejects.toThrow('Invalid authentication token')
      expect(h.authRejections).toEqual(['invalid-token'])
    }

    // 3. connected-app (refused in prod AND dev)
    for (const isProduction of [true, false]) {
      const appJwt = makeJwt({ client_id: 'oauth-app-1', exp: 2_000_000_000 })
      const h = makeHarness({
        isProduction,
        verifyToken: async () => ({ kind: 'user', user: { sub: 'u-1' } })
      })
      await expect(
        h.protocol.onAuthenticate({
          token: JSON.stringify({ accessToken: appJwt }),
          documentName: DOC_ID,
          connectionConfig: { readOnly: false }
        })
      ).rejects.toThrow('Connected apps cannot open documents over WebSocket')
      expect(h.authRejections).toEqual(['connected-app'])
    }

    // 4. lookup-failed (DB lookup throws -> fail closed)
    {
      const h = makeHarness({
        loadDocumentAccess: async () => {
          throw new Error('pool exhausted')
        }
      })
      await expect(
        h.protocol.onAuthenticate({
          token: '',
          documentName: DOC_ID,
          connectionConfig: { readOnly: false }
        })
      ).rejects.toThrow('Access denied for private document')
      expect(h.authRejections).toEqual(['lookup-failed'])
    }

    // 5. purged (takes precedence over deleted when both are true)
    {
      const h = makeHarness({
        loadDocumentAccess: async () => makePublicAccess({ deleted: true, purged: true })
      })
      await expect(
        h.protocol.onAuthenticate({
          token: '',
          documentName: DOC_ID,
          connectionConfig: { readOnly: false }
        })
      ).rejects.toThrow('Access denied for private document')
      expect(h.authRejections).toEqual(['purged'])
    }

    // 6. deleted (soft-deleted, not purged)
    {
      const h = makeHarness({
        loadDocumentAccess: async () => makePublicAccess({ deleted: true, purged: false })
      })
      await expect(
        h.protocol.onAuthenticate({
          token: '',
          documentName: DOC_ID,
          connectionConfig: { readOnly: false }
        })
      ).rejects.toThrow('Access denied for private document')
      expect(h.authRejections).toEqual(['deleted'])
    }

    // 7. private (invite-only without owner/grant)
    {
      const h = makeHarness({
        loadDocumentAccess: async () =>
          makePublicAccess({ generalAccess: 'invite', isPrivate: true })
      })
      await expect(
        h.protocol.onAuthenticate({
          token: '',
          documentName: DOC_ID,
          connectionConfig: { readOnly: false }
        })
      ).rejects.toThrow('Access denied for private document')
      expect(h.authRejections).toEqual(['private'])
    }
  })

  test('rejects expired JWT in production and degrades to anonymous in dev', async () => {
    const expiredJwt = makeJwt({ exp: 1_699_999_999 }) // <= clock (1_700_000_000_000)

    const prod = makeHarness({
      isProduction: true,
      verifyToken: async () => ({ kind: 'user', user: { sub: 'u-1' } })
    })
    await expect(
      prod.protocol.onAuthenticate({
        token: JSON.stringify({ accessToken: expiredJwt, slug: 'my-doc', deviceType: 'mobile' }),
        documentName: DOC_ID,
        connectionConfig: { readOnly: false }
      })
    ).rejects.toThrow('Invalid authentication token')
    expect(prod.authRejections).toEqual(['invalid-token'])

    const dev = makeHarness({
      isProduction: false,
      verifyToken: async () => ({ kind: 'user', user: { sub: 'u-1' } })
    })
    const ctx = await dev.protocol.onAuthenticate({
      token: JSON.stringify({ accessToken: expiredJwt, slug: 'my-doc', deviceType: 'mobile' }),
      documentName: DOC_ID,
      connectionConfig: { readOnly: false }
    })
    expect(ctx.user).toBeNull()
    expect(ctx.tokenExp).toBeUndefined()
    expect(ctx.slug).toBe('my-doc')
    expect(ctx.deviceType).toBe('mobile')
    expect(dev.authRejections).toEqual([])
  })

  test('handles invalid vs transient unavailable token outcomes across prod and dev', async () => {
    // Prod: invalid rejects; unavailable degrades to anonymous preserving slug/deviceType.
    const prodInvalid = makeHarness({
      isProduction: true,
      verifyToken: async () => ({ kind: 'invalid' })
    })
    await expect(
      prodInvalid.protocol.onAuthenticate({
        token: JSON.stringify({ accessToken: 'bad', slug: 's', deviceType: 'tablet' }),
        documentName: DOC_ID,
        connectionConfig: { readOnly: false }
      })
    ).rejects.toThrow('Invalid authentication token')
    expect(prodInvalid.authRejections).toEqual(['invalid-token'])

    const prodUnavailable = makeHarness({
      isProduction: true,
      verifyToken: async () => ({ kind: 'unavailable', cause: new Error('503') })
    })
    const degraded = await prodUnavailable.protocol.onAuthenticate({
      token: JSON.stringify({ accessToken: 'tok', slug: 'keep-slug', deviceType: 'mobile' }),
      documentName: DOC_ID,
      connectionConfig: { readOnly: false }
    })
    expect(degraded.user).toBeNull()
    expect(degraded.slug).toBe('keep-slug')
    expect(degraded.deviceType).toBe('mobile')
    expect(prodUnavailable.authRejections).toEqual([])

    // Dev: malformed token and invalid token degrade to anonymous without rejection counter.
    const dev = makeHarness({
      isProduction: false,
      verifyToken: async () => ({ kind: 'invalid' })
    })
    const fromBadJson = await dev.protocol.onAuthenticate({
      token: '[1,2,3]',
      documentName: DOC_ID,
      connectionConfig: { readOnly: false }
    })
    expect(fromBadJson.user).toBeNull()
    expect(fromBadJson.slug).toBe('')
    expect(fromBadJson.deviceType).toBe('desktop')

    const fromInvalid = await dev.protocol.onAuthenticate({
      token: JSON.stringify({ accessToken: 'bad', slug: 'dev-slug' }),
      documentName: DOC_ID,
      connectionConfig: { readOnly: false }
    })
    expect(fromInvalid.user).toBeNull()
    expect(fromInvalid.slug).toBe('dev-slug')
    expect(dev.authRejections).toEqual([])
  })

  test('sets connectionConfig.readOnly strictly binary (edit/full/owner -> false, comment/view -> true)', async () => {
    const validUser: SupabaseUser = { sub: 'u-grantee', email: 'u@example.com' }
    const validJwt = makeJwt({ exp: 1_700_003_600 })

    const cases: Array<{
      label: string
      access: WsDocumentAccessState
      expectedReadOnly: boolean
      expectedRole: EffectiveRole
    }> = [
      {
        label: 'owner on invite-only',
        access: makePublicAccess({
          generalAccess: 'invite',
          isPrivate: true,
          ownerId: validUser.sub
        }),
        expectedReadOnly: false,
        expectedRole: 'owner'
      },
      {
        label: 'full grant on invite-only',
        access: makePublicAccess({
          generalAccess: 'invite',
          isPrivate: true,
          grant: { role: 'full', revokedAt: null, expiresAt: null }
        }),
        expectedReadOnly: false,
        expectedRole: 'full'
      },
      {
        label: 'edit grant on invite-only',
        access: makePublicAccess({
          generalAccess: 'invite',
          isPrivate: true,
          grant: { role: 'edit', revokedAt: null, expiresAt: null }
        }),
        expectedReadOnly: false,
        expectedRole: 'edit'
      },
      {
        label: 'comment grant on invite-only',
        access: makePublicAccess({
          generalAccess: 'invite',
          isPrivate: true,
          grant: { role: 'comment', revokedAt: null, expiresAt: null }
        }),
        expectedReadOnly: true,
        expectedRole: 'comment'
      },
      {
        label: 'view generalAccess',
        access: makePublicAccess({ generalAccess: 'view', readOnly: true }),
        expectedReadOnly: true,
        expectedRole: 'view'
      }
    ]

    for (const c of cases) {
      const h = makeHarness({
        verifyToken: async () => ({ kind: 'user', user: validUser }),
        loadDocumentAccess: async () => c.access
      })
      const connectionConfig = { readOnly: false }
      const ctx = await h.protocol.onAuthenticate({
        token: JSON.stringify({ accessToken: validJwt, slug: 's', deviceType: 'desktop' }),
        documentName: DOC_ID,
        connectionConfig
      })
      expect(connectionConfig.readOnly).toBe(c.expectedReadOnly)
      expect(ctx.effectiveRole).toBe(c.expectedRole)
      expect(ctx.tokenExp).toBe(1_700_003_600)
      expect(ctx.arrivedAt).toBe(h.getNow())
    }
  })
})

describe('beforeHandleMessage & decodeHocuspocusMessageType', () => {
  test('decodes message type across ASCII, UTF-8, long (>127 B) doc names, and truncated frames', () => {
    expect(decodeHocuspocusMessageType(encodeHocuspocusFrame(DOC_ID, 0))).toBe(0)
    expect(decodeHocuspocusMessageType(encodeHocuspocusFrame('دوك-١٢٣', 1))).toBe(1)
    expect(decodeHocuspocusMessageType(encodeHocuspocusFrame('a'.repeat(150), 6))).toBe(6)
    expect(decodeHocuspocusMessageType(new Uint8Array(0))).toBeNull()
    expect(decodeHocuspocusMessageType(new Uint8Array([10, 65, 66]))).toBeNull()
    expect(decodeHocuspocusMessageType(new Uint8Array([1, 65]))).toBeNull() // missing type byte
  })

  test('refuses MessageType.BroadcastStateless (6) and increments broadcast-frame metric', async () => {
    const h = makeHarness()
    const frame = encodeHocuspocusFrame(DOC_ID, 6, 16)
    let caught: (Error & { reason?: string }) | undefined
    try {
      await h.protocol.beforeHandleMessage({
        update: frame,
        documentName: DOC_ID,
        socketId: 'sock-1'
      })
    } catch (err) {
      caught = err as Error & { reason?: string }
    }
    expect(caught?.message).toBe('BroadcastStateless is not accepted from clients')
    expect(caught?.reason).toBe('stateless-broadcast-refused')
    expect(h.relayDrops).toEqual(['broadcast-frame'])
  })

  test('refuses awareness frames over 64 KiB and allows frames at or under the budget', async () => {
    const h = makeHarness()

    const headerLen = encodeHocuspocusFrame(DOC_ID, 1, 0).byteLength
    const exactLimit = encodeHocuspocusFrame(DOC_ID, 1, MAX_AWARENESS_FRAME_BYTES - headerLen)
    expect(exactLimit.byteLength).toBe(MAX_AWARENESS_FRAME_BYTES)
    await h.protocol.beforeHandleMessage({
      update: exactLimit,
      documentName: DOC_ID,
      socketId: 'sock-ok'
    })
    expect(h.getAwarenessDrops()).toBe(0)

    const overLimit = encodeHocuspocusFrame(DOC_ID, 1, MAX_AWARENESS_FRAME_BYTES - headerLen + 1)
    expect(overLimit.byteLength).toBe(MAX_AWARENESS_FRAME_BYTES + 1)
    let caught: (Error & { reason?: string }) | undefined
    try {
      await h.protocol.beforeHandleMessage({
        update: overLimit,
        documentName: DOC_ID,
        socketId: 'sock-big'
      })
    } catch (err) {
      caught = err as Error & { reason?: string }
    }
    expect(caught?.message).toBe('Awareness frame exceeds the size budget')
    expect(caught?.reason).toBe('awareness-oversized')
    expect(h.getAwarenessDrops()).toBe(1)

    // Large Sync (0) and truncated frames pass through untouched.
    await h.protocol.beforeHandleMessage({
      update: encodeHocuspocusFrame(DOC_ID, 0, MAX_AWARENESS_FRAME_BYTES + 1024),
      documentName: DOC_ID,
      socketId: 'sock-sync'
    })
    await h.protocol.beforeHandleMessage({
      update: new Uint8Array([0xff]),
      documentName: DOC_ID,
      socketId: 'sock-trunc'
    })
    expect(h.getAwarenessDrops()).toBe(1)
    expect(h.relayDrops).toEqual([])
  })
})

describe('stateless relay', () => {
  test('decideStatelessRelay enforces docTitle allowlist and msg refusal before stringify/size cap', () => {
    expect(decideStatelessRelay({ type: 'docTitle', title: 'Hello' }).relay).toBe(true)
    expect(decideStatelessRelay({ type: 'docTitle', msg: 'document:saved' })).toEqual({
      relay: false,
      reason: 'type-not-allowed'
    })
    expect(decideStatelessRelay({ type: 'private' })).toEqual({
      relay: false,
      reason: 'type-not-allowed'
    })
    expect(
      decideStatelessRelay({ type: 'docTitle', title: 'x'.repeat(MAX_STATELESS_RELAY_BYTES + 1) })
    ).toMatchObject({ relay: false, reason: 'oversized' })

    // Oversized forgery must fail allowlist BEFORE JSON.stringify runs.
    let stringified = false
    const poison = {
      type: 'private',
      pad: 'x'.repeat(MAX_STATELESS_RELAY_BYTES + 1),
      toJSON() {
        stringified = true
        return {}
      }
    }
    expect(decideStatelessRelay(poison)).toEqual({ relay: false, reason: 'type-not-allowed' })
    expect(stringified).toBe(false)
  })

  test('relays docTitle, records exact drop metrics, ignores reading, and drops evicted/sealed rooms', async () => {
    const h = makeHarness()
    const conn = makeConnection()
    const doc = makeDocument()

    await h.protocol.onStateless({
      payload: JSON.stringify({ type: 'docTitle' }),
      connection: conn,
      document: doc
    })
    expect(doc.broadcasts).toEqual([JSON.stringify({ type: 'docTitle' })])
    expect(h.relayDrops).toEqual([])

    // Disallowed msg + allowed type -> type-not-allowed
    await h.protocol.onStateless({
      payload: JSON.stringify({ type: 'docTitle', msg: 'document:saved' }),
      connection: conn,
      document: doc
    })
    expect(h.relayDrops).toEqual(['type-not-allowed'])

    // Oversized docTitle -> oversized
    await h.protocol.onStateless({
      payload: JSON.stringify({
        type: 'docTitle',
        pad: 'x'.repeat(MAX_STATELESS_RELAY_BYTES + 1)
      }),
      connection: conn,
      document: doc
    })
    expect(h.relayDrops).toEqual(['type-not-allowed', 'oversized'])

    // Occupancy reading message -> ignored, never relayed or counted as dropped
    await h.protocol.onStateless({
      payload: JSON.stringify({ msg: READING_MSG, visible: true }),
      connection: conn,
      document: doc
    })
    expect(doc.broadcasts).toHaveLength(1)
    expect(h.relayDrops).toEqual(['type-not-allowed', 'oversized'])

    // Evicted connection -> dropped silently without broadcast
    h.evictedConns.add(conn)
    await h.protocol.onStateless({
      payload: JSON.stringify({ type: 'docTitle' }),
      connection: conn,
      document: doc
    })
    expect(doc.broadcasts).toHaveLength(1)

    // Sealed room -> dropped silently without broadcast even for untouched connection
    const conn2 = makeConnection()
    h.sealedDocs.add(doc)
    await h.protocol.onStateless({
      payload: JSON.stringify({ type: 'docTitle' }),
      connection: conn2,
      document: doc
    })
    expect(doc.broadcasts).toHaveLength(1)
  })
})

describe('history.list', () => {
  test('serves paginated list with echo, enforces instance-scoped 250 ms cooldown, and guards pre/post-await eviction', async () => {
    const listCalls: Array<{ documentId: string; beforeVersion?: number; since?: string }> = []
    let releaseSecondRead!: () => void
    let callCount = 0

    const h = makeHarness({
      historyRead: {
        listVersions: async (params) => {
          listCalls.push(params)
          callCount += 1
          if (callCount === 2) {
            await new Promise<void>((resolve) => {
              releaseSecondRead = resolve
            })
          }
          return {
            versions: [
              {
                version: 5,
                commitMessage: null,
                trigger: 'websocket',
                triggeredBy: 'u-1',
                contributors: ['u-1'],
                createdAt: new Date('2026-12-01T10:00:00.000Z')
              }
            ],
            hasMore: true,
            nextBefore: 5,
            ...(params.beforeVersion !== undefined ? { beforeVersion: params.beforeVersion } : {}),
            profiles: {},
            clientAuthors: []
          }
        },
        readVersionSnapshot: async () => null
      }
    })

    const conn = makeConnection()
    const doc = makeDocument()

    // First list succeeds with echo
    await h.protocol.onStateless({
      payload: JSON.stringify({
        msg: 'history',
        type: LIST_TYPE,
        beforeVersion: 10,
        since: '2026-12-01T00:00:00.000Z'
      }),
      connection: conn,
      document: doc
    })
    expect(listCalls).toEqual([
      { documentId: DOC_ID, beforeVersion: 10, since: '2026-12-01T00:00:00.000Z' }
    ])
    expect(conn.sent[0]).toMatchObject({
      msg: 'history.response',
      type: LIST_TYPE,
      beforeVersion: 10,
      since: '2026-12-01T00:00:00.000Z',
      response: { hasMore: true, nextBefore: 5, beforeVersion: 10 }
    })

    // Immediate second call hits 250 ms cooldown
    h.advanceNow(LIST_COOLDOWN_MS - 1)
    await h.protocol.onStateless({
      payload: JSON.stringify({ msg: 'history', type: LIST_TYPE, beforeVersion: 5 }),
      connection: conn,
      document: doc
    })
    expect(conn.sent[1]).toEqual({
      msg: 'history.response',
      type: LIST_TYPE,
      beforeVersion: 5,
      response: null,
      error: HISTORY_FAILED,
      reason: 'rate-limited'
    })
    expect(listCalls).toHaveLength(1)

    // A separate protocol instance sharing the SAME connection object has an isolated WeakMap!
    const isolated = makeHarness()
    await isolated.protocol.onStateless({
      payload: JSON.stringify({ msg: 'history', type: LIST_TYPE }),
      connection: conn,
      document: doc
    })
    expect(conn.sent[2]?.error).toBeUndefined()

    // Past cooldown: mid-await eviction refuses instead of leaking list
    h.advanceNow(1)
    const inFlight = h.protocol.onStateless({
      payload: JSON.stringify({ msg: 'history', type: LIST_TYPE, beforeVersion: 5 }),
      connection: conn,
      document: doc
    })
    h.evictedConns.add(conn)
    releaseSecondRead()
    await inFlight
    expect(conn.sent[3]).toEqual({
      msg: 'history.response',
      type: LIST_TYPE,
      beforeVersion: 5,
      response: null,
      error: HISTORY_FAILED,
      reason: 'unauthorized'
    })

    // Pre-await evicted call makes 0 DB queries
    await h.protocol.onStateless({
      payload: JSON.stringify({ msg: 'history', type: LIST_TYPE }),
      connection: conn,
      document: doc
    })
    expect(listCalls).toHaveLength(2)
    expect(conn.sent[4]).toMatchObject({ error: HISTORY_FAILED, reason: 'unauthorized' })
  })

  test('passes viewerUserId to listVersions for signed-in connections and omits it for anonymous sessions', async () => {
    const seenViewers: Array<string | null | undefined> = []
    const h = makeHarness({
      historyRead: {
        listVersions: async (params) => {
          seenViewers.push(params.viewerUserId)
          return { versions: [], hasMore: false, profiles: {}, clientAuthors: [] }
        },
        readVersionSnapshot: async () => null
      }
    })
    const doc = makeDocument()

    await h.protocol.onStateless({
      payload: JSON.stringify({ msg: 'history', type: LIST_TYPE }),
      connection: makeConnection({ user: { sub: 'user-signed-in', is_anonymous: false } }),
      document: doc
    })
    await h.protocol.onStateless({
      payload: JSON.stringify({ msg: 'history', type: LIST_TYPE }),
      connection: makeConnection({ user: { sub: 'anon-1', is_anonymous: true } }),
      document: doc
    })

    expect(seenViewers).toEqual(['user-signed-in', undefined])
  })
})

describe('history.watch & createWatchBudget', () => {
  test('createWatchBudget enforces 20 MiB base64 budget, first-frame admission, window expiry, and instance isolation', () => {
    const budgetA = createWatchBudget()
    const budgetB = createWatchBudget()
    const conn = {}
    const start = 1_000

    // 3 frames of 5,357,733 raw bytes -> [true, true, false] while count < WATCH_MAX
    const admitted: boolean[] = []
    for (let i = 0; i < 3; i += 1) {
      expect(budgetA.overCountBudget(conn, start)).toBe(false)
      admitted.push(budgetA.admitBytes(conn, start, LARGEST_RAW_HEAD_BYTES))
    }
    expect(admitted).toEqual([true, true, false])

    // Instance B sharing the same `conn` is completely unaffected!
    expect(budgetB.admitBytes(conn, start, LARGEST_RAW_HEAD_BYTES)).toBe(true)

    // Window expiry frees budget
    expect(budgetA.admitBytes(conn, start + WATCH_WINDOW_MS, LARGEST_RAW_HEAD_BYTES)).toBe(true)

    // First frame in empty window larger than WATCH_MAX_BYTES is admitted; next 1-byte frame is refused
    const oversizedConn = {}
    expect(budgetA.admitBytes(oversizedConn, start, WATCH_MAX_BYTES + 1)).toBe(true)
    expect(budgetA.admitBytes(oversizedConn, start, 1)).toBe(false)
  })

  test('admitBytes runs synchronously after DB read and BEFORE base64 encoding, and post-await eviction refuses', async () => {
    let encodedCount = 0
    const makeGuardedBuffer = (rawByteLength: number): Buffer => {
      const buf = Buffer.alloc(rawByteLength, 0x61)
      const originalToString = buf.toString.bind(buf)
      buf.toString = ((encoding?: BufferEncoding, start?: number, end?: number) => {
        encodedCount += 1
        return originalToString(encoding, start, end)
      }) as typeof buf.toString
      return buf
    }

    let snapshotFactory: (version: number) => Promise<HistorySnapshotRow | null> = async (
      version
    ) => ({
      data: makeGuardedBuffer(LARGEST_RAW_HEAD_BYTES),
      version,
      commitMessage: `v${version}`,
      createdAt: new Date('2026-12-01T10:00:00.000Z')
    })

    const h = makeHarness({
      historyRead: {
        listVersions: async () => ({
          versions: [],
          hasMore: false,
          profiles: {},
          clientAuthors: []
        }),
        readVersionSnapshot: async ({ version }) => snapshotFactory(version)
      }
    })

    const conn = makeConnection()
    const doc = makeDocument()

    // 3 watches of LARGEST_RAW_HEAD_BYTES: 1st & 2nd encode + send, 3rd refuses BEFORE base64 encoding!
    for (const v of [1, 2, 3]) {
      await h.protocol.onStateless({
        payload: JSON.stringify({ msg: 'history', type: WATCH_TYPE, version: v }),
        connection: conn,
        document: doc
      })
    }
    expect(encodedCount).toBe(2)
    expect((conn.sent[0]?.response as { version: number })?.version).toBe(1)
    expect((conn.sent[1]?.response as { version: number })?.version).toBe(2)
    expect(conn.sent[2]).toEqual({
      msg: 'history.response',
      type: WATCH_TYPE,
      version: 3,
      response: null,
      error: HISTORY_FAILED,
      reason: 'rate-limited'
    })

    // First frame in empty window larger than WATCH_MAX_BYTES is still admitted
    const bigConn = makeConnection()
    snapshotFactory = async (version) => ({
      data: Buffer.alloc(WATCH_MAX_BYTES + 3, 0x62),
      version,
      commitMessage: null,
      createdAt: new Date('2026-12-01T10:00:00.000Z')
    })
    await h.protocol.onStateless({
      payload: JSON.stringify({ msg: 'history', type: WATCH_TYPE, version: 4 }),
      connection: bigConn,
      document: doc
    })
    expect((bigConn.sent[0]?.response as { version: number })?.version).toBe(4)

    // Count cap (WATCH_MAX = 8): 9th watch refused before DB read
    const countConn = makeConnection()
    let dbReads = 0
    snapshotFactory = async (version) => {
      dbReads += 1
      return {
        data: Buffer.from('tiny'),
        version,
        commitMessage: null,
        createdAt: new Date('2026-12-01T10:00:00.000Z')
      }
    }
    for (let i = 1; i <= WATCH_MAX + 1; i += 1) {
      await h.protocol.onStateless({
        payload: JSON.stringify({ msg: 'history', type: WATCH_TYPE, version: i }),
        connection: countConn,
        document: doc
      })
    }
    expect(dbReads).toBe(WATCH_MAX)
    expect(countConn.sent[WATCH_MAX]).toMatchObject({
      error: HISTORY_FAILED,
      reason: 'rate-limited'
    })

    // Post-await eviction refuses and never sends snapshot data
    const evictConn = makeConnection()
    let releaseRead!: () => void
    snapshotFactory = async (version) => {
      await new Promise<void>((resolve) => {
        releaseRead = resolve
      })
      return {
        data: Buffer.from('secret-bytes'),
        version,
        commitMessage: null,
        createdAt: new Date('2026-12-01T10:00:00.000Z')
      }
    }
    const pendingWatch = h.protocol.onStateless({
      payload: JSON.stringify({ msg: 'history', type: WATCH_TYPE, version: 99 }),
      connection: evictConn,
      document: doc
    })
    h.evictedConns.add(evictConn)
    releaseRead()
    await pendingWatch
    expect(evictConn.sent).toEqual([
      {
        msg: 'history.response',
        type: WATCH_TYPE,
        version: 99,
        response: null,
        error: HISTORY_FAILED,
        reason: 'unauthorized'
      }
    ])
  })
})

describe('history.section', () => {
  test('dispatches all 3 modes, enforces signed-in/anon timeline cooldowns, and guards post-await eviction', async () => {
    let releaseTimeline!: () => void
    let blockTimeline = false
    const seenModes: string[] = []

    const h = makeHarness({
      sectionReader: {
        handle: async (req): Promise<HistorySectionReply> => {
          seenModes.push(req.mode)
          if (req.mode === 'changed-toc') {
            return { mode: 'changed-toc', changedTocIds: ['h1'], anchorVersion: 1, headVersion: 2 }
          }
          if (req.mode === 'heading-status') {
            return {
              mode: 'heading-status',
              tocId: req.tocId ?? '',
              status: 'changed',
              changedAt: '2026-12-01T10:00:00.000Z'
            }
          }
          if (blockTimeline) {
            await new Promise<void>((resolve) => {
              releaseTimeline = resolve
            })
          }
          return {
            mode: 'section-timeline',
            tocId: req.tocId ?? '',
            headVersion: 5,
            entries: [],
            hasMoreOlder: false,
            nextBeforeVersion: null,
            coverage: 'complete',
            oldestTrackedVersion: 1,
            profiles: {}
          }
        }
      }
    })

    const signedIn = makeConnection({ user: { sub: 'u-1' }, arrivedAt: h.getNow() })
    const doc = makeDocument()

    // 1. changed-toc via `msg: 'history.section'`
    await h.protocol.onStateless({
      payload: JSON.stringify({
        msg: SECTION_TYPE,
        mode: 'changed-toc',
        since: '2026-12-01T00:00:00.000Z'
      }),
      connection: signedIn,
      document: doc
    })
    expect(signedIn.sent[0]).toMatchObject({
      msg: 'history.response',
      type: SECTION_TYPE,
      mode: 'changed-toc',
      changedTocIds: ['h1']
    })

    // 2. heading-status via legacy wrapper `msg: 'history', type: 'history.section'`
    await h.protocol.onStateless({
      payload: JSON.stringify({
        msg: 'history',
        type: SECTION_TYPE,
        mode: 'heading-status',
        tocId: 'h1',
        since: '2026-12-01T00:00:00.000Z'
      }),
      connection: signedIn,
      document: doc
    })
    expect(signedIn.sent[1]).toMatchObject({
      mode: 'heading-status',
      tocId: 'h1',
      status: 'changed'
    })

    // 3. section-timeline + 500 ms signed-in cooldown -> degradedTimelineReply (no history_failed)
    await h.protocol.onStateless({
      payload: JSON.stringify({
        msg: SECTION_TYPE,
        mode: 'section-timeline',
        tocId: 'h1',
        beforeVersion: 4
      }),
      connection: signedIn,
      document: doc
    })
    expect(signedIn.sent[2]).toMatchObject({
      mode: 'section-timeline',
      tocId: 'h1',
      beforeVersion: 4,
      headVersion: 5
    })
    expect(signedIn.sent[2]?.degraded).toBeUndefined()

    h.advanceNow(SECTION_TIMELINE_COOLDOWN_SIGNED_IN_MS - 1)
    await h.protocol.onStateless({
      payload: JSON.stringify({
        msg: SECTION_TYPE,
        mode: 'section-timeline',
        tocId: 'h1',
        beforeVersion: 4
      }),
      connection: signedIn,
      document: doc
    })
    expect(signedIn.sent[3]).toMatchObject({
      mode: 'section-timeline',
      tocId: 'h1',
      beforeVersion: 4,
      degraded: true
    })
    expect(signedIn.sent[3]?.error).toBeUndefined()

    // Anonymous 1500 ms cooldown
    const anon = makeConnection()
    await h.protocol.onStateless({
      payload: JSON.stringify({ msg: SECTION_TYPE, mode: 'section-timeline', tocId: 'h1' }),
      connection: anon,
      document: doc
    })
    expect(anon.sent[0]?.degraded).toBeUndefined()

    h.advanceNow(SECTION_TIMELINE_COOLDOWN_ANON_MS - 1)
    await h.protocol.onStateless({
      payload: JSON.stringify({ msg: SECTION_TYPE, mode: 'section-timeline', tocId: 'h1' }),
      connection: anon,
      document: doc
    })
    expect(anon.sent[1]?.degraded).toBe(true)

    // Post-await eviction refuses with unauthorized and echoed fields
    h.advanceNow(SECTION_TIMELINE_COOLDOWN_SIGNED_IN_MS)
    blockTimeline = true
    const pending = h.protocol.onStateless({
      payload: JSON.stringify({
        msg: SECTION_TYPE,
        mode: 'section-timeline',
        tocId: 'h1',
        beforeVersion: 3
      }),
      connection: signedIn,
      document: doc
    })
    h.evictedConns.add(signedIn)
    releaseTimeline()
    await pending
    expect(signedIn.sent[4]).toEqual({
      msg: 'history.response',
      type: SECTION_TYPE,
      documentId: DOC_ID,
      mode: 'section-timeline',
      tocId: 'h1',
      beforeVersion: 3,
      response: null,
      error: HISTORY_FAILED,
      reason: 'unauthorized'
    })
    expect(seenModes).toEqual([
      'changed-toc',
      'heading-status',
      'section-timeline',
      'section-timeline',
      'section-timeline'
    ])
  })
})

describe('history.revert', () => {
  test('enforces non-anon actor, readOnly/effectiveRole >= edit, version validation, cooldown, and post-await eviction', async () => {
    let cooldownCalls = 0
    let revertCalls = 0
    const h = makeHarness({
      revertCooldown: {
        coolingDown: async () => {
          cooldownCalls += 1
          return false
        }
      },
      revertVersion: async () => {
        revertCalls += 1
        return { status: 'reverted', restoredFrom: 2, backupVersion: 9 }
      }
    })
    const doc = makeDocument()

    // 1. No user -> unauthorized
    const noUser = makeConnection()
    await h.protocol.onStateless({
      payload: JSON.stringify({ msg: 'history', type: REVERT_TYPE, version: 2 }),
      connection: noUser,
      document: doc
    })
    expect(noUser.sent[0]).toEqual({
      msg: 'history.response',
      type: REVERT_TYPE,
      response: null,
      error: HISTORY_FAILED,
      reason: 'unauthorized'
    })

    // 2. Anonymous user -> unauthorized
    const anonUser = makeConnection({ user: { sub: 'anon-1', is_anonymous: true } })
    await h.protocol.onStateless({
      payload: JSON.stringify({ msg: 'history', type: REVERT_TYPE, version: 2 }),
      connection: anonUser,
      document: doc
    })
    expect(anonUser.sent[0]).toMatchObject({ error: HISTORY_FAILED, reason: 'unauthorized' })

    // 3. readOnly connection -> read-only
    const readOnlyConn = makeConnection({
      readOnly: true,
      user: { sub: 'u-1' },
      effectiveRole: 'edit'
    })
    await h.protocol.onStateless({
      payload: JSON.stringify({ msg: 'history', type: REVERT_TYPE, version: 2 }),
      connection: readOnlyConn,
      document: doc
    })
    expect(readOnlyConn.sent[0]).toMatchObject({ error: HISTORY_FAILED, reason: 'read-only' })

    // 4. effectiveRole below edit ('comment') even with readOnly: false -> read-only
    const commentConn = makeConnection({
      readOnly: false,
      user: { sub: 'u-1' },
      effectiveRole: 'comment'
    })
    await h.protocol.onStateless({
      payload: JSON.stringify({ msg: 'history', type: REVERT_TYPE, version: 2 }),
      connection: commentConn,
      document: doc
    })
    expect(commentConn.sent[0]).toMatchObject({ error: HISTORY_FAILED, reason: 'read-only' })

    // 5. Invalid version -> not-found BEFORE burning cooldown
    const editor = makeConnection({
      readOnly: false,
      user: { sub: 'u-1' },
      effectiveRole: 'edit'
    })
    await h.protocol.onStateless({
      payload: JSON.stringify({ msg: 'history', type: REVERT_TYPE, version: 0 }),
      connection: editor,
      document: doc
    })
    expect(editor.sent[0]).toMatchObject({ error: HISTORY_FAILED, reason: 'not-found' })
    expect(cooldownCalls).toBe(0)
    expect(revertCalls).toBe(0)

    // 6. Valid editor revert succeeds
    await h.protocol.onStateless({
      payload: JSON.stringify({ msg: 'history', type: REVERT_TYPE, version: 2 }),
      connection: editor,
      document: doc
    })
    expect(cooldownCalls).toBe(1)
    expect(revertCalls).toBe(1)
    expect(editor.sent[1]).toEqual({
      msg: 'history.response',
      type: REVERT_TYPE,
      response: { restoredFrom: 2, backupVersion: 9 }
    })
  })

  test('enforces cooldown refusal, post-await eviction on both awaits, and exact wire error envelopes', async () => {
    // 1. Cooldown active -> rate-limited, revertVersion never called
    let revertCalled = false
    const rateLimited = makeHarness({
      revertCooldown: { coolingDown: async () => true },
      revertVersion: async () => {
        revertCalled = true
        return { status: 'reverted', restoredFrom: 1, backupVersion: 2 }
      }
    })
    const conn1 = makeConnection({ user: { sub: 'u-1' }, effectiveRole: 'owner' })
    await rateLimited.protocol.onStateless({
      payload: JSON.stringify({ msg: 'history', type: REVERT_TYPE, version: 1 }),
      connection: conn1,
      document: makeDocument()
    })
    expect(revertCalled).toBe(false)
    expect(conn1.sent[0]).toEqual({
      msg: 'history.response',
      type: REVERT_TYPE,
      response: null,
      error: HISTORY_FAILED,
      reason: 'rate-limited'
    })

    // 2. Evicted mid-cooldown await -> unauthorized, revertVersion never called
    let releaseCooldown!: () => void
    let calledAfterCooldownEvict = false
    const evictCooldown = makeHarness({
      revertCooldown: {
        coolingDown: async () => {
          await new Promise<void>((r) => {
            releaseCooldown = r
          })
          return false
        }
      },
      revertVersion: async () => {
        calledAfterCooldownEvict = true
        return { status: 'reverted', restoredFrom: 1, backupVersion: 2 }
      }
    })
    const conn2 = makeConnection({ user: { sub: 'u-1' }, effectiveRole: 'owner' })
    const p1 = evictCooldown.protocol.onStateless({
      payload: JSON.stringify({ msg: 'history', type: REVERT_TYPE, version: 1 }),
      connection: conn2,
      document: makeDocument()
    })
    evictCooldown.evictedConns.add(conn2)
    releaseCooldown()
    await p1
    expect(calledAfterCooldownEvict).toBe(false)
    expect(conn2.sent[0]).toMatchObject({ error: HISTORY_FAILED, reason: 'unauthorized' })

    // 3. Evicted mid-revertVersion await -> unauthorized, never sends success confirmation
    let releaseRevert!: () => void
    const evictRevert = makeHarness({
      revertVersion: async () => {
        await new Promise<void>((r) => {
          releaseRevert = r
        })
        return { status: 'reverted', restoredFrom: 1, backupVersion: 2 }
      }
    })
    const conn3 = makeConnection({ user: { sub: 'u-1' }, effectiveRole: 'owner' })
    const p2 = evictRevert.protocol.onStateless({
      payload: JSON.stringify({ msg: 'history', type: REVERT_TYPE, version: 1 }),
      connection: conn3,
      document: makeDocument()
    })
    // Yield a microtask so revertCooldown resolves and revertVersion is in flight.
    await Promise.resolve()
    evictRevert.evictedConns.add(conn3)
    releaseRevert()
    await p2
    expect(conn3.sent[0]).toMatchObject({ error: HISTORY_FAILED, reason: 'unauthorized' })

    // 4. Non-reverted outcomes & unexpected throw map to exact error envelopes
    const outcomeCases: Array<{ outcome: RevertOutcome; expectedReason: string }> = [
      { outcome: { status: 'not-found' }, expectedReason: 'not-found' },
      { outcome: { status: 'draft-document' }, expectedReason: 'draft-document' },
      { outcome: { status: 'invalid-content', detail: 'bad' }, expectedReason: 'invalid-content' },
      { outcome: { status: 'busy' }, expectedReason: 'rate-limited' },
      { outcome: { status: 'backup-failed' }, expectedReason: 'persist-failed' }
    ]
    for (const c of outcomeCases) {
      const h = makeHarness({ revertVersion: async () => c.outcome })
      const conn = makeConnection({ user: { sub: 'u-1' }, effectiveRole: 'edit' })
      await h.protocol.onStateless({
        payload: JSON.stringify({ msg: 'history', type: REVERT_TYPE, version: 2 }),
        connection: conn,
        document: makeDocument()
      })
      expect(conn.sent[0]).toEqual({
        msg: 'history.response',
        type: REVERT_TYPE,
        response: null,
        error: HISTORY_FAILED,
        reason: c.expectedReason
      })
    }

    const throwing = makeHarness({
      revertVersion: async () => {
        throw new Error('boom')
      }
    })
    const connThrow = makeConnection({ user: { sub: 'u-1' }, effectiveRole: 'edit' })
    await throwing.protocol.onStateless({
      payload: JSON.stringify({ msg: 'history', type: REVERT_TYPE, version: 2 }),
      connection: connThrow,
      document: makeDocument()
    })
    expect(throwing.capturedErrors).toHaveLength(1)
    expect(connThrow.sent[0]).toEqual({
      msg: 'history.response',
      type: REVERT_TYPE,
      response: null,
      error: HISTORY_FAILED,
      reason: 'persist-failed'
    })
  })
})

describe('history stateless bounded echo and log safety', () => {
  test('caps oversized type at 64 chars, drops oversized since and invalid versions, truncates clientDocumentId, and never logs raw parsedPayload', async () => {
    const warnLogs: Array<{ fields: Record<string, unknown>; msg: string }> = []
    const h = makeHarness({
      logger: {
        debug: () => {},
        info: () => {},
        warn: ((fields: unknown, msg?: string) => {
          warnLogs.push({
            fields: (fields && typeof fields === 'object' ? fields : {}) as Record<string, unknown>,
            msg: msg ?? ''
          })
        }) as WsRoomProtocolPorts['logger']['warn'],
        error: () => {}
      }
    })
    const conn = makeConnection()
    const doc = makeDocument()

    // 1. Oversized type + oversized since + invalid version/beforeVersion on unknown history type
    const hugeType = `history.custom.${'t'.repeat(500)}`
    const hugeSince = 's'.repeat(500)
    await h.protocol.onStateless({
      payload: JSON.stringify({
        msg: 'history',
        type: hugeType,
        since: hugeSince,
        version: -99,
        beforeVersion: 1.5
      }),
      connection: conn,
      document: doc
    })
    expect(conn.sent[0]).toEqual({
      msg: 'history.response',
      type: hugeType.slice(0, 64),
      response: null,
      error: HISTORY_FAILED
    })
    expect('since' in conn.sent[0]!).toBe(false)
    expect('version' in conn.sent[0]!).toBe(false)
    expect('beforeVersion' in conn.sent[0]!).toBe(false)

    // 2. Missing type with huge blob must NOT log parsedPayload
    await h.protocol.onStateless({
      payload: JSON.stringify({
        msg: 'history',
        blob: 'B'.repeat(4096)
      }),
      connection: conn,
      document: doc
    })
    expect(warnLogs).toHaveLength(1)
    expect(warnLogs[0]?.fields).toEqual({ hasRoomName: true, type: undefined })
    expect('parsedPayload' in warnLogs[0]!.fields).toBe(false)

    // 3. Missing room name with oversized type logs only bounded type (no parsedPayload)
    await h.protocol.onStateless({
      payload: JSON.stringify({
        msg: 'history',
        type: hugeType,
        blob: 'C'.repeat(4096)
      }),
      connection: conn,
      document: makeDocument('')
    })
    expect(warnLogs).toHaveLength(2)
    expect(warnLogs[1]?.fields).toEqual({ hasRoomName: false, type: hugeType.slice(0, 64) })
    expect('parsedPayload' in warnLogs[1]!.fields).toBe(false)

    // 4. Mismatched oversized documentId is truncated to 64 chars in warn logs
    const hugeDocId = 'd'.repeat(300)
    await h.protocol.onStateless({
      payload: JSON.stringify({
        msg: 'history',
        type: LIST_TYPE,
        documentId: hugeDocId
      }),
      connection: conn,
      document: doc
    })
    expect(warnLogs).toHaveLength(3)
    expect(warnLogs[2]?.fields).toEqual({
      clientDocumentId: hugeDocId.slice(0, 64),
      canonicalId: DOC_ID
    })
  })
})
