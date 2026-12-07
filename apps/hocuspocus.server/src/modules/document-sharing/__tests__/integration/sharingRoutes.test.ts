import { describe, expect, test } from 'bun:test'
import { Hono, type MiddlewareHandler } from 'hono'
import type { Logger } from 'pino'

import { createMockPrisma, TestServer } from '../../../../../tests/helpers/test-server'
import type { DocumentAccessEvent } from '../../../../lib/accessRealtime'
import type { DocumentRole, GeneralAccess } from '../../../../lib/documentAccess'
import { AppError } from '../../../../lib/errors'
import type { ProfileLite } from '../../../../lib/profiles'
import * as documentSharing from '../../index'
import { MAX_DOCUMENT_GRANTS } from '../../types'

const DOC_ID = 'DocSharing123456789'
const OWNER_ID = '11111111-1111-4111-8111-111111111111'
const FULL_ID = '22222222-2222-4222-8222-222222222222'
const EDIT_ID = '33333333-3333-4333-8333-333333333333'
const VIEW_ID = '44444444-4444-4444-8444-444444444444'
const OUTSIDER_ID = '55555555-5555-4555-8555-555555555555'
const VISITOR_ID = '66666666-6666-4666-8666-666666666666'

const NOW = new Date('2026-12-07T12:00:00.000Z')

const stubLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
  child: () => stubLogger
} as unknown as Logger

interface StoredGrant {
  documentId: string
  userId: string
  role: DocumentRole
  grantedBy: string
  revokedAt: Date | null
  expiresAt: Date | null
  createdAt: Date
  updatedAt: Date
}

interface HarnessOptions {
  callerId: string
  isAnonymous?: boolean
  generalAccess?: GeneralAccess
  ownerId?: string | null
  deletedAt?: Date | null
  grants?: Array<{
    userId: string
    role: DocumentRole
    revokedAt?: Date | null
    expiresAt?: Date | null
  }>
  editorRows?: Array<{ userId: string; lastEditAt: Date }>
  workspaceMembers?: Array<{ member_id: string; created_at: string; updated_at: string | null }>
  membersError?: Error
  failMirrorWrite?: boolean
  failMirrorUpsert?: boolean
  failMirrorDelete?: boolean
  failMirrorSync?: boolean
}

function createSharingHarness(options: HarnessOptions) {
  const doc = {
    documentId: DOC_ID,
    slug: 'team-spec',
    ownerId: options.ownerId === undefined ? OWNER_ID : options.ownerId,
    generalAccess: options.generalAccess ?? ('edit' as GeneralAccess),
    isPrivate: (options.generalAccess ?? 'edit') === 'invite',
    readOnly: options.generalAccess === 'comment' || options.generalAccess === 'view',
    deletedAt: options.deletedAt ?? null
  }

  const grants = new Map<string, StoredGrant>()
  for (const g of options.grants ?? []) {
    grants.set(g.userId, {
      documentId: DOC_ID,
      userId: g.userId,
      role: g.role,
      grantedBy: OWNER_ID,
      revokedAt: g.revokedAt ?? null,
      expiresAt: g.expiresAt ?? null,
      createdAt: NOW,
      updatedAt: NOW
    })
  }

  const events: string[] = []
  const publishedEvents: DocumentAccessEvent[] = []
  const forgottenSlugs: string[] = []
  const stampedLeft: Array<{ userIds?: readonly string[]; keepUserIds?: readonly string[] }> = []
  const requestedProfileBatches: string[][] = []
  const revokedLinkRoles: string[][] = []
  const lockKeys: string[] = []

  const prisma = createMockPrisma() as any
  prisma.$executeRaw = async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    const first = values[0]
    if (
      typeof first === 'string' &&
      (first.startsWith('doc-access:') || first.startsWith('doc-grant:'))
    ) {
      lockKeys.push(values.map(String).join(':'))
    }
    return 0
  }
  prisma.documentMetadata.findUnique = async () => ({ ...doc })
  prisma.documentMetadata.update = async (arg: { data: Record<string, unknown> }) => {
    events.push('prisma:metadata.update')
    Object.assign(doc, arg.data)
    return { ...doc }
  }
  prisma.documentInviteLink.updateMany = async (arg: { where?: { role?: { in?: string[] } } }) => {
    const roles = arg.where?.role?.in ?? []
    revokedLinkRoles.push(roles)
    events.push(`prisma:links.revoke:${roles.join(',')}`)
    return { count: roles.length }
  }
  prisma.documentGrant = {
    findUnique: async (arg: { where: { documentId_userId: { userId: string } } }) =>
      grants.get(arg.where.documentId_userId.userId) ?? null,
    findMany: async () =>
      [...grants.values()].filter(
        (g) => g.revokedAt == null && (g.expiresAt == null || g.expiresAt.getTime() > NOW.getTime())
      ),
    count: async () =>
      [...grants.values()].filter(
        (g) => g.revokedAt == null && (g.expiresAt == null || g.expiresAt.getTime() > NOW.getTime())
      ).length,
    upsert: async (arg: {
      where: { documentId_userId: { userId: string } }
      create: { userId: string; role: DocumentRole; grantedBy: string }
      update: {
        role: DocumentRole
        grantedBy: string
        revokedAt: Date | null
        expiresAt: Date | null
      }
    }) => {
      events.push(`prisma:grant.upsert:${arg.where.documentId_userId.userId}`)
      const existing = grants.get(arg.where.documentId_userId.userId)
      const next: StoredGrant = existing
        ? { ...existing, ...arg.update, updatedAt: NOW }
        : {
            documentId: DOC_ID,
            userId: arg.create.userId,
            role: arg.create.role,
            grantedBy: arg.create.grantedBy,
            revokedAt: null,
            expiresAt: null,
            createdAt: NOW,
            updatedAt: NOW
          }
      grants.set(next.userId, next)
      return next
    },
    update: async (arg: {
      where: { documentId_userId: { userId: string } }
      data: { revokedAt: Date }
    }) => {
      events.push(`prisma:grant.revoke:${arg.where.documentId_userId.userId}`)
      const existing = grants.get(arg.where.documentId_userId.userId)!
      const next = { ...existing, revokedAt: arg.data.revokedAt, updatedAt: NOW }
      grants.set(next.userId, next)
      return next
    }
  }
  prisma.documentEditor = {
    findMany: async () => options.editorRows ?? [{ userId: EDIT_ID, lastEditAt: NOW }]
  }

  const auth: MiddlewareHandler = async (c, next) => {
    c.set('user', {
      sub: options.callerId,
      email: `${options.callerId}@example.test`,
      is_anonymous: options.isAnonymous ?? false
    })
    c.set('userId', options.callerId)
    await next()
  }

  const mirrorUnavailable = () =>
    new AppError('Document access could not be saved', 503, 'SERVICE_UNAVAILABLE')

  const app = new Hono()
  app.route(
    '/api/documents',
    documentSharing.init({
      prisma,
      logger: stubLogger,
      requireUser: auth,
      now: () => NOW,
      directory: {
        getProfiles: async (ids) => {
          requestedProfileBatches.push([...ids])
          return ids.map((id): ProfileLite => ({
            id,
            avatar_url: null,
            avatar_updated_at: null,
            full_name: `User ${id.slice(0, 4)}`,
            display_name: `u_${id.slice(0, 4)}`
          }))
        },
        getWorkspaceMembers: async () => {
          if (options.membersError) throw options.membersError
          return (
            options.workspaceMembers ?? [
              { member_id: OWNER_ID, created_at: NOW.toISOString(), updated_at: null },
              {
                member_id: VISITOR_ID,
                created_at: NOW.toISOString(),
                updated_at: NOW.toISOString()
              }
            ]
          )
        },
        getUserEmails: async (ids) =>
          new Map(ids.map((id) => [id, `${id.slice(0, 4)}@example.test`]))
      },
      mirror: {
        writeDocumentAccess: async (params) => {
          events.push(`mirror:doc:${params.generalAccess}`)
          if (options.failMirrorWrite) throw mirrorUnavailable()
        },
        upsertGrant: async (params) => {
          events.push(`mirror:grant.upsert:${params.userId}`)
          if (options.failMirrorUpsert) throw mirrorUnavailable()
        },
        deleteGrant: async (params) => {
          events.push(`mirror:grant.delete:${params.userId}`)
          if (options.failMirrorDelete) throw mirrorUnavailable()
        },
        syncGrants: async () => {
          events.push('mirror:grants.sync')
          if (options.failMirrorSync) throw mirrorUnavailable()
        }
      },
      stampMembersLeft: async (args) => {
        events.push('supabase:stampLeft')
        stampedLeft.push({ userIds: args.userIds, keepUserIds: args.keepUserIds })
      },
      publishAccessEvent: async (event) => {
        events.push(`ws:${event.action ?? 'legacy'}`)
        publishedEvents.push(event)
        return { delivered: true }
      },
      forgetPadCards: async (slug) => {
        events.push(`cards:forget:${slug}`)
        forgottenSlugs.push(slug)
      }
    }).router
  )

  return {
    server: new TestServer(app),
    doc,
    grants,
    events,
    publishedEvents,
    forgottenSlugs,
    stampedLeft,
    requestedProfileBatches,
    revokedLinkRoles,
    lockKeys
  }
}

describe('document-sharing routes', () => {
  test('GET /people batches one deduplicated profile lookup, exposes expiresAt, scopes emails/visitors, and handles 404/403/503', async () => {
    const grantExpiry = new Date('2026-12-14T12:00:00.000Z')
    const baseGrants = [
      { userId: FULL_ID, role: 'full' as const, expiresAt: grantExpiry },
      { userId: EDIT_ID, role: 'edit' as const },
      { userId: VIEW_ID, role: 'view' as const }
    ]

    const ownerH = createSharingHarness({
      callerId: OWNER_ID,
      generalAccess: 'invite',
      grants: baseGrants
    })
    const ownerRes = await ownerH.server.get(`/api/documents/${DOC_ID}/people`)
    const ownerBody = await ownerRes.json()
    expect(ownerRes.status).toBe(200)
    expect(ownerRes.headers.get('cache-control')).toBe('private, no-store')
    expect(ownerBody.data.effectiveRole).toBe('owner')
    expect(ownerBody.data.visitors).toHaveLength(1)
    expect(ownerBody.data.grants).toHaveLength(3)
    expect(ownerBody.data.grants[0].email).toBe(`${FULL_ID.slice(0, 4)}@example.test`)
    expect(ownerBody.data.grants[0].expiresAt).toBe(grantExpiry.toISOString())
    expect(ownerBody.data.grants[1].expiresAt).toBeNull()
    // Single deduplicated profile fetch across owner, editors, grants, and visitors.
    expect(ownerH.requestedProfileBatches).toHaveLength(1)
    expect(ownerBody.data.editors[0]).toMatchObject({ userId: OWNER_ID, isOwner: true })

    const fullH = createSharingHarness({
      callerId: FULL_ID,
      generalAccess: 'invite',
      grants: baseGrants
    })
    const fullRes = await fullH.server.get(`/api/documents/${DOC_ID}/people`)
    const fullBody = await fullRes.json()
    expect(fullRes.status).toBe(200)
    expect(fullBody.data.effectiveRole).toBe('full')
    expect('visitors' in fullBody.data).toBe(false)
    expect(fullH.requestedProfileBatches).toHaveLength(1)
    expect(fullH.requestedProfileBatches[0]).not.toContain(VISITOR_ID)
    expect(fullBody.data.grants[0].email).toBe(`${FULL_ID.slice(0, 4)}@example.test`)

    const editH = createSharingHarness({
      callerId: EDIT_ID,
      generalAccess: 'invite',
      grants: baseGrants
    })
    const editRes = await editH.server.get(`/api/documents/${DOC_ID}/people`)
    const editBody = await editRes.json()
    expect(editRes.status).toBe(200)
    expect(editBody.data.effectiveRole).toBe('edit')
    expect('visitors' in editBody.data).toBe(false)
    expect('email' in editBody.data.grants[0]).toBe(false)

    const viewH = createSharingHarness({
      callerId: VIEW_ID,
      generalAccess: 'invite',
      grants: baseGrants
    })
    const viewRes = await viewH.server.get(`/api/documents/${DOC_ID}/people`)
    expect(viewRes.status).toBe(200)
    const viewBody = await viewRes.json()
    expect(viewBody.data.effectiveRole).toBe('view')
    expect('email' in viewBody.data.grants[0]).toBe(false)
    expect('visitors' in viewBody.data).toBe(false)

    // No named edits keeps owner first with lastEdit: null.
    const noEditsH = createSharingHarness({
      callerId: OWNER_ID,
      generalAccess: 'edit',
      editorRows: []
    })
    const noEditsBody = (
      await (await noEditsH.server.get(`/api/documents/${DOC_ID}/people`)).json()
    ).data
    expect(noEditsBody.lastEdit).toBeNull()
    expect(noEditsBody.editors).toEqual([
      expect.objectContaining({ userId: OWNER_ID, lastEditAt: null, isOwner: true })
    ])

    // Trashed document -> 404; ungranted caller on Invite-only -> 403 denied; anonymous -> sign-in-required.
    const trashedH = createSharingHarness({ callerId: OWNER_ID, deletedAt: NOW })
    expect((await trashedH.server.get(`/api/documents/${DOC_ID}/people`)).status).toBe(404)

    const outsiderH = createSharingHarness({
      callerId: OUTSIDER_ID,
      generalAccess: 'invite',
      grants: baseGrants
    })
    const outsiderRes = await outsiderH.server.get(`/api/documents/${DOC_ID}/people`)
    expect(outsiderRes.status).toBe(403)
    expect((await outsiderRes.json()).access).toBe('denied')

    const anonH = createSharingHarness({
      callerId: OWNER_ID,
      isAnonymous: true,
      generalAccess: 'invite'
    })
    const anonRes = await anonH.server.get(`/api/documents/${DOC_ID}/people`)
    expect(anonRes.status).toBe(403)
    expect((await anonRes.json()).access).toBe('sign-in-required')

    // Failed workspace_members read -> 503 SERVICE_UNAVAILABLE.
    const errH = createSharingHarness({
      callerId: OWNER_ID,
      membersError: new AppError('Document people are unavailable', 503, 'SERVICE_UNAVAILABLE')
    })
    const errRes = await errH.server.get(`/api/documents/${DOC_ID}/people`)
    expect(errRes.status).toBe(503)
    expect((await errRes.json()).error.code).toBe('SERVICE_UNAVAILABLE')
  })

  test('PUT /general-access enforces Owner-only, refuses Open docs, narrows mirror-first, and emits 4410', async () => {
    const fullH = createSharingHarness({
      callerId: FULL_ID,
      generalAccess: 'invite',
      grants: [{ userId: FULL_ID, role: 'full' }]
    })
    expect(
      (
        await fullH.server.put(`/api/documents/${DOC_ID}/general-access`, {
          generalAccess: 'view'
        })
      ).status
    ).toBe(403)

    const openH = createSharingHarness({ callerId: OWNER_ID, ownerId: null })
    expect(
      (
        await openH.server.put(`/api/documents/${DOC_ID}/general-access`, {
          generalAccess: 'comment'
        })
      ).status
    ).toBe(400)

    // Narrowing edit -> view writes mirror before Prisma, forgets pad cards, and emits 4410.
    const narrowH = createSharingHarness({ callerId: OWNER_ID, generalAccess: 'edit' })
    const narrowRes = await narrowH.server.put(`/api/documents/${DOC_ID}/general-access`, {
      generalAccess: 'view'
    })
    expect(narrowRes.status).toBe(200)
    expect(await narrowRes.json()).toEqual({
      success: true,
      data: { documentId: DOC_ID, generalAccess: 'view', isPrivate: false, readOnly: true }
    })
    expect(narrowH.events).toEqual([
      'mirror:doc:view',
      'prisma:metadata.update',
      'cards:forget:team-spec',
      'ws:access-changed'
    ])
    expect(narrowH.forgottenSlugs).toEqual(['team-spec'])

    // Mirror failure on narrowing leaves Prisma unchanged (fail closed).
    const failH = createSharingHarness({
      callerId: OWNER_ID,
      generalAccess: 'edit',
      failMirrorWrite: true
    })
    expect(
      (
        await failH.server.put(`/api/documents/${DOC_ID}/general-access`, {
          generalAccess: 'view'
        })
      ).status
    ).toBe(503)
    expect(failH.doc.generalAccess).toBe('edit')

    // Widening invite -> comment revokes below-floor (comment, view) invite links inside tx before mirror.
    const widenH = createSharingHarness({ callerId: OWNER_ID, generalAccess: 'invite' })
    const widenRes = await widenH.server.put(`/api/documents/${DOC_ID}/general-access`, {
      generalAccess: 'comment'
    })
    expect(widenRes.status).toBe(200)
    expect(widenH.revokedLinkRoles).toEqual([['comment', 'view']])
    expect(widenH.events).toEqual([
      'prisma:links.revoke:comment,view',
      'prisma:metadata.update',
      'mirror:doc:comment',
      'ws:access-changed'
    ])
  })

  test('POST /invite-only preserves active grants, skips owner, enforces fail-closed order, and caps at 200', async () => {
    const h = createSharingHarness({
      callerId: OWNER_ID,
      generalAccess: 'edit',
      grants: [{ userId: FULL_ID, role: 'full' }]
    })

    const res = await h.server.post(`/api/documents/${DOC_ID}/invite-only`, {
      keep: [
        { userId: OWNER_ID, role: 'view' },
        { userId: EDIT_ID, role: 'comment' },
        { userId: VIEW_ID, role: 'edit' }
      ]
    })
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.data.generalAccess).toBe('invite')
    expect(body.data.keptUserIds.sort()).toEqual([FULL_ID, EDIT_ID, VIEW_ID].sort())
    expect(h.grants.has(OWNER_ID)).toBe(false)
    expect(h.grants.get(FULL_ID)?.role).toBe('full')
    expect(h.grants.get(EDIT_ID)?.role).toBe('comment')

    // Verify fail-closed order: grants mirror -> doc mirror -> Prisma -> left_at -> forget -> WS.
    expect(h.events.indexOf('mirror:grants.sync')).toBeLessThan(
      h.events.indexOf('mirror:doc:invite')
    )
    expect(h.events.indexOf('mirror:doc:invite')).toBeLessThan(
      h.events.indexOf('prisma:metadata.update')
    )
    expect(h.events.indexOf('prisma:metadata.update')).toBeLessThan(
      h.events.indexOf('supabase:stampLeft')
    )
    expect(h.stampedLeft[0]?.keepUserIds?.slice().sort()).toEqual(
      [OWNER_ID, FULL_ID, EDIT_ID, VIEW_ID].sort()
    )
    // EDIT_ID dropped from edit -> comment (changed); VIEW_ID stayed edit (unchanged); FULL_ID stayed full.
    expect(h.publishedEvents[0]).toMatchObject({
      action: 'invite-only',
      keptUserIds: body.data.keptUserIds,
      changedUserIds: [EDIT_ID]
    })

    // 200-grant cap enforced when merged grants exceed MAX_DOCUMENT_GRANTS.
    const fullGrants = Array.from({ length: MAX_DOCUMENT_GRANTS }, (_, idx) => ({
      userId: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
      role: 'view' as const
    }))
    const cappedH = createSharingHarness({
      callerId: OWNER_ID,
      generalAccess: 'edit',
      grants: fullGrants
    })
    const cappedRes = await cappedH.server.post(`/api/documents/${DOC_ID}/invite-only`, {
      keep: [{ userId: OUTSIDER_ID, role: 'view' }]
    })
    expect(cappedRes.status).toBe(400)
  })

  test('PATCH /grants/:userId permits Owner and Full access, blocks lower roles and Owner target, and enforces 200 cap', async () => {
    const fullH = createSharingHarness({
      callerId: FULL_ID,
      generalAccess: 'invite',
      grants: [{ userId: FULL_ID, role: 'full' }]
    })
    const grantRes = await fullH.server.patch(`/api/documents/${DOC_ID}/grants/${EDIT_ID}`, {
      role: 'full'
    })
    expect(grantRes.status).toBe(200)
    expect(fullH.events).toEqual([
      `mirror:grant.upsert:${EDIT_ID}`,
      `prisma:grant.upsert:${EDIT_ID}`,
      'ws:access-changed'
    ])
    expect(fullH.publishedEvents[0]).toMatchObject({
      action: 'access-changed',
      userIds: [EDIT_ID],
      readOnly: false
    })

    // Cannot touch Owner.
    expect(
      (
        await fullH.server.patch(`/api/documents/${DOC_ID}/grants/${OWNER_ID}`, {
          role: 'view'
        })
      ).status
    ).toBe(400)

    // Can edit and Can view get 403.
    const editH = createSharingHarness({
      callerId: EDIT_ID,
      generalAccess: 'edit',
      grants: [{ userId: EDIT_ID, role: 'edit' }]
    })
    expect(
      (
        await editH.server.patch(`/api/documents/${DOC_ID}/grants/${VIEW_ID}`, {
          role: 'comment'
        })
      ).status
    ).toBe(403)

    // 200 active grants cap blocks new inserts while allowing updates to existing active grants.
    const atCap = Array.from({ length: MAX_DOCUMENT_GRANTS }, (_, idx) => ({
      userId: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
      role: 'view' as const
    }))
    const capH = createSharingHarness({
      callerId: OWNER_ID,
      generalAccess: 'invite',
      grants: atCap
    })
    expect(
      (
        await capH.server.patch(`/api/documents/${DOC_ID}/grants/${OUTSIDER_ID}`, {
          role: 'view'
        })
      ).status
    ).toBe(400)
    expect(
      (
        await capH.server.patch(`/api/documents/${DOC_ID}/grants/${atCap[0].userId}`, {
          role: 'edit'
        })
      ).status
    ).toBe(200)
  })

  test('DELETE /grants/me resolves before /:userId, refuses owner, and emits 4410 (never 4409) on self-leave', async () => {
    const ownerH = createSharingHarness({ callerId: OWNER_ID, generalAccess: 'invite' })
    expect((await ownerH.server.delete(`/api/documents/${DOC_ID}/grants/me`)).status).toBe(400)

    const memberH = createSharingHarness({
      callerId: EDIT_ID,
      generalAccess: 'invite',
      grants: [{ userId: EDIT_ID, role: 'edit' }]
    })
    const res = await memberH.server.delete(`/api/documents/${DOC_ID}/grants/me`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      success: true,
      data: { documentId: DOC_ID, userId: EDIT_ID, revoked: true }
    })
    expect(memberH.events).toEqual([
      `mirror:grant.delete:${EDIT_ID}`,
      `prisma:grant.revoke:${EDIT_ID}`,
      'supabase:stampLeft',
      'ws:access-changed'
    ])
    // ADR-0004 lock order: doc-access MUST precede doc-grant so revoke cannot race invite-only transitions.
    expect(memberH.lockKeys).toEqual([`doc-access:${DOC_ID}`, `doc-grant:${DOC_ID}:${EDIT_ID}`])
    expect(memberH.publishedEvents[0]).toMatchObject({
      action: 'access-changed',
      userIds: [EDIT_ID],
      readOnly: true
    })

    // Self-leave on a public edit pad emits 4410 with readOnly: false (floor remains edit).
    const publicSelfLeaveH = createSharingHarness({
      callerId: FULL_ID,
      generalAccess: 'edit',
      grants: [{ userId: FULL_ID, role: 'full' }]
    })
    expect(
      (await publicSelfLeaveH.server.delete(`/api/documents/${DOC_ID}/grants/me`)).status
    ).toBe(200)
    expect(publicSelfLeaveH.publishedEvents[0]).toMatchObject({
      action: 'access-changed',
      userIds: [FULL_ID],
      readOnly: false
    })

    // Mirror delete failure aborts before Prisma revoke (fail closed).
    const failH = createSharingHarness({
      callerId: EDIT_ID,
      generalAccess: 'invite',
      grants: [{ userId: EDIT_ID, role: 'edit' }],
      failMirrorDelete: true
    })
    expect((await failH.server.delete(`/api/documents/${DOC_ID}/grants/me`)).status).toBe(503)
    expect(failH.grants.get(EDIT_ID)?.revokedAt).toBeNull()
  })

  test('DELETE /grants/:userId enforces Full access minimum, emits 4409 on Invite only, and emits 4410 on public pads', async () => {
    const viewH = createSharingHarness({
      callerId: VIEW_ID,
      generalAccess: 'invite',
      grants: [
        { userId: VIEW_ID, role: 'view' },
        { userId: EDIT_ID, role: 'edit' }
      ]
    })
    expect((await viewH.server.delete(`/api/documents/${DOC_ID}/grants/${EDIT_ID}`)).status).toBe(
      403
    )

    const fullH = createSharingHarness({
      callerId: FULL_ID,
      generalAccess: 'invite',
      grants: [
        { userId: FULL_ID, role: 'full' },
        { userId: EDIT_ID, role: 'edit' }
      ]
    })
    expect((await fullH.server.delete(`/api/documents/${DOC_ID}/grants/${OWNER_ID}`)).status).toBe(
      400
    )

    fullH.lockKeys.length = 0
    const delRes = await fullH.server.delete(`/api/documents/${DOC_ID}/grants/${EDIT_ID}`)
    expect(delRes.status).toBe(200)
    expect(fullH.grants.get(EDIT_ID)?.revokedAt).not.toBeNull()
    expect(fullH.events).toEqual([
      `mirror:grant.delete:${EDIT_ID}`,
      `prisma:grant.revoke:${EDIT_ID}`,
      'supabase:stampLeft',
      'ws:access-removed'
    ])
    expect(fullH.lockKeys).toEqual([`doc-access:${DOC_ID}`, `doc-grant:${DOC_ID}:${EDIT_ID}`])

    // Revoking an elevated grant on a public `view` pad emits 4410 (`access-changed`, readOnly: true), never 4409.
    const publicRevokeH = createSharingHarness({
      callerId: OWNER_ID,
      generalAccess: 'view',
      grants: [{ userId: EDIT_ID, role: 'edit' }]
    })
    const publicDelRes = await publicRevokeH.server.delete(
      `/api/documents/${DOC_ID}/grants/${EDIT_ID}`
    )
    expect(publicDelRes.status).toBe(200)
    expect(publicRevokeH.publishedEvents[0]).toMatchObject({
      action: 'access-changed',
      userIds: [EDIT_ID],
      readOnly: true
    })
  })
})
