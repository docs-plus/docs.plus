import { describe, expect, test } from 'bun:test'
import type { SupabaseClient } from '@supabase/supabase-js'
import { randomUUID } from 'crypto'
import { Hono, type MiddlewareHandler } from 'hono'
import type { Logger } from 'pino'

import { createMockPrisma, TestServer } from '../../../../../tests/helpers/test-server'
import type { AgentAccessPolicy, DocumentRole, GeneralAccess } from '../../../../lib/documentAccess'
import type { DocumentInviteEmailRequest } from '../../../../types/email.types'
import type { RedisClient } from '../../../../types/redis.types'
import {
  signEmailInviteToken,
  signInviteLinkToken,
  verifyEmailInviteToken,
  verifyInviteLinkToken
} from '../../domain/inviteTokens'
import * as documentSharing from '../../index'
import { defaultLookupUsersByEmail } from '../../infra/sharingStore'
import {
  type ConsumeInviteRateLimit,
  type EmailInviteItemResult,
  type InitDeps,
  type InviteRateLimitBucket,
  MAX_PENDING_EMAIL_INVITES,
  type MatchedEmailUser
} from '../../types'

const DOC_ID = 'DocInvites123456789'
const OWNER_ID = '11111111-1111-4111-8111-111111111111'
const FULL_ID = '22222222-2222-4222-8222-222222222222'
const EDIT_ID = '33333333-3333-4333-8333-333333333333'
const TARGET_ID = '44444444-4444-4444-8444-444444444444'
const EXISTING_USER_ID = '55555555-5555-4555-8555-555555555555'

const SECRET = 'integration-test-invite-secret-32chars'
const APP_URL = 'https://docs.plus'

const stubLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
  child: () => stubLogger
} as unknown as Logger

interface StoredLink {
  id: string
  documentId: string
  role: DocumentRole
  createdBy: string
  createdAt: Date
  expiresAt: Date
  revokedAt: Date | null
  useCount: number
}

interface StoredEmailInvite {
  id: string
  documentId: string
  email: string
  role: DocumentRole
  invitedBy: string
  note: string | null
  expiresAt: Date
  acceptedAt: Date | null
  acceptedByUserId: string | null
  revokedAt: Date | null
  createdAt: Date
}

interface StoredGrant {
  documentId: string
  userId: string
  role: DocumentRole
  grantedBy: string
  inviteLinkId: string | null
  emailInviteId: string | null
  revokedAt: Date | null
  expiresAt: Date | null
  createdAt: Date
  updatedAt: Date
}

interface HarnessOptions {
  callerId?: string | null
  callerEmail?: string | null
  isAnonymous?: boolean
  ownerId?: string | null
  generalAccess?: GeneralAccess
  agentAccessPolicy?: AgentAccessPolicy
  deletedAt?: Date | null
  purged?: boolean
  inviteLinkSecret?: string
  redis?: InitDeps['redis']
  consumeRateLimit?: ConsumeInviteRateLimit
  grants?: Array<{ userId: string; role: DocumentRole; revokedAt?: Date | null }>
  links?: StoredLink[]
  emailInvites?: StoredEmailInvite[]
  matchedUsers?: MatchedEmailUser[]
  suppressedEmails?: string[]
  invalidEmails?: string[]
  onValidateEmails?: (emails: readonly string[]) => Promise<void> | void
  onCheckSuppressed?: (
    emails: readonly string[],
    matchedUsers: ReadonlyMap<string, MatchedEmailUser>
  ) => Promise<void> | void
  failEnqueueEmailFor?: (request: DocumentInviteEmailRequest) => boolean
  now?: Date
}

function createInviteHarness(options: HarnessOptions = {}) {
  let currentNow = options.now ?? new Date('2026-12-07T12:00:00.000Z')
  let caller = {
    id: options.callerId === undefined ? OWNER_ID : options.callerId,
    email: options.callerEmail === undefined ? 'owner@example.com' : options.callerEmail,
    isAnonymous: options.isAnonymous ?? false
  }

  const doc = {
    documentId: DOC_ID,
    slug: 'launch-spec',
    title: 'Launch Spec',
    ownerId: options.ownerId === undefined ? OWNER_ID : options.ownerId,
    generalAccess: options.generalAccess ?? ('invite' as GeneralAccess),
    agentAccessPolicy: options.agentAccessPolicy ?? ('owner_only' as AgentAccessPolicy),
    isPrivate: (options.generalAccess ?? 'invite') === 'invite',
    readOnly: options.generalAccess === 'comment' || options.generalAccess === 'view',
    deletedAt: options.deletedAt ?? null
  }
  let purged = options.purged ?? false

  const grants = new Map<string, StoredGrant>()
  for (const g of options.grants ?? []) {
    grants.set(g.userId, {
      documentId: DOC_ID,
      userId: g.userId,
      role: g.role,
      grantedBy: OWNER_ID,
      inviteLinkId: null,
      emailInviteId: null,
      revokedAt: g.revokedAt ?? null,
      expiresAt: null,
      createdAt: currentNow,
      updatedAt: currentNow
    })
  }

  const links = new Map<string, StoredLink>()
  for (const l of options.links ?? []) links.set(l.id, { ...l })

  const emailInvites = new Map<string, StoredEmailInvite>()
  for (const e of options.emailInvites ?? []) emailInvites.set(e.id, { ...e })

  const queuedEmails: Array<{ request: DocumentInviteEmailRequest; jobId?: string }> = []
  const mirrorUpserts: Array<{ documentId: string; userId: string; role: DocumentRole }> = []
  const lockCalls: Array<{ inTx: boolean; values: unknown[] }> = []
  const buckets = new Map<string, number>()

  const defaultRateLimiter: ConsumeInviteRateLimit = async (
    bucket: InviteRateLimitBucket,
    key: string,
    points = 1
  ) => {
    const limits: Record<InviteRateLimitBucket, number> = {
      linkReset: 10,
      preview: 30,
      redeem: 10,
      emailInvite: 30,
      emailResend: 1
    }
    const mapKey = `${bucket}:${key}`
    const used = buckets.get(mapKey) ?? 0
    if (used + points > limits[bucket]) {
      return { kind: 'limited', retryAfter: 60 }
    }
    buckets.set(mapKey, used + points)
    return { kind: 'allowed' }
  }

  const prisma = createMockPrisma() as any
  let txDepth = 0
  const baseTransaction = prisma.$transaction
  prisma.$transaction = async (arg: any) => {
    txDepth += 1
    try {
      return await baseTransaction(arg)
    } finally {
      txDepth -= 1
    }
  }
  prisma.$executeRaw = async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    lockCalls.push({ inTx: txDepth > 0, values })
    return 0
  }
  prisma.documentMetadata.findUnique = async (arg: { where: { documentId?: string } }) =>
    arg.where.documentId && arg.where.documentId !== DOC_ID ? null : { ...doc }
  prisma.documentMetadata.update = async (arg: { data: Record<string, unknown> }) => {
    Object.assign(doc, arg.data)
    return { ...doc }
  }
  prisma.documentPurgeTombstone.findUnique = async () => (purged ? { documentId: DOC_ID } : null)

  prisma.documentGrant = {
    findUnique: async (arg: { where: { documentId_userId: { userId: string } } }) =>
      grants.get(arg.where.documentId_userId.userId) ?? null,
    findMany: async () =>
      [...grants.values()].filter(
        (g) => g.revokedAt == null && (g.expiresAt == null || g.expiresAt > currentNow)
      ),
    count: async () =>
      [...grants.values()].filter(
        (g) => g.revokedAt == null && (g.expiresAt == null || g.expiresAt > currentNow)
      ).length,
    upsert: async (arg: {
      where: { documentId_userId: { userId: string } }
      create: any
      update: any
    }) => {
      const existing = grants.get(arg.where.documentId_userId.userId)
      const next: StoredGrant = existing
        ? { ...existing, ...arg.update, updatedAt: currentNow }
        : {
            documentId: DOC_ID,
            userId: arg.create.userId,
            role: arg.create.role,
            grantedBy: arg.create.grantedBy,
            inviteLinkId: arg.create.inviteLinkId ?? null,
            emailInviteId: arg.create.emailInviteId ?? null,
            revokedAt: null,
            expiresAt: null,
            createdAt: currentNow,
            updatedAt: currentNow
          }
      grants.set(next.userId, next)
      return next
    }
  }

  prisma.documentInviteLink = {
    findUnique: async (arg: { where: { id: string } }) => {
      const row = links.get(arg.where.id)
      return row ? { ...row, metadata: { ...doc } } : null
    },
    findFirst: async (arg: { where: Record<string, any> }) => {
      const match = [...links.values()].find((l) => {
        if (arg.where.documentId && l.documentId !== arg.where.documentId) return false
        if (arg.where.role && l.role !== arg.where.role) return false
        if (arg.where.revokedAt === null && l.revokedAt !== null) return false
        if (arg.where.expiresAt?.gt && !(l.expiresAt > arg.where.expiresAt.gt)) return false
        return true
      })
      return match ? { ...match } : null
    },
    findMany: async (arg: { where: Record<string, any> }) =>
      [...links.values()]
        .filter((l) => {
          if (arg.where.documentId && l.documentId !== arg.where.documentId) return false
          if (arg.where.revokedAt === null && l.revokedAt !== null) return false
          if (arg.where.expiresAt?.gt && !(l.expiresAt > arg.where.expiresAt.gt)) return false
          return true
        })
        .map((l) => ({ ...l })),
    create: async (arg: { data: any }) => {
      const row: StoredLink = {
        id: randomUUID(),
        documentId: arg.data.documentId,
        role: arg.data.role,
        createdBy: arg.data.createdBy,
        createdAt: arg.data.createdAt ?? currentNow,
        expiresAt: arg.data.expiresAt,
        revokedAt: null,
        useCount: 0
      }
      links.set(row.id, row)
      return { ...row }
    },
    update: async (arg: { where: { id: string }; data: any }) => {
      const row = links.get(arg.where.id)!
      if (arg.data.useCount?.increment) {
        row.useCount += arg.data.useCount.increment
      } else {
        Object.assign(row, arg.data)
      }
      return { ...row }
    },
    updateMany: async (arg: { where: Record<string, any>; data: any }) => {
      let count = 0
      for (const row of links.values()) {
        if (arg.where.documentId && row.documentId !== arg.where.documentId) continue
        if (arg.where.role && row.role !== arg.where.role) continue
        if (arg.where.revokedAt === null && row.revokedAt !== null) continue
        Object.assign(row, arg.data)
        count += 1
      }
      return { count }
    }
  }

  prisma.documentEmailInvite = {
    findUnique: async (arg: { where: { id: string } }) => {
      const row = emailInvites.get(arg.where.id)
      return row ? { ...row, metadata: { ...doc } } : null
    },
    findFirst: async (arg: { where: Record<string, any> }) => {
      const match = [...emailInvites.values()].find((e) => {
        if (arg.where.id && e.id !== arg.where.id) return false
        if (arg.where.documentId && e.documentId !== arg.where.documentId) return false
        if (arg.where.email && e.email !== arg.where.email) return false
        if (arg.where.acceptedAt === null && e.acceptedAt !== null) return false
        if (arg.where.revokedAt === null && e.revokedAt !== null) return false
        if (arg.where.expiresAt?.gt && !(e.expiresAt > arg.where.expiresAt.gt)) return false
        return true
      })
      return match ? { ...match } : null
    },
    findMany: async (arg: { where: Record<string, any> }) =>
      [...emailInvites.values()]
        .filter((e) => {
          if (arg.where.documentId && e.documentId !== arg.where.documentId) return false
          if (arg.where.acceptedAt === null && e.acceptedAt !== null) return false
          if (arg.where.revokedAt === null && e.revokedAt !== null) return false
          if (arg.where.expiresAt?.gt && !(e.expiresAt > arg.where.expiresAt.gt)) return false
          return true
        })
        .map((e) => ({ ...e })),
    count: async (arg: { where: Record<string, any> }) =>
      [...emailInvites.values()].filter((e) => {
        if (arg.where.documentId && e.documentId !== arg.where.documentId) return false
        if (arg.where.acceptedAt === null && e.acceptedAt !== null) return false
        if (arg.where.revokedAt === null && e.revokedAt !== null) return false
        if (arg.where.expiresAt?.gt && !(e.expiresAt > arg.where.expiresAt.gt)) return false
        return true
      }).length,
    create: async (arg: { data: any }) => {
      const row: StoredEmailInvite = {
        id: randomUUID(),
        documentId: arg.data.documentId,
        email: arg.data.email,
        role: arg.data.role,
        invitedBy: arg.data.invitedBy,
        note: arg.data.note ?? null,
        expiresAt: arg.data.expiresAt,
        acceptedAt: null,
        acceptedByUserId: null,
        revokedAt: null,
        createdAt: arg.data.createdAt ?? currentNow
      }
      emailInvites.set(row.id, row)
      return { ...row }
    },
    update: async (arg: { where: { id: string }; data: any }) => {
      const row = emailInvites.get(arg.where.id)!
      Object.assign(row, arg.data)
      return { ...row }
    },
    updateMany: async (arg: { where: Record<string, any>; data: any }) => {
      let count = 0
      for (const row of emailInvites.values()) {
        if (arg.where.documentId && row.documentId !== arg.where.documentId) continue
        if (arg.where.email && row.email !== arg.where.email) continue
        if (arg.where.acceptedAt === null && row.acceptedAt !== null) continue
        if (arg.where.revokedAt === null && row.revokedAt !== null) continue
        Object.assign(row, arg.data)
        count += 1
      }
      return { count }
    }
  }

  const requireAuth: MiddlewareHandler = async (c, next) => {
    if (!caller.id) {
      return c.json(
        { success: false, error: { code: 'UNAUTHORIZED', message: 'Authentication required' } },
        401
      )
    }
    c.set('user', {
      sub: caller.id,
      email: caller.email ?? undefined,
      is_anonymous: caller.isAnonymous
    })
    c.set('userId', caller.id)
    await next()
  }

  const optionalAuth: MiddlewareHandler = async (c, next) => {
    if (caller.id) {
      c.set('user', {
        sub: caller.id,
        email: caller.email ?? undefined,
        is_anonymous: caller.isAnonymous
      })
      c.set('userId', caller.id)
    }
    await next()
  }

  const matchedMap = new Map<string, MatchedEmailUser>()
  for (const user of options.matchedUsers ?? []) {
    matchedMap.set(user.email.toLowerCase(), user)
  }
  const suppressedSet = new Set((options.suppressedEmails ?? []).map((e) => e.toLowerCase()))
  const invalidSet = new Set((options.invalidEmails ?? []).map((e) => e.toLowerCase()))

  const app = new Hono()
  const initDeps: InitDeps = {
    prisma,
    logger: stubLogger,
    requireUser: requireAuth,
    optionalUser: optionalAuth,
    inviteLinkSecret: options.inviteLinkSecret === undefined ? SECRET : options.inviteLinkSecret,
    appUrl: APP_URL,
    redis: options.redis,
    consumeRateLimit:
      options.consumeRateLimit ?? (options.redis === undefined ? defaultRateLimiter : undefined),
    directory: {
      getProfiles: async (ids) =>
        ids.map((id) => ({
          id,
          username: id === OWNER_ID ? 'alice' : 'member',
          full_name: id === OWNER_ID ? 'Alice Owner' : 'Member User',
          display_name: id === OWNER_ID ? 'Alice Owner' : 'Member User',
          avatar_url: null,
          avatar_updated_at: null
        })),
      getWorkspaceMembers: async () => [],
      getUserEmails: async () => new Map(),
      lookupUsersByEmail: async (emails) => {
        const out = new Map<string, MatchedEmailUser>()
        for (const email of emails) {
          const hit = matchedMap.get(email.toLowerCase())
          if (hit) out.set(email.toLowerCase(), hit)
        }
        return out
      },
      getSuppressedEmails: async (emails, matchedUsers) => {
        await options.onCheckSuppressed?.(emails, matchedUsers)
        const out = new Set<string>()
        for (const email of emails) {
          const lower = email.toLowerCase()
          const matched = matchedUsers.get(lower)
          if (suppressedSet.has(lower) && !matched?.emailReenabledAt) out.add(lower)
        }
        return out
      }
    },
    validateEmails: async (emails) => {
      await options.onValidateEmails?.(emails)
      const out = new Map<string, boolean>()
      for (const email of emails) {
        out.set(email, !invalidSet.has(email.toLowerCase()))
      }
      return out
    },
    enqueueInviteEmail: async (request, jobId) => {
      if (options.failEnqueueEmailFor?.(request)) {
        throw new Error('redis queue unavailable')
      }
      queuedEmails.push({ request, jobId })
    },
    mirror: {
      upsertGrant: async (arg) => {
        mirrorUpserts.push({ documentId: arg.documentId, userId: arg.userId, role: arg.role })
      },
      deleteGrant: async () => {},
      writeDocumentAccess: async () => {},
      syncGrants: async () => {}
    },
    publishAccessEvent: async () => ({ delivered: true }),
    now: () => currentNow
  }

  app.route('/api/documents', documentSharing.init(initDeps).router)

  return {
    server: new TestServer(app),
    doc,
    grants,
    links,
    emailInvites,
    queuedEmails,
    mirrorUpserts,
    lockCalls,
    setCaller: (next: { id: string | null; email?: string | null; isAnonymous?: boolean }) => {
      caller = {
        id: next.id,
        email: next.email ?? null,
        isAnonymous: next.isAnonymous ?? false
      }
    },
    setNow: (next: Date) => {
      currentNow = next
    },
    setPurged: (next: boolean) => {
      purged = next
    }
  }
}

describe('document-sharing invite links, email invites, rate limits & settings', () => {
  test('creates, patches expiry, resets role-scoped invite links, and guards people visibility', async () => {
    const h = createInviteHarness({
      generalAccess: 'view',
      grants: [
        { userId: FULL_ID, role: 'full' },
        { userId: EDIT_ID, role: 'edit' }
      ]
    })

    // Role at or below generalAccess floor (`view`) is rejected; `full` is rejected by schema.
    const lowRes = await h.server.post(`/api/documents/${DOC_ID}/invite-links`, { role: 'view' })
    expect(lowRes.status).toBe(400)
    const fullRes = await h.server.post(`/api/documents/${DOC_ID}/invite-links`, { role: 'full' })
    expect(fullRes.status).toBe(400)

    const createRes = await h.server.post(`/api/documents/${DOC_ID}/invite-links`, {
      role: 'edit',
      expiryDays: 7
    })
    expect(createRes.status).toBe(200)
    const created = (await createRes.json()).data
    expect(created.role).toBe('edit')
    expect(created.useCount).toBe(0)
    expect(created.url).toStartWith(`${APP_URL}/invite#dpi_`)
    const token1 = created.url.split('#')[1]
    expect(verifyInviteLinkToken(token1, SECRET)).toBe(created.id)

    const patchRes = await h.server.patch(`/api/documents/${DOC_ID}/invite-links/edit`, {
      expiryDays: 30
    })
    expect(patchRes.status).toBe(200)
    const patched = (await patchRes.json()).data
    expect(patched.id).toBe(created.id)
    expect(Date.parse(patched.expiresAt)).toBeGreaterThan(Date.parse(created.expiresAt))

    // People exposes inviteLinks & pendingEmailInvites only to Owner and Full access.
    h.setCaller({ id: FULL_ID, email: 'full@example.com' })
    const fullPeople = (await (await h.server.get(`/api/documents/${DOC_ID}/people`)).json()).data
    expect(fullPeople.inviteLinks).toHaveLength(1)
    expect(fullPeople.pendingEmailInvites).toEqual([])
    expect(fullPeople.agentAccessPolicy).toBe('owner_only')

    h.setCaller({ id: EDIT_ID, email: 'edit@example.com' })
    const editPeople = (await (await h.server.get(`/api/documents/${DOC_ID}/people`)).json()).data
    expect(editPeople.inviteLinks).toBeUndefined()
    expect(editPeople.pendingEmailInvites).toBeUndefined()
    expect(editPeople.agentAccessPolicy).toBe('owner_only')

    // Reset revokes old link and mints a new id; 11th reset in an hour hits 429.
    h.setCaller({ id: OWNER_ID, email: 'owner@example.com' })
    const resetRes = await h.server.post(`/api/documents/${DOC_ID}/invite-links/edit/reset`, {})
    expect(resetRes.status).toBe(200)
    const resetData = (await resetRes.json()).data
    expect(resetData.id).not.toBe(created.id)
    expect(h.links.get(created.id)?.revokedAt).not.toBeNull()

    for (let i = 0; i < 9; i++) {
      expect(
        (await h.server.post(`/api/documents/${DOC_ID}/invite-links/edit/reset`, {})).status
      ).toBe(200)
    }
    const limited = await h.server.post(`/api/documents/${DOC_ID}/invite-links/edit/reset`, {})
    expect(limited.status).toBe(429)
  })

  test('preview returns uniform 404 with no-store on invalid/expired/revoked/trashed tokens', async () => {
    const linkId = randomUUID()
    const expiredId = randomUUID()
    const revokedId = randomUUID()
    const now = new Date('2026-12-07T12:00:00.000Z')

    const h = createInviteHarness({
      callerId: null,
      now,
      links: [
        {
          id: linkId,
          documentId: DOC_ID,
          role: 'comment',
          createdBy: OWNER_ID,
          createdAt: now,
          expiresAt: new Date(now.getTime() + 86_400_000),
          revokedAt: null,
          useCount: 0
        },
        {
          id: expiredId,
          documentId: DOC_ID,
          role: 'view',
          createdBy: OWNER_ID,
          createdAt: now,
          expiresAt: new Date(now.getTime() - 1000),
          revokedAt: null,
          useCount: 0
        },
        {
          id: revokedId,
          documentId: DOC_ID,
          role: 'edit',
          createdBy: OWNER_ID,
          createdAt: now,
          expiresAt: new Date(now.getTime() + 86_400_000),
          revokedAt: now,
          useCount: 0
        }
      ]
    })

    const validToken = signInviteLinkToken(linkId, SECRET)
    const okRes = await h.server.post('/api/documents/invites/preview', { token: validToken })
    expect(okRes.status).toBe(200)
    expect(okRes.headers.get('cache-control')).toBe('no-store')
    const okBody = (await okRes.json()).data
    expect(okBody).toMatchObject({
      kind: 'link',
      documentId: DOC_ID,
      slug: 'launch-spec',
      title: 'Launch Spec',
      role: 'comment',
      inviterName: 'Alice Owner'
    })

    const badTokens = [
      'dpi_forged.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      signInviteLinkToken(expiredId, SECRET),
      signInviteLinkToken(revokedId, SECRET),
      signEmailInviteToken(linkId, SECRET) // Cross-domain token rejected uniformly.
    ]
    for (const token of badTokens) {
      const res = await h.server.post('/api/documents/invites/preview', { token })
      expect(res.status).toBe(404)
      expect(res.headers.get('cache-control')).toBe('no-store')
    }

    h.doc.deletedAt = now
    const trashedRes = await h.server.post('/api/documents/invites/preview', { token: validToken })
    expect(trashedRes.status).toBe(404)
    expect(trashedRes.headers.get('cache-control')).toBe('no-store')
  })

  test('redeem enforces 410 on trashed/purged, old-link post-revoke block, and higher-role preservation', async () => {
    const t0 = new Date('2026-12-07T10:00:00.000Z')
    const tRevoke = new Date('2026-12-07T11:00:00.000Z')
    const tReset = new Date('2026-12-07T11:30:00.000Z')
    const tNow = new Date('2026-12-07T12:00:00.000Z')

    const oldLinkId = randomUUID()
    const freshLinkId = randomUUID()
    const viewLinkId = randomUUID()

    const h = createInviteHarness({
      callerId: TARGET_ID,
      callerEmail: 'target@example.com',
      now: tNow,
      grants: [{ userId: TARGET_ID, role: 'edit', revokedAt: tRevoke }],
      links: [
        {
          id: oldLinkId,
          documentId: DOC_ID,
          role: 'edit',
          createdBy: OWNER_ID,
          createdAt: t0,
          expiresAt: new Date(tNow.getTime() + 86_400_000),
          revokedAt: null,
          useCount: 0
        },
        {
          id: freshLinkId,
          documentId: DOC_ID,
          role: 'edit',
          createdBy: OWNER_ID,
          createdAt: tReset,
          expiresAt: new Date(tNow.getTime() + 86_400_000),
          revokedAt: null,
          useCount: 0
        },
        {
          id: viewLinkId,
          documentId: DOC_ID,
          role: 'view',
          createdBy: OWNER_ID,
          createdAt: tReset,
          expiresAt: new Date(tNow.getTime() + 86_400_000),
          revokedAt: null,
          useCount: 0
        }
      ]
    })

    // Old link minted before revocation cannot re-admit the removed user.
    const oldRes = await h.server.post('/api/documents/invites/redeem', {
      token: signInviteLinkToken(oldLinkId, SECRET)
    })
    expect(oldRes.status).toBe(404)

    // Fresh link minted after revocation succeeds and increments useCount.
    const freshRes = await h.server.post('/api/documents/invites/redeem', {
      token: signInviteLinkToken(freshLinkId, SECRET)
    })
    expect(freshRes.status).toBe(200)
    expect((await freshRes.json()).data).toMatchObject({
      status: 'granted',
      documentId: DOC_ID,
      role: 'edit'
    })
    expect(h.links.get(freshLinkId)?.useCount).toBe(1)

    // Lower-role link preserves higher existing role as already-granted.
    const lowerRes = await h.server.post('/api/documents/invites/redeem', {
      token: signInviteLinkToken(viewLinkId, SECRET)
    })
    expect(lowerRes.status).toBe(200)
    expect((await lowerRes.json()).data).toMatchObject({
      status: 'already-granted',
      role: 'edit'
    })
    expect(h.grants.get(TARGET_ID)?.role).toBe('edit')

    // Trashed document returns 410 DOCUMENT_UNAVAILABLE.
    h.doc.deletedAt = tNow
    const trashed = await h.server.post('/api/documents/invites/redeem', {
      token: signInviteLinkToken(freshLinkId, SECRET)
    })
    expect(trashed.status).toBe(410)
    expect((await trashed.json()).error.code).toBe('DOCUMENT_UNAVAILABLE')
  })

  test('enforces exact email match for full-access dpe_ invites while allowing confirmed mismatch for lower roles', async () => {
    const now = new Date('2026-12-07T12:00:00.000Z')
    const fullInviteId = randomUUID()
    const editInviteId = randomUUID()

    const h = createInviteHarness({
      callerId: TARGET_ID,
      callerEmail: 'personal@example.com',
      now,
      emailInvites: [
        {
          id: fullInviteId,
          documentId: DOC_ID,
          email: 'work@example.com',
          role: 'full',
          invitedBy: OWNER_ID,
          note: 'Admin handoff',
          expiresAt: new Date(now.getTime() + 86_400_000),
          acceptedAt: null,
          acceptedByUserId: null,
          revokedAt: null,
          createdAt: now
        },
        {
          id: editInviteId,
          documentId: DOC_ID,
          email: 'work@example.com',
          role: 'edit',
          invitedBy: OWNER_ID,
          note: null,
          expiresAt: new Date(now.getTime() + 86_400_000),
          acceptedAt: null,
          acceptedByUserId: null,
          revokedAt: null,
          createdAt: now
        }
      ]
    })

    const fullToken = signEmailInviteToken(fullInviteId, SECRET)
    const editToken = signEmailInviteToken(editInviteId, SECRET)

    const fullPreview = (
      await (await h.server.post('/api/documents/invites/preview', { token: fullToken })).json()
    ).data
    expect(fullPreview).toMatchObject({
      kind: 'email',
      role: 'full',
      emailMismatch: true,
      allowMismatchClaim: false
    })

    // Full-access mismatch MUST be forbidden even when confirmMismatch is true.
    const fullRedeem = await h.server.post('/api/documents/invites/redeem', {
      token: fullToken,
      confirmMismatch: true
    })
    expect(fullRedeem.status).toBe(403)
    expect((await fullRedeem.json()).error.code).toBe('EMAIL_MISMATCH_FORBIDDEN')
    expect(h.grants.has(TARGET_ID)).toBe(false)

    // Lower role returns email-mismatch challenge first, then succeeds with confirmMismatch: true.
    const challengeRes = await h.server.post('/api/documents/invites/redeem', { token: editToken })
    expect(challengeRes.status).toBe(200)
    expect((await challengeRes.json()).data).toMatchObject({
      status: 'email-mismatch',
      invitedEmail: 'work@example.com',
      currentEmail: 'personal@example.com',
      allowMismatchClaim: true
    })

    const confirmedRes = await h.server.post('/api/documents/invites/redeem', {
      token: editToken,
      confirmMismatch: true
    })
    expect(confirmedRes.status).toBe(200)
    expect((await confirmedRes.json()).data).toMatchObject({
      status: 'granted',
      role: 'edit'
    })
    expect(h.emailInvites.get(editInviteId)?.acceptedByUserId).toBe(TARGET_ID)
  })

  test('email invites handle instant grants, suppression, zero-token payloads, limits, resend, patch, and revoke', async () => {
    const now = new Date('2026-12-07T12:00:00.000Z')
    const h = createInviteHarness({
      callerId: OWNER_ID,
      callerEmail: 'owner@example.com',
      now,
      matchedUsers: [
        { id: EXISTING_USER_ID, email: 'existing@example.com', emailReenabledAt: null }
      ],
      suppressedEmails: ['bounced@example.com'],
      invalidEmails: ['nomx@dead.example']
    })

    // Over-cap batch (>10 emails) rejected by schema with 400.
    const elevenEmails = Array.from({ length: 11 }, (_, i) => `u${i}@example.com`)
    const overBatch = await h.server.post(`/api/documents/${DOC_ID}/invites/email`, {
      emails: elevenEmails,
      role: 'view'
    })
    expect(overBatch.status).toBe(400)

    const inviteRes = await h.server.post(`/api/documents/${DOC_ID}/invites/email`, {
      emails: [
        'owner@example.com',
        'existing@example.com',
        'newperson@example.com',
        'bounced@example.com',
        'nomx@dead.example'
      ],
      role: 'edit',
      note: 'Welcome aboard'
    })
    expect(inviteRes.status).toBe(200)
    const results = (await inviteRes.json()).data.results as EmailInviteItemResult[]
    expect(results.map((r) => [r.email, r.status])).toEqual([
      ['owner@example.com', 'skipped-self'],
      ['existing@example.com', 'granted'],
      ['newperson@example.com', 'invited'],
      ['bounced@example.com', 'suppressed'],
      ['nomx@dead.example', 'invalid']
    ])

    // Suppressed address queued zero mail and created zero pending invite.
    expect(h.queuedEmails).toHaveLength(2)
    expect(h.queuedEmails.some((q) => q.request.recipientEmail === 'bounced@example.com')).toBe(
      false
    )
    // Direct-grant emails carry recipientUserId so the worker verifies live access at send time.
    expect(
      h.queuedEmails.find((q) => q.request.recipientEmail === 'existing@example.com')?.request
    ).toMatchObject({ isDirectGrant: true, recipientUserId: EXISTING_USER_ID })
    // Zero raw dpe_ tokens in any queued BullMQ payload.
    expect(JSON.stringify(h.queuedEmails)).not.toContain('dpe_')

    const pendingId = results.find((r) => r.email === 'newperson@example.com')?.inviteId
    expect(pendingId).toBeTruthy()
    if (!pendingId) throw new Error('expected pendingId')
    expect(verifyEmailInviteToken(signEmailInviteToken(pendingId, SECRET), SECRET)).toBe(pendingId)

    // Resend succeeds once, then cooldown blocks a second resend within 5 minutes.
    const resend1 = await h.server.post(
      `/api/documents/${DOC_ID}/invites/email/${pendingId}/resend`,
      {}
    )
    expect(resend1.status).toBe(200)
    const resend2 = await h.server.post(
      `/api/documents/${DOC_ID}/invites/email/${pendingId}/resend`,
      {}
    )
    expect(resend2.status).toBe(429)

    // Patch pending role updates cleanly; delete revokes so token fails preview.
    const patchRole = await h.server.patch(`/api/documents/${DOC_ID}/invites/email/${pendingId}`, {
      role: 'comment'
    })
    expect(patchRole.status).toBe(200)
    expect((await patchRole.json()).data.role).toBe('comment')

    const revokeRes = await h.server.delete(`/api/documents/${DOC_ID}/invites/email/${pendingId}`)
    expect(revokeRes.status).toBe(200)
    expect((await revokeRes.json()).data).toEqual({ revoked: true })

    const previewAfterRevoke = await h.server.post('/api/documents/invites/preview', {
      token: signEmailInviteToken(pendingId, SECRET)
    })
    expect(previewAfterRevoke.status).toBe(404)

    // Per-recipient hourly cap (30/hr/caller): 5 consumed above + 25 more = 30; next batch hits 429.
    for (const batchSize of [10, 10, 5]) {
      const batch = Array.from({ length: batchSize }, (_, i) => `cap-${batchSize}-${i}@example.com`)
      const res = await h.server.post(`/api/documents/${DOC_ID}/invites/email`, {
        emails: batch,
        role: 'view',
        notify: false
      })
      expect(res.status).toBe(200)
    }
    const overHour = await h.server.post(`/api/documents/${DOC_ID}/invites/email`, {
      emails: ['overflow@example.com'],
      role: 'view'
    })
    expect(overHour.status).toBe(429)
  })

  test('reports cap-reached once 50 pending invites exist on a document', async () => {
    const now = new Date('2026-12-07T12:00:00.000Z')
    const existing: StoredEmailInvite[] = Array.from(
      { length: MAX_PENDING_EMAIL_INVITES },
      (_, i) => ({
        id: randomUUID(),
        documentId: DOC_ID,
        email: `pending${i}@example.com`,
        role: 'view',
        invitedBy: OWNER_ID,
        note: null,
        expiresAt: new Date(now.getTime() + 86_400_000),
        acceptedAt: null,
        acceptedByUserId: null,
        revokedAt: null,
        createdAt: now
      })
    )

    const h = createInviteHarness({ now, emailInvites: existing })
    const res = await h.server.post(`/api/documents/${DOC_ID}/invites/email`, {
      emails: ['extra@example.com'],
      role: 'view'
    })
    expect(res.status).toBe(200)
    expect((await res.json()).data.results).toEqual([
      { email: 'extra@example.com', status: 'cap-reached' }
    ])
  })

  test('fails closed with 503 when Redis is absent or errors on every rate-limited invite route', async () => {
    const inviteId = randomUUID()
    const now = new Date('2026-12-07T12:00:00.000Z')
    const brokenRedis = {
      status: 'ready',
      eval: async () => {
        throw new Error('ECONNREFUSED')
      },
      evalsha: async () => {
        throw new Error('ECONNREFUSED')
      },
      call: async () => {
        throw new Error('ECONNREFUSED')
      }
    } as unknown as RedisClient

    for (const redis of [null, brokenRedis] as const) {
      const h = createInviteHarness({
        redis,
        now,
        emailInvites: [
          {
            id: inviteId,
            documentId: DOC_ID,
            email: 'someone@example.com',
            role: 'view',
            invitedBy: OWNER_ID,
            note: null,
            expiresAt: new Date(now.getTime() + 86_400_000),
            acceptedAt: null,
            acceptedByUserId: null,
            revokedAt: null,
            createdAt: now
          }
        ]
      })

      const token = signEmailInviteToken(inviteId, SECRET)
      expect((await h.server.post('/api/documents/invites/preview', { token })).status).toBe(503)
      expect((await h.server.post('/api/documents/invites/redeem', { token })).status).toBe(503)
      expect(
        (await h.server.post(`/api/documents/${DOC_ID}/invite-links/edit/reset`, {})).status
      ).toBe(503)
      expect(
        (
          await h.server.post(`/api/documents/${DOC_ID}/invites/email`, {
            emails: ['fresh@example.com'],
            role: 'view'
          })
        ).status
      ).toBe(503)
      expect(
        (await h.server.post(`/api/documents/${DOC_ID}/invites/email/${inviteId}/resend`, {}))
          .status
      ).toBe(503)
    }
  })

  test('PUT /settings updates agentAccessPolicy for Owner only and rejects Full access and Open docs', async () => {
    const h = createInviteHarness({
      grants: [{ userId: FULL_ID, role: 'full' }]
    })

    for (const policy of ['collaborators_edit', 'read_only', 'disabled', 'owner_only'] as const) {
      const res = await h.server.put(`/api/documents/${DOC_ID}/settings`, {
        agentAccessPolicy: policy
      })
      expect(res.status).toBe(200)
      expect((await res.json()).data).toEqual({ agentAccessPolicy: policy })
      expect(h.doc.agentAccessPolicy).toBe(policy)
    }

    h.setCaller({ id: FULL_ID, email: 'full@example.com' })
    const fullRes = await h.server.put(`/api/documents/${DOC_ID}/settings`, {
      agentAccessPolicy: 'disabled'
    })
    expect(fullRes.status).toBe(403)

    const openHarness = createInviteHarness({ ownerId: null, generalAccess: 'edit' })
    const openRes = await openHarness.server.put(`/api/documents/${DOC_ID}/settings`, {
      agentAccessPolicy: 'disabled'
    })
    expect(openRes.status).toBe(400)
  })

  test('PATCH /invite-links/:role rejects roles at or below the document generalAccess floor', async () => {
    const now = new Date('2026-12-07T12:00:00.000Z')
    const linkId = randomUUID()
    const initialExpiry = new Date(now.getTime() + 7 * 86_400_000)

    const h = createInviteHarness({
      generalAccess: 'view',
      now,
      links: [
        {
          id: linkId,
          documentId: DOC_ID,
          role: 'view',
          createdBy: OWNER_ID,
          createdAt: now,
          expiresAt: initialExpiry,
          revokedAt: null,
          useCount: 0
        }
      ]
    })

    const res = await h.server.patch(`/api/documents/${DOC_ID}/invite-links/view`, {
      expiryDays: 30
    })
    expect(res.status).toBe(400)
    expect((await res.json()).error.code).toBe('BAD_REQUEST')
    expect(h.links.get(linkId)?.expiresAt).toEqual(initialExpiry)
  })

  test('aborts createEmailInvites with 403 and writes zero grants or invites if collaborator is revoked mid-request', async () => {
    const now = new Date('2026-12-07T12:00:00.000Z')

    // Instant-grant path: collaborator revoked during MX validation before grant tx.
    let revokeInValidation = () => {}
    const grantHarness = createInviteHarness({
      callerId: FULL_ID,
      callerEmail: 'full@example.com',
      now,
      grants: [{ userId: FULL_ID, role: 'full' }],
      matchedUsers: [
        { id: EXISTING_USER_ID, email: 'existing@example.com', emailReenabledAt: null }
      ],
      onValidateEmails: () => revokeInValidation()
    })
    revokeInValidation = () => {
      grantHarness.grants.get(FULL_ID)!.revokedAt = now
    }

    const grantRes = await grantHarness.server.post(`/api/documents/${DOC_ID}/invites/email`, {
      emails: ['existing@example.com'],
      role: 'edit'
    })
    expect(grantRes.status).toBe(403)
    expect(grantHarness.grants.has(EXISTING_USER_ID)).toBe(false)
    expect(grantHarness.mirrorUpserts).toEqual([])
    expect(grantHarness.queuedEmails).toEqual([])

    // Pending-invite path: collaborator revoked during MX validation before pending-invite tx.
    let revokePending = () => {}
    const pendingHarness = createInviteHarness({
      callerId: FULL_ID,
      callerEmail: 'full@example.com',
      now,
      grants: [{ userId: FULL_ID, role: 'full' }],
      onValidateEmails: () => revokePending()
    })
    revokePending = () => {
      pendingHarness.grants.get(FULL_ID)!.revokedAt = now
    }

    const pendingRes = await pendingHarness.server.post(`/api/documents/${DOC_ID}/invites/email`, {
      emails: ['unregistered@example.com'],
      role: 'view'
    })
    expect(pendingRes.status).toBe(403)
    expect(pendingHarness.emailInvites.size).toBe(0)
    expect(pendingHarness.queuedEmails).toEqual([])
  })

  test('resendEmailInvite rejects expired, accepted, and revoked invites and locks manager check inside transaction', async () => {
    const now = new Date('2026-12-07T12:00:00.000Z')
    const expiredId = randomUUID()
    const acceptedId = randomUUID()
    const revokedId = randomUUID()
    const liveId = randomUUID()
    const initialExpiry = new Date(now.getTime() + 86_400_000)

    const makeInvite = (id: string, over: Partial<StoredEmailInvite> = {}): StoredEmailInvite => ({
      id,
      documentId: DOC_ID,
      email: `${id.slice(0, 8)}@example.com`,
      role: 'edit',
      invitedBy: OWNER_ID,
      note: null,
      expiresAt: initialExpiry,
      acceptedAt: null,
      acceptedByUserId: null,
      revokedAt: null,
      createdAt: now,
      ...over
    })

    // Expired, accepted, and revoked invites all reject with 404 and queue zero mail.
    const badHarness = createInviteHarness({
      callerId: OWNER_ID,
      now,
      emailInvites: [
        makeInvite(expiredId, { expiresAt: new Date(now.getTime() - 1000) }),
        makeInvite(acceptedId, { acceptedAt: new Date(now.getTime() - 1000) }),
        makeInvite(revokedId, { revokedAt: new Date(now.getTime() - 1000) })
      ]
    })
    for (const id of [expiredId, acceptedId, revokedId]) {
      const res = await badHarness.server.post(
        `/api/documents/${DOC_ID}/invites/email/${id}/resend`,
        {}
      )
      expect(res.status).toBe(404)
    }
    expect(badHarness.queuedEmails).toEqual([])

    // Collaborator revoked during cooldown fails inside locked tx with 403 and queues zero mail.
    let onCooldown: () => void = () => {}
    const raceHarness = createInviteHarness({
      callerId: FULL_ID,
      callerEmail: 'full@example.com',
      now,
      grants: [{ userId: FULL_ID, role: 'full' }],
      emailInvites: [makeInvite(liveId)],
      consumeRateLimit: async () => {
        onCooldown()
        return { kind: 'allowed' }
      }
    })
    onCooldown = () => {
      raceHarness.grants.get(FULL_ID)!.revokedAt = now
    }

    const revokedCallerRes = await raceHarness.server.post(
      `/api/documents/${DOC_ID}/invites/email/${liveId}/resend`,
      {}
    )
    expect(revokedCallerRes.status).toBe(403)
    expect(
      raceHarness.lockCalls.some((c) => c.inTx && c.values.includes(`doc-access:${DOC_ID}`))
    ).toBe(true)
    expect(raceHarness.emailInvites.get(liveId)?.expiresAt).toEqual(initialExpiry)
    expect(raceHarness.queuedEmails).toEqual([])

    // Invite accepted mid-resend fails inside locked tx with 404 and queues zero mail.
    raceHarness.grants.get(FULL_ID)!.revokedAt = null
    raceHarness.lockCalls.length = 0
    onCooldown = () => {
      raceHarness.emailInvites.get(liveId)!.acceptedAt = now
    }

    const acceptedMidRes = await raceHarness.server.post(
      `/api/documents/${DOC_ID}/invites/email/${liveId}/resend`,
      {}
    )
    expect(acceptedMidRes.status).toBe(404)
    expect(
      raceHarness.lockCalls.some((c) => c.inTx && c.values.includes(`doc-access:${DOC_ID}`))
    ).toBe(true)
    expect(raceHarness.emailInvites.get(liveId)?.expiresAt).toEqual(initialExpiry)
    expect(raceHarness.queuedEmails).toEqual([])
  })

  test('preview and redeem reject below-floor dpi_ invite links with uniform 404', async () => {
    const now = new Date('2026-12-07T12:00:00.000Z')
    const staleCommentLinkId = randomUUID()
    const editLinkId = randomUUID()

    const h = createInviteHarness({
      callerId: TARGET_ID,
      callerEmail: 'target@example.com',
      generalAccess: 'comment',
      now,
      links: [
        {
          id: staleCommentLinkId,
          documentId: DOC_ID,
          role: 'comment',
          createdBy: OWNER_ID,
          createdAt: now,
          expiresAt: new Date(now.getTime() + 86_400_000),
          revokedAt: null,
          useCount: 0
        },
        {
          id: editLinkId,
          documentId: DOC_ID,
          role: 'edit',
          createdBy: OWNER_ID,
          createdAt: now,
          expiresAt: new Date(now.getTime() + 86_400_000),
          revokedAt: null,
          useCount: 0
        }
      ]
    })

    const belowToken = signInviteLinkToken(staleCommentLinkId, SECRET)
    expect(
      (await h.server.post('/api/documents/invites/preview', { token: belowToken })).status
    ).toBe(404)
    expect(
      (await h.server.post('/api/documents/invites/redeem', { token: belowToken })).status
    ).toBe(404)
    expect(h.grants.has(TARGET_ID)).toBe(false)

    // Above-floor link still previews and redeems cleanly.
    const aboveToken = signInviteLinkToken(editLinkId, SECRET)
    expect(
      (await h.server.post('/api/documents/invites/preview', { token: aboveToken })).status
    ).toBe(200)
    expect(
      (await h.server.post('/api/documents/invites/redeem', { token: aboveToken })).status
    ).toBe(200)
  })

  test('createEmailInvites skips matchedUser.id === requesterId, survives pending enqueue failure, and resend honors emailReenabledAt and returns 503 on queue failure', async () => {
    const now = new Date('2026-12-07T12:00:00.000Z')
    const inviteId = randomUUID()
    let seenMatchedOnResend = 0

    const h = createInviteHarness({
      callerId: FULL_ID,
      callerEmail: 'stale-jwt-email@example.com',
      now,
      grants: [{ userId: FULL_ID, role: 'full' }],
      matchedUsers: [
        { id: FULL_ID, email: 'updated-self@example.com', emailReenabledAt: null },
        {
          id: EXISTING_USER_ID,
          email: 'reenabled@example.com',
          emailReenabledAt: '2026-12-07T11:00:00.000Z'
        }
      ],
      suppressedEmails: ['reenabled@example.com'],
      onCheckSuppressed: (_emails, matchedUsers) => {
        seenMatchedOnResend = matchedUsers.size
      },
      failEnqueueEmailFor: (req) => req.recipientEmail === 'first@example.com',
      emailInvites: [
        {
          id: inviteId,
          documentId: DOC_ID,
          email: 'reenabled@example.com',
          role: 'edit',
          invitedBy: OWNER_ID,
          note: null,
          expiresAt: new Date(now.getTime() + 86_400_000),
          acceptedAt: null,
          acceptedByUserId: null,
          revokedAt: null,
          createdAt: now
        }
      ]
    })

    // Self-match by userId returns skipped-self; mid-batch queue failure on first@ does NOT 500 second@.
    const batchRes = await h.server.post(`/api/documents/${DOC_ID}/invites/email`, {
      emails: ['updated-self@example.com', 'first@example.com', 'second@example.com'],
      role: 'edit'
    })
    expect(batchRes.status).toBe(200)
    const batchResults = (await batchRes.json()).data.results as EmailInviteItemResult[]
    expect(batchResults.map((r) => [r.email, r.status])).toEqual([
      ['updated-self@example.com', 'skipped-self'],
      ['first@example.com', 'invited'],
      ['second@example.com', 'invited']
    ])
    expect(h.queuedEmails.map((q) => q.request.recipientEmail)).toEqual(['second@example.com'])

    // Resend looks up matched user so admin email_reenabled_at bypasses suppression.
    const resendOk = await h.server.post(
      `/api/documents/${DOC_ID}/invites/email/${inviteId}/resend`,
      {}
    )
    expect(resendOk.status).toBe(200)
    expect(seenMatchedOnResend).toBe(1)

    // Resend returns 503 SERVICE_UNAVAILABLE when mail enqueue fails.
    const failResendH = createInviteHarness({
      callerId: OWNER_ID,
      now,
      failEnqueueEmailFor: () => true,
      emailInvites: [
        {
          id: inviteId,
          documentId: DOC_ID,
          email: 'pending@example.com',
          role: 'view',
          invitedBy: OWNER_ID,
          note: null,
          expiresAt: new Date(now.getTime() + 86_400_000),
          acceptedAt: null,
          acceptedByUserId: null,
          revokedAt: null,
          createdAt: now
        }
      ]
    })
    const resendFail = await failResendH.server.post(
      `/api/documents/${DOC_ID}/invites/email/${inviteId}/resend`,
      {}
    )
    expect(resendFail.status).toBe(503)
    expect((await resendFail.json()).error.code).toBe('SERVICE_UNAVAILABLE')
  })

  test('defaultLookupUsersByEmail enforces ADR-0005 confirmed non-anonymous auth accounts and fails closed with 503 on Auth outage', async () => {
    const rowsByEmail: Record<string, Array<Record<string, unknown>>> = {
      'confirmed@example.com': [
        {
          id: EXISTING_USER_ID,
          email: 'confirmed@example.com',
          deleted_at: null,
          email_reenabled_at: null
        }
      ],
      'unconfirmed@example.com': [
        {
          id: TARGET_ID,
          email: 'unconfirmed@example.com',
          deleted_at: null,
          email_reenabled_at: null
        }
      ],
      'anon@example.com': [
        { id: EDIT_ID, email: 'anon@example.com', deleted_at: null, email_reenabled_at: null }
      ],
      'mismatch@example.com': [
        { id: FULL_ID, email: 'mismatch@example.com', deleted_at: null, email_reenabled_at: null }
      ]
    }
    const authById: Record<string, { data: { user: unknown }; error: unknown }> = {
      [EXISTING_USER_ID]: {
        data: {
          user: {
            email: 'confirmed@example.com',
            email_confirmed_at: '2026-12-01T00:00:00Z',
            is_anonymous: false
          }
        },
        error: null
      },
      [TARGET_ID]: {
        data: {
          user: {
            email: 'unconfirmed@example.com',
            email_confirmed_at: null,
            is_anonymous: false
          }
        },
        error: null
      },
      [EDIT_ID]: {
        data: {
          user: {
            email: 'anon@example.com',
            email_confirmed_at: '2026-12-01T00:00:00Z',
            is_anonymous: true
          }
        },
        error: null
      },
      [FULL_ID]: {
        data: {
          user: {
            email: 'different@example.com',
            email_confirmed_at: '2026-12-01T00:00:00Z',
            is_anonymous: false
          }
        },
        error: null
      }
    }

    const fakeSupabase = {
      from: () => ({
        select: () => ({
          ilike: (_col: string, pattern: string) => ({
            is: () => ({
              limit: async () => ({
                data: rowsByEmail[pattern.replace(/\\/g, '')] ?? [],
                error: null
              })
            })
          })
        })
      }),
      auth: {
        admin: {
          getUserById: async (id: string) =>
            authById[id] ?? { data: { user: null }, error: { status: 404 } }
        }
      }
    } as unknown as SupabaseClient

    const matched = await defaultLookupUsersByEmail(
      [
        'confirmed@example.com',
        'unconfirmed@example.com',
        'anon@example.com',
        'mismatch@example.com'
      ],
      fakeSupabase
    )
    expect([...matched.keys()]).toEqual(['confirmed@example.com'])
    expect(matched.get('confirmed@example.com')?.id).toBe(EXISTING_USER_ID)

    // Transient Auth error fails closed with 503.
    const outageSupabase = {
      ...fakeSupabase,
      auth: {
        admin: {
          getUserById: async () => ({
            data: { user: null },
            error: { status: 500, message: 'down' }
          })
        }
      }
    } as unknown as SupabaseClient

    await expect(
      defaultLookupUsersByEmail(['confirmed@example.com'], outageSupabase)
    ).rejects.toMatchObject({ statusCode: 503 })
  })
})
