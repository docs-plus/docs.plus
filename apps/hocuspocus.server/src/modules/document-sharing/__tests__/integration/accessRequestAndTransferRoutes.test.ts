import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, test } from 'bun:test'
import { Hono, type MiddlewareHandler } from 'hono'
import type { Logger } from 'pino'

import { TestServer } from '../../../../../tests/helpers/test-server'
import type { DocumentRole, GeneralAccess } from '../../../../lib/documentAccess'
import { signOwnershipTransferToken } from '../../domain/inviteTokens'
import * as documentSharing from '../../index'
import { defaultInsertNotification } from '../../infra/sharingDirectory'
import type { MatchedEmailUser } from '../../types'
import {
  createInMemorySharingPorts,
  type InMemoryAccessRequest,
  type InMemoryOwnershipTransfer
} from '../helpers/inMemorySharingPorts'

const DOC_ID = 'DocAccessTest123456'
const OWNER_ID = '11111111-1111-4111-8111-111111111111'
const FULL_ID = '22222222-2222-4222-8222-222222222222'
const EDIT_ID = '33333333-3333-4333-8333-333333333333'
const VIEW_ID = '44444444-4444-4444-8444-444444444444'
const OUTSIDER_ID = '55555555-5555-4555-8555-555555555555'

const SECRET = 'access-request-transfer-test-secret-32'
const APP_URL = 'https://docs.plus'

const stubLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
  child: () => stubLogger
} as unknown as Logger

const EMAILS: Record<string, string> = {
  [OWNER_ID]: 'owner@example.com',
  [FULL_ID]: 'full@example.com',
  [EDIT_ID]: 'edit@example.com',
  [VIEW_ID]: 'viewer@example.com',
  [OUTSIDER_ID]: 'outsider@example.com'
}

interface HarnessOptions {
  callerId?: string | null
  callerEmail?: string | null
  isAnonymous?: boolean
  ownerId?: string | null
  generalAccess?: GeneralAccess
  aliases?: string[]
  deletedAt?: Date | null
  purged?: boolean
  grants?: Array<{
    userId: string
    role: DocumentRole
    revokedAt?: Date | null
    expiresAt?: Date | null
  }>
  accessRequests?: InMemoryAccessRequest[]
  transfers?: InMemoryOwnershipTransfer[]
  matchedUsers?: MatchedEmailUser[]
  suppressedEmails?: string[]
  invalidEmails?: string[]
  now?: Date
}

function createAccessTransferHarness(options: HarnessOptions = {}) {
  let currentNow = options.now ?? new Date('2026-12-07T12:00:00.000Z')
  let caller = {
    id: options.callerId === undefined ? OWNER_ID : options.callerId,
    email: options.callerEmail === undefined ? 'owner@example.com' : options.callerEmail,
    isAnonymous: options.isAnonymous ?? false
  }

  const ports = createInMemorySharingPorts({
    documentId: DOC_ID,
    slug: 'launch-spec',
    aliases: options.aliases ?? ['old-launch-spec'],
    title: 'Launch Spec',
    ownerId: options.ownerId === undefined ? OWNER_ID : options.ownerId,
    generalAccess: options.generalAccess ?? 'invite',
    deletedAt: options.deletedAt ?? null,
    purged: options.purged ?? false,
    grants: options.grants,
    accessRequests: options.accessRequests,
    transfers: options.transfers,
    emailForUserId: (id) => EMAILS[id] ?? null,
    matchedUsers: options.matchedUsers ?? [
      { id: FULL_ID, email: 'full@example.com', emailReenabledAt: null },
      { id: EDIT_ID, email: 'edit@example.com', emailReenabledAt: null },
      { id: OUTSIDER_ID, email: 'outsider@example.com', emailReenabledAt: null }
    ],
    suppressedEmails: options.suppressedEmails,
    invalidEmails: options.invalidEmails,
    now: () => currentNow
  })

  const requireUser: MiddlewareHandler = async (c, next) => {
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

  const optionalUser: MiddlewareHandler = async (c, next) => {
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

  const { router } = documentSharing.init({
    store: ports.store,
    directory: ports.directory,
    consumeRateLimit: ports.consumeRateLimit,
    logger: stubLogger,
    inviteLinkSecret: SECRET,
    appUrl: APP_URL,
    requireUser,
    optionalUser,
    now: () => currentNow
  })

  const app = new Hono()
  app.route('/api/documents', router)

  return {
    server: new TestServer(app),
    ports,
    setCaller: (id: string | null, email?: string | null, isAnonymous = false) => {
      caller = {
        id,
        email: email !== undefined ? email : id ? (EMAILS[id] ?? null) : null,
        isAnonymous
      }
    },
    setNow: (next: Date) => {
      currentNow = next
    }
  }
}

describe('Document access requests REST flows', () => {
  test('creates by slug or alias, notifies Owner + Full managers, deduplicates repeats, and enforces 404/409 gates', async () => {
    const h = createAccessTransferHarness({
      generalAccess: 'invite',
      grants: [
        { userId: FULL_ID, role: 'full' },
        { userId: EDIT_ID, role: 'edit' }
      ]
    })

    // Missing slug and ownerless open doc -> uniform 404.
    h.setCaller(OUTSIDER_ID)
    const missingRes = await h.server.post('/api/documents/access-requests', {
      slug: 'does-not-exist',
      requestedRole: 'edit'
    })
    expect(missingRes.status).toBe(404)

    const openHarness = createAccessTransferHarness({ ownerId: null, generalAccess: 'edit' })
    openHarness.setCaller(OUTSIDER_ID)
    const openRes = await openHarness.server.post('/api/documents/access-requests', {
      slug: 'launch-spec',
      requestedRole: 'edit'
    })
    expect(openRes.status).toBe(404)

    // Caller who already has edit access requesting edit -> 409 ALREADY_HAS_ACCESS.
    h.setCaller(EDIT_ID)
    const alreadyRes = await h.server.post('/api/documents/access-requests', {
      slug: 'launch-spec',
      requestedRole: 'edit'
    })
    expect(alreadyRes.status).toBe(409)
    expect((await alreadyRes.json()).error.code).toBe('ALREADY_HAS_ACCESS')

    // Outsider requests access via old link name (DocumentSlugAlias).
    h.setCaller(OUTSIDER_ID)
    const createRes = await h.server.post('/api/documents/access-requests', {
      slug: 'old-launch-spec',
      requestedRole: 'edit',
      message: 'Need to edit the timeline.'
    })
    expect(createRes.status).toBe(200)
    const created = (await createRes.json()).data
    expect(created.status).toBe('pending')
    expect(created.requestedRole).toBe('edit')

    // Owner + Full access manager both notified via bell (?share=requests) and email; Edit grantee is not.
    expect(h.ports.notifications.map((n) => n.recipientUserId).sort()).toEqual(
      [OWNER_ID, FULL_ID].sort()
    )
    expect(h.ports.notifications.every((n) => n.type === 'access_request')).toBe(true)
    expect(
      h.ports.notifications.every((n) => n.actionUrl === `${APP_URL}/launch-spec?share=requests`)
    ).toBe(true)
    expect(h.ports.queuedAccessRequestEmails.map((e) => e.request.recipientUserId).sort()).toEqual(
      [OWNER_ID, FULL_ID].sort()
    )

    // Repeating the request is idempotent and does NOT spam managers again.
    const repeatRes = await h.server.post('/api/documents/access-requests', {
      slug: 'launch-spec',
      requestedRole: 'comment'
    })
    expect(repeatRes.status).toBe(200)
    expect((await repeatRes.json()).data.id).toBe(created.id)
    expect(h.ports.notifications).toHaveLength(2)
    expect(h.ports.queuedAccessRequestEmails).toHaveLength(2)
  })

  test('lists pending requests for Owner/Full only, approves with optional role override, and guards double-handle 409', async () => {
    const h = createAccessTransferHarness({
      generalAccess: 'view',
      grants: [
        { userId: FULL_ID, role: 'full' },
        { userId: EDIT_ID, role: 'edit' }
      ]
    })

    // Public viewer can request upgrade to edit.
    h.setCaller(VIEW_ID)
    const createRes = await h.server.post('/api/documents/access-requests', {
      slug: 'launch-spec',
      requestedRole: 'edit'
    })
    expect(createRes.status).toBe(200)
    const requestId = (await createRes.json()).data.id as string

    // Edit user cannot list pending access requests and does not see them in GET /people.
    h.setCaller(EDIT_ID)
    expect((await h.server.get(`/api/documents/${DOC_ID}/access-requests`)).status).toBe(403)
    const editPeople = await h.server.get(`/api/documents/${DOC_ID}/people`)
    expect(editPeople.status).toBe(200)
    expect((await editPeople.json()).data.accessRequests).toBeUndefined()

    // Full access manager sees pending requests in both endpoints and approves with role override (`comment`).
    h.setCaller(FULL_ID)
    const listRes = await h.server.get(`/api/documents/${DOC_ID}/access-requests`)
    expect(listRes.status).toBe(200)
    const listed = (await listRes.json()).data.accessRequests
    expect(listed).toHaveLength(1)
    expect(listed[0].requesterUserId).toBe(VIEW_ID)
    expect(listed[0].email).toBe('viewer@example.com')

    const peopleRes = await h.server.get(`/api/documents/${DOC_ID}/people`)
    expect((await peopleRes.json()).data.accessRequests).toHaveLength(1)

    const approveRes = await h.server.post(
      `/api/documents/${DOC_ID}/access-requests/${requestId}/approve`,
      { role: 'comment' }
    )
    expect(approveRes.status).toBe(200)
    expect((await approveRes.json()).data).toEqual({
      id: requestId,
      documentId: DOC_ID,
      requesterUserId: VIEW_ID,
      role: 'comment',
      status: 'approved'
    })
    expect(h.ports.grants.get(VIEW_ID)?.role).toBe('comment')
    expect(h.ports.queuedAccessRequestOutcomeEmails).toHaveLength(1)
    expect(h.ports.queuedAccessRequestOutcomeEmails[0]!.request.outcome).toBe('approved')
    expect(h.ports.queuedAccessRequestOutcomeEmails[0]!.request.grantedRole).toBe('comment')

    // Second approve or decline on an already-handled request -> 409 ALREADY_HANDLED.
    const secondApprove = await h.server.post(
      `/api/documents/${DOC_ID}/access-requests/${requestId}/approve`,
      {}
    )
    expect(secondApprove.status).toBe(409)
    expect((await secondApprove.json()).error.code).toBe('ALREADY_HANDLED')
  })

  test('decline enforces 7-day 429 COOLDOWN_ACTIVE with Retry-After and cooldownUntil, then allows retry after expiry', async () => {
    const start = new Date('2026-12-07T12:00:00.000Z')
    const h = createAccessTransferHarness({ generalAccess: 'invite', now: start })

    h.setCaller(OUTSIDER_ID)
    const reqRes = await h.server.post('/api/documents/access-requests', {
      slug: 'launch-spec',
      requestedRole: 'view'
    })
    const requestId = (await reqRes.json()).data.id as string

    h.setCaller(OWNER_ID)
    const declineRes = await h.server.post(
      `/api/documents/${DOC_ID}/access-requests/${requestId}/decline`,
      {}
    )
    expect(declineRes.status).toBe(200)
    const declined = (await declineRes.json()).data
    expect(declined.status).toBe('declined')
    expect(declined.cooldownUntil).toBe('2026-12-14T12:00:00.000Z')
    expect(h.ports.queuedAccessRequestOutcomeEmails[0]!.request.outcome).toBe('declined')

    // Outsider immediately re-requesting gets 429 COOLDOWN_ACTIVE + Retry-After + cooldownUntil.
    h.setCaller(OUTSIDER_ID)
    const blockedRes = await h.server.post('/api/documents/access-requests', {
      slug: 'launch-spec',
      requestedRole: 'view'
    })
    expect(blockedRes.status).toBe(429)
    expect(Number(blockedRes.headers.get('Retry-After'))).toBeGreaterThan(0)
    const blockedBody = await blockedRes.json()
    expect(blockedBody.error.code).toBe('COOLDOWN_ACTIVE')
    expect(blockedBody.cooldownUntil).toBe('2026-12-14T12:00:00.000Z')
    expect(blockedBody.error.details.cooldownUntil).toBe('2026-12-14T12:00:00.000Z')

    // Advance clock past 7 days -> re-request succeeds cleanly.
    h.setNow(new Date('2026-12-14T12:00:01.000Z'))
    const retryRes = await h.server.post('/api/documents/access-requests', {
      slug: 'launch-spec',
      requestedRole: 'view'
    })
    expect(retryRes.status).toBe(200)
  })
})

describe('Grant expiresAt & privacy scoping', () => {
  test('PATCH /grants/:userId sets, preserves when omitted, clears on null, validates bounds, and scopes GET /people visibility', async () => {
    const start = new Date('2026-12-07T12:00:00.000Z')
    const futureIso = '2026-12-20T23:59:00.000Z'
    const h = createAccessTransferHarness({
      generalAccess: 'invite',
      grants: [
        { userId: FULL_ID, role: 'full' },
        { userId: EDIT_ID, role: 'edit' },
        { userId: VIEW_ID, role: 'view' }
      ],
      now: start
    })

    // Reject past date and >366d future date.
    h.setCaller(OWNER_ID)
    expect(
      (
        await h.server.patch(`/api/documents/${DOC_ID}/grants/${EDIT_ID}`, {
          role: 'edit',
          expiresAt: '2026-12-06T00:00:00.000Z'
        })
      ).status
    ).toBe(400)
    expect(
      (
        await h.server.patch(`/api/documents/${DOC_ID}/grants/${EDIT_ID}`, {
          role: 'edit',
          expiresAt: '2028-01-01T00:00:00.000Z'
        })
      ).status
    ).toBe(400)

    // Set valid future expiry.
    const setRes = await h.server.patch(`/api/documents/${DOC_ID}/grants/${EDIT_ID}`, {
      role: 'comment',
      expiresAt: futureIso
    })
    expect(setRes.status).toBe(200)
    expect((await setRes.json()).data.expiresAt).toBe(futureIso)

    // Role change with expiresAt omitted preserves existing active expiry.
    const keepRes = await h.server.patch(`/api/documents/${DOC_ID}/grants/${EDIT_ID}`, {
      role: 'edit'
    })
    expect(keepRes.status).toBe(200)
    expect((await keepRes.json()).data.expiresAt).toBe(futureIso)

    // GET /people visibility: Manager sees EDIT_ID expiry; EDIT_ID sees own expiry; VIEW_ID sees null for EDIT_ID.
    h.setCaller(FULL_ID)
    const managerGrants = (await (await h.server.get(`/api/documents/${DOC_ID}/people`)).json())
      .data.grants as Array<{ userId: string; expiresAt: string | null }>
    expect(managerGrants.find((g) => g.userId === EDIT_ID)?.expiresAt).toBe(futureIso)

    h.setCaller(EDIT_ID)
    const selfGrants = (await (await h.server.get(`/api/documents/${DOC_ID}/people`)).json()).data
      .grants as Array<{ userId: string; expiresAt: string | null }>
    expect(selfGrants.find((g) => g.userId === EDIT_ID)?.expiresAt).toBe(futureIso)

    h.setCaller(VIEW_ID)
    const peerGrants = (await (await h.server.get(`/api/documents/${DOC_ID}/people`)).json()).data
      .grants as Array<{ userId: string; expiresAt: string | null }>
    expect(peerGrants.find((g) => g.userId === EDIT_ID)?.expiresAt).toBeNull()

    // Explicit null clears expiry.
    h.setCaller(OWNER_ID)
    const clearRes = await h.server.patch(`/api/documents/${DOC_ID}/grants/${EDIT_ID}`, {
      role: 'edit',
      expiresAt: null
    })
    expect(clearRes.status).toBe(200)
    expect((await clearRes.json()).data.expiresAt).toBeNull()
  })
})

describe('Accept-required ownership transfer (in-pad & /invite#dpt_)', () => {
  test('creates transfer (zero dpt_ in bell/queue), scopes pendingTransfer on /people, cancels, and closes expired transfers', async () => {
    const start = new Date('2026-12-07T12:00:00.000Z')
    const h = createAccessTransferHarness({
      generalAccess: 'invite',
      grants: [
        { userId: FULL_ID, role: 'full' },
        { userId: EDIT_ID, role: 'edit' }
      ],
      suppressedEmails: ['bounced@example.com'],
      now: start
    })

    // Full access manager cannot initiate transfer (owner-only).
    h.setCaller(FULL_ID)
    expect(
      (
        await h.server.post(`/api/documents/${DOC_ID}/ownership-transfer`, {
          targetUserId: EDIT_ID
        })
      ).status
    ).toBe(403)

    // Owner cannot self-transfer, send both targetUserId and email, or transfer to a suppressed target.
    h.setCaller(OWNER_ID)
    expect(
      (
        await h.server.post(`/api/documents/${DOC_ID}/ownership-transfer`, {
          targetUserId: OWNER_ID
        })
      ).status
    ).toBe(400)
    expect(
      (
        await h.server.post(`/api/documents/${DOC_ID}/ownership-transfer`, {
          targetUserId: EDIT_ID,
          email: 'edit@example.com'
        })
      ).status
    ).toBe(400)
    expect(
      (
        await h.server.post(`/api/documents/${DOC_ID}/ownership-transfer`, {
          email: 'bounced@example.com'
        })
      ).status
    ).toBe(400)
    const suppressedUserHarness = createAccessTransferHarness({
      generalAccess: 'invite',
      grants: [{ userId: EDIT_ID, role: 'edit' }],
      suppressedEmails: ['edit@example.com'],
      now: start
    })
    suppressedUserHarness.setCaller(OWNER_ID)
    expect(
      (
        await suppressedUserHarness.server.post(`/api/documents/${DOC_ID}/ownership-transfer`, {
          targetUserId: EDIT_ID
        })
      ).status
    ).toBe(400)

    // Owner initiates transfer to EDIT_ID.
    const createRes = await h.server.post(`/api/documents/${DOC_ID}/ownership-transfer`, {
      targetUserId: EDIT_ID
    })
    expect(createRes.status).toBe(200)
    const transfer = (await createRes.json()).data
    expect(transfer.toUserId).toBe(EDIT_ID)
    expect(transfer.toEmail).toBe('edit@example.com')

    // Security invariant: bell notification actionUrl is absolute and never carries a dpt_ token, nor does the email job payload.
    expect(h.ports.notifications).toHaveLength(1)
    expect(h.ports.notifications[0]!.type).toBe('invitation')
    expect(h.ports.notifications[0]!.actionUrl).toBe(`${APP_URL}/launch-spec`)
    expect(h.ports.notifications[0]!.actionUrl).not.toContain('dpt_')
    expect(h.ports.queuedOwnershipTransferEmails).toHaveLength(1)
    expect(JSON.stringify(h.ports.queuedOwnershipTransferEmails[0]!.request)).not.toContain('dpt_')

    // Duplicate transfer while active -> 409 TRANSFER_ALREADY_PENDING.
    const dupRes = await h.server.post(`/api/documents/${DOC_ID}/ownership-transfer`, {
      targetUserId: FULL_ID
    })
    expect(dupRes.status).toBe(409)
    expect((await dupRes.json()).error.code).toBe('TRANSFER_ALREADY_PENDING')

    // /people pendingTransfer visibility: Owner sees isRecipient=false, EDIT_ID sees isRecipient=true, FULL_ID bystander sees null/undefined.
    const ownerPeople = (await (await h.server.get(`/api/documents/${DOC_ID}/people`)).json()).data
    expect(ownerPeople.pendingTransfer?.id).toBe(transfer.id)
    expect(ownerPeople.pendingTransfer?.isRecipient).toBe(false)

    h.setCaller(EDIT_ID)
    const recipientPeople = (await (await h.server.get(`/api/documents/${DOC_ID}/people`)).json())
      .data
    expect(recipientPeople.pendingTransfer?.id).toBe(transfer.id)
    expect(recipientPeople.pendingTransfer?.isRecipient).toBe(true)

    h.setCaller(FULL_ID)
    const bystanderPeople = (await (await h.server.get(`/api/documents/${DOC_ID}/people`)).json())
      .data
    expect(bystanderPeople.pendingTransfer ?? null).toBeNull()

    // Owner cancels -> sends cancelled email and clears pendingTransfer.
    h.setCaller(OWNER_ID)
    const cancelRes = await h.server.delete(`/api/documents/${DOC_ID}/ownership-transfer`)
    expect(cancelRes.status).toBe(200)
    expect(h.ports.queuedOwnershipTransferStatusEmails).toHaveLength(1)
    expect(h.ports.queuedOwnershipTransferStatusEmails[0]!.request.status).toBe('cancelled')

    // Expired-but-unclosed transfer does not block a fresh transfer after 7 days.
    const secondRes = await h.server.post(`/api/documents/${DOC_ID}/ownership-transfer`, {
      email: 'new-owner@example.com'
    })
    expect(secondRes.status).toBe(200)
    h.setNow(new Date('2026-12-15T12:00:01.000Z'))
    const afterExpiryRes = await h.server.post(`/api/documents/${DOC_ID}/ownership-transfer`, {
      targetUserId: FULL_ID
    })
    expect(afterExpiryRes.status).toBe(200)
  })

  test('dpt_ invite preview/redeem/decline enforce exact verified email, 410 on trashed, atomic swap + full retention, and status emails', async () => {
    const h = createAccessTransferHarness({
      generalAccess: 'invite',
      grants: [{ userId: FULL_ID, role: 'full' }]
    })

    // Create transfer to FULL_ID.
    h.setCaller(OWNER_ID)
    const createRes = await h.server.post(`/api/documents/${DOC_ID}/ownership-transfer`, {
      targetUserId: FULL_ID
    })
    const transferId = (await createRes.json()).data.id as string
    const token = signOwnershipTransferToken(transferId, SECRET)

    // Preview by wrong signed-in account flags emailMismatch=true and allowMismatchClaim=false.
    h.setCaller(OUTSIDER_ID)
    const mismatchPreview = await h.server.post('/api/documents/invites/preview', { token })
    expect(mismatchPreview.status).toBe(200)
    const previewData = (await mismatchPreview.json()).data
    expect(previewData).toMatchObject({
      kind: 'transfer',
      documentId: DOC_ID,
      role: 'owner',
      email: 'full@example.com',
      emailMismatch: true,
      allowMismatchClaim: false
    })

    // Redeem or decline by wrong email -> 403 EMAIL_MISMATCH_FORBIDDEN even with confirmMismatch=true.
    const wrongRedeem = await h.server.post('/api/documents/invites/redeem', {
      token,
      confirmMismatch: true
    })
    expect(wrongRedeem.status).toBe(403)
    const wrongRedeemBody = await wrongRedeem.json()
    expect(wrongRedeemBody.error.code).toBe('EMAIL_MISMATCH_FORBIDDEN')
    expect(wrongRedeemBody.error.message).not.toContain('Full access invitations')

    const wrongDecline = await h.server.post('/api/documents/invites/decline', { token })
    expect(wrongDecline.status).toBe(403)
    const wrongDeclineBody = await wrongDecline.json()
    expect(wrongDeclineBody.error.code).toBe('EMAIL_MISMATCH_FORBIDDEN')
    expect(wrongDeclineBody.error.message).toContain('Ownership transfer')

    // Trashed document returns 410 DOCUMENT_UNAVAILABLE on redeem.
    h.ports.doc.deletedAt = new Date('2026-12-07T12:01:00.000Z')
    h.setCaller(FULL_ID)
    const trashedRedeem = await h.server.post('/api/documents/invites/redeem', { token })
    expect(trashedRedeem.status).toBe(410)
    expect((await trashedRedeem.json()).error.code).toBe('DOCUMENT_UNAVAILABLE')
    h.ports.doc.deletedAt = null

    // Matching recipient redeems dpt_ token -> becomes owner, old owner retained as full, event published, accepted email sent.
    const okRedeem = await h.server.post('/api/documents/invites/redeem', { token })
    expect(okRedeem.status).toBe(200)
    expect((await okRedeem.json()).data).toEqual({
      status: 'granted',
      documentId: DOC_ID,
      slug: 'launch-spec',
      role: 'owner'
    })
    expect(h.ports.doc.ownerId).toBe(FULL_ID)
    expect(h.ports.grants.get(FULL_ID)).toBeUndefined()
    expect(h.ports.grants.get(OWNER_ID)?.role).toBe('full')
    expect(h.ports.publishedEvents.at(-1)?.action).toBe('ownership-transferred')
    expect(h.ports.queuedOwnershipTransferStatusEmails.at(-1)?.request.status).toBe('accepted')
    // Atomicity invariant: additive old-owner full grant mirror MUST precede ownership swap mirror.
    const upsertIdx = h.ports.events.indexOf(`mirror:grant.upsert:${OWNER_ID}`)
    const swapIdx = h.ports.events.indexOf(`mirror:doc:transfer:${FULL_ID}`)
    const deleteIdx = h.ports.events.indexOf(`mirror:grant.delete:${FULL_ID}`)
    expect(upsertIdx).toBeGreaterThanOrEqual(0)
    expect(swapIdx).toBeGreaterThan(upsertIdx)
    expect(deleteIdx).toBeGreaterThan(swapIdx)
  })

  test('in-pad accept and decline routes enforce recipient email and settle transfer cleanly', async () => {
    const h = createAccessTransferHarness({
      generalAccess: 'invite',
      grants: [
        { userId: FULL_ID, role: 'full' },
        { userId: EDIT_ID, role: 'edit' }
      ]
    })

    // Transfer to EDIT_ID -> EDIT_ID declines in-pad -> declined status email sent to OWNER_ID.
    h.setCaller(OWNER_ID)
    await h.server.post(`/api/documents/${DOC_ID}/ownership-transfer`, { targetUserId: EDIT_ID })

    h.setCaller(FULL_ID)
    expect(
      (await h.server.post(`/api/documents/${DOC_ID}/ownership-transfer/decline`, {})).status
    ).toBe(403)

    h.setCaller(EDIT_ID)
    const declineRes = await h.server.post(
      `/api/documents/${DOC_ID}/ownership-transfer/decline`,
      {}
    )
    expect(declineRes.status).toBe(200)
    expect((await declineRes.json()).data).toEqual({ status: 'declined', documentId: DOC_ID })
    expect(h.ports.queuedOwnershipTransferStatusEmails.at(-1)?.request.status).toBe('declined')

    // New transfer to FULL_ID -> FULL_ID accepts in-pad -> ownership swaps cleanly.
    h.setCaller(OWNER_ID)
    await h.server.post(`/api/documents/${DOC_ID}/ownership-transfer`, { targetUserId: FULL_ID })

    h.setCaller(FULL_ID)
    const acceptRes = await h.server.post(`/api/documents/${DOC_ID}/ownership-transfer/accept`, {})
    expect(acceptRes.status).toBe(200)
    expect((await acceptRes.json()).data).toEqual({
      status: 'accepted',
      documentId: DOC_ID,
      slug: 'launch-spec',
      ownerId: FULL_ID
    })
    expect(h.ports.doc.ownerId).toBe(FULL_ID)
    expect(h.ports.grants.get(OWNER_ID)?.role).toBe('full')
    expect(h.ports.queuedOwnershipTransferStatusEmails.at(-1)?.request.status).toBe('accepted')
  })

  test('non-owner ownership transfer returns 403 before rate limiting or any directory/MX/suppression lookup', async () => {
    const h = createAccessTransferHarness({
      generalAccess: 'invite',
      grants: [{ userId: FULL_ID, role: 'full' }],
      suppressedEmails: ['bounced@example.com']
    })

    let directoryOrMxCalls = 0
    h.ports.directory.getUserEmails = async () => {
      directoryOrMxCalls += 1
      return new Map()
    }
    h.ports.directory.lookupUsersByEmail = async () => {
      directoryOrMxCalls += 1
      return new Map()
    }
    h.ports.directory.validateEmails = async () => {
      directoryOrMxCalls += 1
      return new Map()
    }
    h.ports.directory.getSuppressedEmails = async () => {
      directoryOrMxCalls += 1
      return new Set()
    }

    // Both an outsider and a Full-access non-owner are refused BEFORE any lookup or rate-limit charge.
    for (const actor of [OUTSIDER_ID, FULL_ID]) {
      h.setCaller(actor)
      for (const body of [{ email: 'bounced@example.com' }, { targetUserId: EDIT_ID }]) {
        const res = await h.server.post(`/api/documents/${DOC_ID}/ownership-transfer`, body)
        expect(res.status).toBe(403)
      }
    }
    expect(directoryOrMxCalls).toBe(0)
  })

  test('defaultInsertNotification writes exact public.notifications schema columns (receiver_user_id, no workspace_id)', async () => {
    const inserted: Array<{ table: string; row: Record<string, unknown> }> = []
    const stubClient = {
      from: (table: string) => ({
        insert: async (row: Record<string, unknown>) => {
          inserted.push({ table, row })
          return { error: null }
        }
      })
    } as unknown as SupabaseClient

    await defaultInsertNotification(
      {
        recipientUserId: OWNER_ID,
        senderUserId: OUTSIDER_ID,
        type: 'access_request',
        workspaceId: DOC_ID,
        messagePreview: 'requested Can edit access',
        actionUrl: `${APP_URL}/launch-spec?share=requests`
      },
      stubClient
    )

    expect(inserted).toHaveLength(1)
    expect(inserted[0]!.table).toBe('notifications')
    expect(inserted[0]!.row).toEqual({
      receiver_user_id: OWNER_ID,
      sender_user_id: OUTSIDER_ID,
      type: 'access_request',
      channel_id: null,
      message_id: null,
      message_preview: 'requested Can edit access',
      action_url: `${APP_URL}/launch-spec?share=requests`
    })
    expect(inserted[0]!.row).not.toHaveProperty('recipient_user_id')
    expect(inserted[0]!.row).not.toHaveProperty('workspace_id')
  })

  test('revoking a collaborator auto-cancels email-only transfers and queues cancelled email (even if email lookup fails on plain revoke)', async () => {
    const start = new Date('2026-12-07T12:00:00.000Z')
    const h = createAccessTransferHarness({
      generalAccess: 'invite',
      grants: [
        { userId: EDIT_ID, role: 'edit' },
        { userId: VIEW_ID, role: 'view' }
      ],
      now: start
    })

    // Seed an email-only pending ownership transfer (`toUserId: null`) addressed to EDIT_ID's email (mixed case).
    h.ports.transfers.set('tr-email-only', {
      id: 'tr-email-only',
      documentId: DOC_ID,
      fromOwnerId: OWNER_ID,
      toUserId: null,
      toEmail: 'EDIT@example.com',
      expiresAt: new Date('2026-12-14T12:00:00.000Z'),
      acceptedAt: null,
      declinedAt: null,
      cancelledAt: null,
      createdAt: start
    })

    h.setCaller(OWNER_ID)
    const revokeRes = await h.server.delete(`/api/documents/${DOC_ID}/grants/${EDIT_ID}`)
    expect(revokeRes.status).toBe(200)
    expect(h.ports.transfers.get('tr-email-only')?.cancelledAt).toEqual(start)
    expect(h.ports.queuedOwnershipTransferStatusEmails).toHaveLength(1)
    expect(h.ports.queuedOwnershipTransferStatusEmails[0]!.request).toMatchObject({
      transferId: 'tr-email-only',
      recipientEmail: 'EDIT@example.com',
      documentId: DOC_ID,
      status: 'cancelled'
    })

    // Transient getUserEmails failure must NEVER block revoking a collaborator's grant.
    h.ports.directory.getUserEmails = async () => {
      throw new Error('supabase auth blip')
    }
    const revokeRes2 = await h.server.delete(`/api/documents/${DOC_ID}/grants/${VIEW_ID}`)
    expect(revokeRes2.status).toBe(200)
    expect(h.ports.grants.get(VIEW_ID)?.revokedAt).toEqual(start)
  })

  test('re-upserting an expired grant without expiresAt clears stale expiry and invite-only keeps active timed grant expiresAt', async () => {
    const start = new Date('2026-12-07T12:00:00.000Z')
    const expiredAt = new Date('2026-12-07T11:00:00.000Z')
    const futureExpiry = new Date('2026-12-20T12:00:00.000Z')
    const h = createAccessTransferHarness({
      generalAccess: 'view',
      grants: [
        { userId: EDIT_ID, role: 'edit', expiresAt: expiredAt },
        { userId: VIEW_ID, role: 'comment', expiresAt: futureExpiry }
      ],
      now: start
    })

    h.setCaller(OWNER_ID)
    // Re-granting EDIT_ID without explicit expiresAt must clear expiredAt instead of resurrecting it.
    const regrantRes = await h.server.patch(`/api/documents/${DOC_ID}/grants/${EDIT_ID}`, {
      role: 'edit'
    })
    expect(regrantRes.status).toBe(200)
    expect((await regrantRes.json()).data.expiresAt).toBeNull()
    expect(h.ports.grants.get(EDIT_ID)?.expiresAt).toBeNull()

    // Transitioning Public -> Invite only while keeping VIEW_ID preserves VIEW_ID's active expiresAt.
    const inviteOnlyRes = await h.server.post(`/api/documents/${DOC_ID}/invite-only`, {
      keep: [{ userId: VIEW_ID, role: 'edit' }]
    })
    expect(inviteOnlyRes.status).toBe(200)
    expect(h.ports.grants.get(VIEW_ID)?.role).toBe('edit')
    expect(h.ports.grants.get(VIEW_ID)?.expiresAt).toEqual(futureExpiry)
  })
})
