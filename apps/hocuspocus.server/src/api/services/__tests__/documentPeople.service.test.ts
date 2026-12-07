import { describe, expect, test } from 'bun:test'
import { Hono, type MiddlewareHandler } from 'hono'
import type { Logger } from 'pino'

import { createMockPrisma, TestServer } from '../../../../tests/helpers/test-server'
import { AppError } from '../../../lib/errors'
import type { ProfileLite } from '../../../lib/profiles'
import * as documentSharing from '../../../modules/document-sharing'
import { loadEditorsAndVisitors, type WorkspaceMemberVisitRow } from '../documentPeople.service'

const OWNER_ID = '11111111-1111-4111-8111-111111111111'
const EDITOR_ID = '22222222-2222-4222-8222-222222222222'
const VISITOR_NEWER = '33333333-3333-4333-8333-333333333333'
const VISITOR_OLDER = '44444444-4444-4444-8444-444444444444'
const DOC_ID = 'DocMixedCase1234567'

const PROFILES: Record<string, ProfileLite> = {
  [OWNER_ID]: {
    id: OWNER_ID,
    avatar_url: null,
    avatar_updated_at: null,
    full_name: 'Owner Name',
    display_name: 'Owner'
  },
  [EDITOR_ID]: {
    id: EDITOR_ID,
    avatar_url: null,
    avatar_updated_at: null,
    full_name: 'Editor Name',
    display_name: 'Editor'
  },
  [VISITOR_NEWER]: {
    id: VISITOR_NEWER,
    avatar_url: null,
    avatar_updated_at: null,
    full_name: 'Newer Visitor',
    display_name: 'Newer'
  },
  [VISITOR_OLDER]: {
    id: VISITOR_OLDER,
    avatar_url: null,
    avatar_updated_at: null,
    full_name: 'Older Visitor',
    display_name: 'Older'
  }
}

const MEMBERS: WorkspaceMemberVisitRow[] = [
  { member_id: OWNER_ID, created_at: '2026-12-01T10:00:00.000Z', updated_at: null },
  {
    member_id: EDITOR_ID,
    created_at: '2026-12-01T11:00:00.000Z',
    updated_at: '2026-12-05T11:00:00.000Z'
  },
  {
    member_id: VISITOR_OLDER,
    created_at: '2026-12-02T10:00:00.000Z',
    updated_at: null
  },
  {
    member_id: VISITOR_NEWER,
    created_at: '2026-12-01T09:00:00.000Z',
    updated_at: '2026-12-06T12:00:00.000Z'
  }
]

const stubAuth =
  (userId: string, isAnonymous = false): MiddlewareHandler =>
  async (c, next) => {
    c.set('user', { sub: userId, email: `${userId}@example.test`, is_anonymous: isAnonymous })
    c.set('userId', userId)
    await next()
  }

interface PeopleHarnessOptions {
  callerId: string
  isAnonymous?: boolean
  doc?: {
    documentId: string
    ownerId: string | null
    isPrivate: boolean
    deletedAt: Date | null
  } | null
  editorRows?: { userId: string; lastEditAt: Date }[]
  members?: WorkspaceMemberVisitRow[]
  membersError?: Error
}

const createPeopleHarness = (options: PeopleHarnessOptions) => {
  const prisma = createMockPrisma() as any
  const requestedProfileIds: string[][] = []
  let requestedMembersDocId: string | null = null

  prisma.documentMetadata.findUnique = async () =>
    options.doc === undefined
      ? { documentId: DOC_ID, ownerId: OWNER_ID, isPrivate: false, deletedAt: null }
      : options.doc

  prisma.documentEditor = {
    findMany: async () =>
      options.editorRows ?? [
        { userId: EDITOR_ID, lastEditAt: new Date('2026-12-06T15:00:00.000Z') }
      ]
  }

  const stubLogger = {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    child: () => stubLogger
  } as unknown as Logger

  const auth = stubAuth(options.callerId, options.isAnonymous ?? false)
  const app = new Hono()
  app.route(
    '/api/documents',
    documentSharing.init({
      prisma,
      logger: stubLogger,
      requireUser: auth,
      getOwnerProfiles: async (ids) => {
        requestedProfileIds.push(ids)
        return ids.map((id) => PROFILES[id]).filter((p): p is ProfileLite => Boolean(p))
      },
      getWorkspaceMembers: async (documentId) => {
        requestedMembersDocId = documentId
        if (options.membersError) throw options.membersError
        return options.members ?? MEMBERS
      },
      getUserEmails: async () => new Map()
    }).router
  )

  return {
    server: new TestServer(app),
    requestedProfileIds,
    getRequestedMembersDocId: () => requestedMembersDocId
  }
}

describe('GET /api/documents/:documentId/people', () => {
  test('omits visitors property for a non-owner while returning visitorCount and editors', async () => {
    const { server, requestedProfileIds, getRequestedMembersDocId } = createPeopleHarness({
      callerId: EDITOR_ID
    })

    const response = await server.get(`/api/documents/${DOC_ID}/people`)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(getRequestedMembersDocId()).toBe(DOC_ID)
    expect(body.success).toBe(true)
    expect(body.data.visitorCount).toBe(2)
    expect('visitors' in body.data).toBe(false)
    expect(body.data.visitors).toBeUndefined()
    // Non-owner must not trigger visitor profile lookups either.
    expect(requestedProfileIds.flat()).not.toContain(VISITOR_NEWER)
    expect(requestedProfileIds.flat()).not.toContain(VISITOR_OLDER)
    // Owner is always listed first even with zero edits.
    expect(body.data.editors).toEqual([
      {
        userId: OWNER_ID,
        profile: PROFILES[OWNER_ID],
        lastEditAt: null,
        isOwner: true
      },
      {
        userId: EDITOR_ID,
        profile: PROFILES[EDITOR_ID],
        lastEditAt: '2026-12-06T15:00:00.000Z',
        isOwner: false
      }
    ])
    expect(body.data.lastEdit).toEqual({
      userId: EDITOR_ID,
      profile: PROFILES[EDITOR_ID],
      lastEditAt: '2026-12-06T15:00:00.000Z'
    })
  })

  test('includes sorted visitors for the document owner', async () => {
    const { server } = createPeopleHarness({
      callerId: OWNER_ID,
      editorRows: [
        { userId: EDITOR_ID, lastEditAt: new Date('2026-12-05T10:00:00.000Z') },
        { userId: OWNER_ID, lastEditAt: new Date('2026-12-07T08:00:00.000Z') }
      ]
    })

    const response = await server.get(`/api/documents/${DOC_ID}/people`)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.data.visitorCount).toBe(2)
    expect(body.data.visitors).toEqual([
      {
        userId: VISITOR_NEWER,
        profile: PROFILES[VISITOR_NEWER],
        lastSeenAt: '2026-12-06T12:00:00.000Z'
      },
      {
        userId: VISITOR_OLDER,
        profile: PROFILES[VISITOR_OLDER],
        lastSeenAt: '2026-12-02T10:00:00.000Z'
      }
    ])
    expect(body.data.lastEdit).toEqual({
      userId: OWNER_ID,
      profile: PROFILES[OWNER_ID],
      lastEditAt: '2026-12-07T08:00:00.000Z'
    })
    expect(body.data.editors[0]).toMatchObject({ userId: OWNER_ID, isOwner: true })
  })

  test('returns 404 for missing or soft-deleted documents', async () => {
    const missing = createPeopleHarness({ callerId: OWNER_ID, doc: null })
    expect((await missing.server.get(`/api/documents/${DOC_ID}/people`)).status).toBe(404)

    const trashed = createPeopleHarness({
      callerId: OWNER_ID,
      doc: {
        documentId: DOC_ID,
        ownerId: OWNER_ID,
        isPrivate: false,
        deletedAt: new Date('2026-12-01T00:00:00.000Z')
      }
    })
    expect((await trashed.server.get(`/api/documents/${DOC_ID}/people`)).status).toBe(404)
  })

  test('enforces resolveDocumentAccess on private documents', async () => {
    const privateDoc = { documentId: DOC_ID, ownerId: OWNER_ID, isPrivate: true, deletedAt: null }

    const denied = createPeopleHarness({ callerId: EDITOR_ID, doc: privateDoc })
    const deniedRes = await denied.server.get(`/api/documents/${DOC_ID}/people`)
    expect(deniedRes.status).toBe(403)
    expect((await deniedRes.json()).access).toBe('denied')

    const anon = createPeopleHarness({ callerId: OWNER_ID, isAnonymous: true, doc: privateDoc })
    const anonRes = await anon.server.get(`/api/documents/${DOC_ID}/people`)
    expect(anonRes.status).toBe(403)
    expect((await anonRes.json()).access).toBe('sign-in-required')

    const owner = createPeopleHarness({ callerId: OWNER_ID, doc: privateDoc })
    const ownerRes = await owner.server.get(`/api/documents/${DOC_ID}/people`)
    expect(ownerRes.status).toBe(200)
    expect((await ownerRes.json()).data.visitors).toHaveLength(2)
  })

  test('returns 503 when workspace_members lookup fails', async () => {
    const { server } = createPeopleHarness({
      callerId: OWNER_ID,
      membersError: new AppError('Document people are unavailable', 503, 'SERVICE_UNAVAILABLE')
    })

    const res = await server.get(`/api/documents/${DOC_ID}/people`)
    const body = await res.json()
    expect(res.status).toBe(503)
    expect(body.error.code).toBe('SERVICE_UNAVAILABLE')
  })
})

describe('loadEditorsAndVisitors', () => {
  test('returns lastEdit null and keeps owner first when no named edits exist', async () => {
    const prisma = {
      documentEditor: { findMany: async () => [] }
    } as any

    const result = await loadEditorsAndVisitors(
      prisma,
      { documentId: DOC_ID, ownerId: OWNER_ID, includeVisitors: false },
      {
        getOwnerProfiles: async (ids) => ids.map((id) => PROFILES[id]).filter(Boolean),
        getWorkspaceMembers: async () => MEMBERS
      }
    )

    expect(result.lastEdit).toBeNull()
    expect(result.editors).toEqual([
      { userId: OWNER_ID, profile: PROFILES[OWNER_ID], lastEditAt: null, isOwner: true }
    ])
    // Editor with no DocumentEditor row counts as a visitor (3 members other than owner).
    expect(result.visitorCount).toBe(3)
    expect('visitors' in result).toBe(false)
  })
})
