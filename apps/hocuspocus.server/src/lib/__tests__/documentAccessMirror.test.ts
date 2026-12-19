import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, test } from 'bun:test'

import { createMockPrisma } from '../../../tests/helpers/test-server'
import type { PrismaClient } from '../../generated/prisma/client'
import type { DocumentAccessEvent } from '../accessRealtime'
import { type DocumentRole, type GeneralAccess, MAX_DOCUMENT_GRANTS } from '../documentAccess'
import { stampDocumentMembersLeft } from '../documentAccessMirror'
import {
  grantDocumentAccess,
  revokeDocumentAccessGrant,
  transitionDocumentAccess,
  transitionDocumentDeletion,
  withDocumentAccessLock
} from '../documentAccessTransactions'
import { AppError } from '../errors'

const DOC_ID = 'DocMirror1234567890'
const OWNER_ID = '11111111-1111-4111-8111-111111111111'
const USER_A = '22222222-2222-4222-8222-222222222222'
const USER_B = '33333333-3333-4333-8333-333333333333'
const NOW = new Date('2026-12-08T12:00:00.000Z')

const mirrorError = () =>
  new AppError('Document access could not be saved', 503, 'SERVICE_UNAVAILABLE')

interface StoredGrant {
  userId: string
  role: DocumentRole
  grantedBy: string
  revokedAt: Date | null
  expiresAt: Date | null
  createdAt: Date
}

function createMirrorHarness(
  options: {
    generalAccess?: GeneralAccess
    grants?: Array<{ userId: string; role: DocumentRole; revokedAt?: Date | null }>
    failMirrorWrite?: boolean
    failMirrorUpsert?: boolean
    failMirrorDelete?: boolean
    failMetadataUpdateCode?: string
  } = {}
) {
  let txDepth = 0
  const txOptionsSeen: unknown[] = []
  const lockEvents: Array<{ inTx: boolean; key: string }> = []
  const timeline: string[] = []
  const published: Array<{ inTx: boolean; event: DocumentAccessEvent }> = []
  const forgotten: Array<{ inTx: boolean; slug: string }> = []
  const stamped: Array<{ inTx: boolean; userIds?: readonly string[] }> = []

  let findUniqueCalls = 0
  const grants = new Map<string, StoredGrant>()
  for (const g of options.grants ?? []) {
    grants.set(g.userId, {
      userId: g.userId,
      role: g.role,
      grantedBy: OWNER_ID,
      revokedAt: g.revokedAt ?? null,
      expiresAt: (g as { expiresAt?: Date | null }).expiresAt ?? null,
      createdAt: NOW
    })
  }

  const prisma = createMockPrisma() as any
  prisma.$transaction = async (fn: (tx: any) => Promise<unknown>, txOptions?: unknown) => {
    txOptionsSeen.push(txOptions)
    txDepth += 1
    timeline.push('tx:begin')
    try {
      const result = await fn(prisma)
      timeline.push('tx:commit')
      return result
    } catch (err) {
      timeline.push('tx:rollback')
      throw err
    } finally {
      txDepth -= 1
    }
  }

  prisma.$executeRaw = async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    const key = values.map(String).join(':')
    lockEvents.push({ inTx: txDepth > 0, key })
    timeline.push(`lock:${key}`)
    return 0
  }

  prisma.documentMetadata.update = async () => {
    timeline.push(`prisma:metadata.update:inTx=${txDepth > 0}`)
    if (options.failMetadataUpdateCode) {
      throw { code: options.failMetadataUpdateCode, message: 'update failed' }
    }
    return { documentId: DOC_ID }
  }

  prisma.documentGrant = {
    findUnique: async (arg: { where: { documentId_userId: { userId: string } } }) => {
      findUniqueCalls += 1
      return grants.get(arg.where.documentId_userId.userId) ?? null
    },
    findMany: async () => [...grants.values()].filter((g) => g.revokedAt == null),
    count: async () => [...grants.values()].filter((g) => g.revokedAt == null).length,
    upsert: async (arg: {
      where: { documentId_userId: { userId: string } }
      create: { userId: string; role: DocumentRole; grantedBy: string; expiresAt?: Date | null }
      update: {
        role: DocumentRole
        grantedBy: string
        revokedAt: Date | null
        expiresAt?: Date | null
      }
    }) => {
      const userId = arg.where.documentId_userId.userId
      timeline.push(`prisma:grant.upsert:${userId}:inTx=${txDepth > 0}`)
      const existing = grants.get(userId)
      const next: StoredGrant = {
        userId,
        role: existing ? arg.update.role : arg.create.role,
        grantedBy: existing ? arg.update.grantedBy : arg.create.grantedBy,
        revokedAt: null,
        expiresAt: existing ? (arg.update.expiresAt ?? null) : (arg.create.expiresAt ?? null),
        createdAt: existing?.createdAt ?? NOW
      }
      grants.set(userId, next)
      return next
    },
    update: async (arg: {
      where: { documentId_userId: { userId: string } }
      data: { revokedAt: Date }
    }) => {
      const userId = arg.where.documentId_userId.userId
      timeline.push(`prisma:grant.revoke:${userId}:inTx=${txDepth > 0}`)
      const existing = grants.get(userId)!
      const next = { ...existing, revokedAt: arg.data.revokedAt }
      grants.set(userId, next)
      return next
    }
  }

  const effects = {
    mirror: {
      writeDocumentAccess: async (params: { isDeleted: boolean; isPrivate?: boolean }) => {
        timeline.push(`mirror:doc:deleted=${params.isDeleted}:inTx=${txDepth > 0}`)
        if (options.failMirrorWrite) throw mirrorError()
      },
      upsertGrant: async (params: { userId: string }) => {
        timeline.push(`mirror:grant.upsert:${params.userId}:inTx=${txDepth > 0}`)
        if (options.failMirrorUpsert) throw mirrorError()
      },
      deleteGrant: async (params: { userId: string }) => {
        timeline.push(`mirror:grant.delete:${params.userId}:inTx=${txDepth > 0}`)
        if (options.failMirrorDelete) throw mirrorError()
      },
      syncGrants: async () => {
        timeline.push(`mirror:grants.sync:inTx=${txDepth > 0}`)
      }
    },
    stampMembersLeft: async (args: { userIds?: readonly string[] }) => {
      stamped.push({ inTx: txDepth > 0, userIds: args.userIds })
      timeline.push(`stampLeft:inTx=${txDepth > 0}`)
    },
    publishAccessEvent: async (event: DocumentAccessEvent) => {
      published.push({ inTx: txDepth > 0, event })
      timeline.push(`seal:${event.action ?? `deleted=${event.deleted}`}:inTx=${txDepth > 0}`)
      return { delivered: true }
    },
    forgetPadCards: async (slug: string) => {
      forgotten.push({ inTx: txDepth > 0, slug })
      timeline.push(`forgetCards:${slug}:inTx=${txDepth > 0}`)
    },
    logger: { warn: () => {}, error: () => {} }
  }

  const doc = {
    ownerId: OWNER_ID,
    generalAccess: options.generalAccess ?? ('invite' as GeneralAccess),
    isPrivate: (options.generalAccess ?? 'invite') === 'invite',
    readOnly: options.generalAccess === 'comment' || options.generalAccess === 'view',
    deletedAt: null
  }

  return {
    prisma: prisma as PrismaClient,
    doc,
    effects,
    txOptionsSeen,
    lockEvents,
    timeline,
    published,
    forgotten,
    stamped,
    getFindUniqueCalls: () => findUniqueCalls
  }
}

describe('documentAccessMirror deep seam', () => {
  test('grantDocumentAccess locks doc-access before doc-grant, runs afterUpsert in tx, and publishes Live seal strictly post-commit', async () => {
    const h = createMirrorHarness({ generalAccess: 'invite' })

    const outcome = await grantDocumentAccess<string>({
      prisma: h.prisma,
      documentId: DOC_ID,
      targetUserId: USER_A,
      now: NOW,
      effects: h.effects,
      prepare: async () => ({
        proceed: true,
        doc: h.doc,
        role: 'edit',
        grantedBy: OWNER_ID,
        afterUpsert: async () => {
          h.timeline.push('afterUpsert')
          return 'linked'
        }
      })
    })

    expect(outcome).toMatchObject({ status: 'ok', effectiveRole: 'edit', result: 'linked' })
    expect(h.txOptionsSeen).toEqual([{ maxWait: 5_000, timeout: 15_000 }])
    expect(h.lockEvents).toEqual([
      { inTx: true, key: `doc-access:${DOC_ID}` },
      { inTx: true, key: `doc-grant:${DOC_ID}:${USER_A}` }
    ])
    expect(h.timeline).toEqual([
      'tx:begin',
      `lock:doc-access:${DOC_ID}`,
      `lock:doc-grant:${DOC_ID}:${USER_A}`,
      `mirror:grant.upsert:${USER_A}:inTx=true`,
      `prisma:grant.upsert:${USER_A}:inTx=true`,
      'afterUpsert',
      'tx:commit',
      'seal:access-changed:inTx=false'
    ])
    expect(h.published).toHaveLength(1)
    expect(h.published[0]).toEqual({
      inTx: false,
      event: {
        documentId: DOC_ID,
        action: 'access-changed',
        ownerId: OWNER_ID,
        userIds: [USER_A],
        readOnly: false,
        timestamp: NOW.toISOString()
      }
    })
  })

  test('grantDocumentAccess skips Live seal on abort, grant-limit-exceeded, mirror 503, and afterUpsert rollback', async () => {
    // Abort path: prepare returns proceed: false.
    const abortH = createMirrorHarness()
    const aborted = await grantDocumentAccess<void, 'already-granted'>({
      prisma: abortH.prisma,
      documentId: DOC_ID,
      targetUserId: USER_A,
      now: NOW,
      effects: abortH.effects,
      prepare: async () => ({ proceed: false, value: 'already-granted' })
    })
    expect(aborted).toEqual({ status: 'aborted', value: 'already-granted' })
    expect(abortH.published).toEqual([])

    // Grant cap path: 200 active grants block new insert and publish no seal.
    const atCap = Array.from({ length: MAX_DOCUMENT_GRANTS }, (_, i) => ({
      userId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      role: 'view' as const
    }))
    const capH = createMirrorHarness({ grants: atCap })
    const capped = await grantDocumentAccess({
      prisma: capH.prisma,
      documentId: DOC_ID,
      targetUserId: USER_A,
      now: NOW,
      effects: capH.effects,
      prepare: async () => ({ proceed: true, doc: capH.doc, role: 'edit', grantedBy: OWNER_ID })
    })
    expect(capped).toEqual({ status: 'grant-limit-exceeded' })
    expect(capH.published).toEqual([])

    // Fail-closed mirror failure rolls back tx and publishes no seal.
    const mirrorFailH = createMirrorHarness({ failMirrorUpsert: true })
    await expect(
      grantDocumentAccess({
        prisma: mirrorFailH.prisma,
        documentId: DOC_ID,
        targetUserId: USER_A,
        now: NOW,
        effects: mirrorFailH.effects,
        prepare: async () => ({
          proceed: true,
          doc: mirrorFailH.doc,
          role: 'edit',
          grantedBy: OWNER_ID
        })
      })
    ).rejects.toMatchObject({ statusCode: 503 })
    expect(mirrorFailH.timeline).toContain('tx:rollback')
    expect(mirrorFailH.published).toEqual([])

    // afterUpsert throw rolls back tx and publishes no seal.
    const afterFailH = createMirrorHarness()
    await expect(
      grantDocumentAccess({
        prisma: afterFailH.prisma,
        documentId: DOC_ID,
        targetUserId: USER_A,
        now: NOW,
        effects: afterFailH.effects,
        prepare: async () => ({
          proceed: true,
          doc: afterFailH.doc,
          role: 'edit',
          grantedBy: OWNER_ID,
          afterUpsert: async () => {
            throw new Error('link update failed')
          }
        })
      })
    ).rejects.toThrow('link update failed')
    expect(afterFailH.timeline).toContain('tx:rollback')
    expect(afterFailH.published).toEqual([])
  })

  test('revokeDocumentAccessGrant enforces doc-access before doc-grant, runs stampLeft and Live seal strictly post-commit, and stays silent on abort/rollback', async () => {
    // Manager revoke on Invite-only emits 4409 (`access-removed`) strictly post-commit.
    const h = createMirrorHarness({
      generalAccess: 'invite',
      grants: [{ userId: USER_A, role: 'edit' }]
    })
    const res = await revokeDocumentAccessGrant({
      prisma: h.prisma,
      documentId: DOC_ID,
      targetUserId: USER_A,
      now: NOW,
      effects: h.effects,
      prepare: async () => ({ proceed: true, doc: h.doc, selfLeave: false })
    })
    expect(res).toEqual({ status: 'ok', cancelledTransfers: [] })
    expect(h.lockEvents).toEqual([
      { inTx: true, key: `doc-access:${DOC_ID}` },
      { inTx: true, key: `doc-grant:${DOC_ID}:${USER_A}` }
    ])
    expect(h.timeline).toEqual([
      'tx:begin',
      `lock:doc-access:${DOC_ID}`,
      `lock:doc-grant:${DOC_ID}:${USER_A}`,
      `mirror:grant.delete:${USER_A}:inTx=true`,
      `prisma:grant.revoke:${USER_A}:inTx=true`,
      'tx:commit',
      'stampLeft:inTx=false',
      'seal:access-removed:inTx=false'
    ])

    // Missing grant skips mirror, stampLeft, and Live seal.
    const missingH = createMirrorHarness({ generalAccess: 'invite' })
    const missing = await revokeDocumentAccessGrant({
      prisma: missingH.prisma,
      documentId: DOC_ID,
      targetUserId: USER_A,
      now: NOW,
      effects: missingH.effects,
      prepare: async () => ({ proceed: true, doc: missingH.doc, selfLeave: false })
    })
    expect(missing).toEqual({ status: 'grant-not-found' })
    expect(missingH.stamped).toEqual([])
    expect(missingH.published).toEqual([])

    // Mirror delete 503 rolls back tx and skips stampLeft + Live seal.
    const failH = createMirrorHarness({
      generalAccess: 'invite',
      grants: [{ userId: USER_A, role: 'edit' }],
      failMirrorDelete: true
    })
    await expect(
      revokeDocumentAccessGrant({
        prisma: failH.prisma,
        documentId: DOC_ID,
        targetUserId: USER_A,
        now: NOW,
        effects: failH.effects,
        prepare: async () => ({ proceed: true, doc: failH.doc, selfLeave: false })
      })
    ).rejects.toMatchObject({ statusCode: 503 })
    expect(failH.timeline).toContain('tx:rollback')
    expect(failH.stamped).toEqual([])
    expect(failH.published).toEqual([])
  })

  test('transitionDocumentDeletion preserves fail-closed mirror order, P2025 silence, and strictly post-commit Live seals', async () => {
    // Soft-delete: mirror(deleted=true) -> prisma -> commit -> forgetCards -> seal(deleted=true).
    const delH = createMirrorHarness({ generalAccess: 'edit' })
    const delRes = await transitionDocumentDeletion({
      prisma: delH.prisma,
      documentId: DOC_ID,
      deletedAt: NOW,
      now: NOW,
      effects: delH.effects,
      prepare: async () => ({
        proceed: true,
        ownerId: OWNER_ID,
        slug: 'my-pad',
        generalAccess: 'edit'
      })
    })
    expect(delRes).toEqual({ status: 'ok', gone: false, cancelledTransfers: [] })
    expect(delH.timeline).toEqual([
      'tx:begin',
      `lock:doc-access:${DOC_ID}`,
      'mirror:doc:deleted=true:inTx=true',
      'prisma:metadata.update:inTx=true',
      'tx:commit',
      'forgetCards:my-pad:inTx=false',
      'seal:deleted=true:inTx=false'
    ])

    // Private restore: mirror(deleted=true) -> prisma -> commit -> seal(deleted=false) -> mirror(deleted=false).
    const restoreH = createMirrorHarness({ generalAccess: 'invite' })
    const restoreRes = await transitionDocumentDeletion({
      prisma: restoreH.prisma,
      documentId: DOC_ID,
      deletedAt: null,
      now: NOW,
      effects: restoreH.effects,
      prepare: async () => ({
        proceed: true,
        ownerId: OWNER_ID,
        slug: 'my-pad',
        generalAccess: 'invite'
      })
    })
    expect(restoreRes).toEqual({ status: 'ok', gone: false, cancelledTransfers: [] })
    expect(restoreH.timeline).toEqual([
      'tx:begin',
      `lock:doc-access:${DOC_ID}`,
      'mirror:doc:deleted=true:inTx=true',
      'prisma:metadata.update:inTx=true',
      'tx:commit',
      'seal:deleted=false:inTx=false',
      'mirror:doc:deleted=false:inTx=false'
    ])

    // P2025 (already purged) skips forgetCards, Live seal, and post-commit mirror.
    const goneH = createMirrorHarness({ generalAccess: 'invite', failMetadataUpdateCode: 'P2025' })
    const goneRes = await transitionDocumentDeletion({
      prisma: goneH.prisma,
      documentId: DOC_ID,
      deletedAt: null,
      now: NOW,
      effects: goneH.effects,
      prepare: async () => ({
        proceed: true,
        ownerId: OWNER_ID,
        slug: 'my-pad',
        generalAccess: 'invite'
      })
    })
    expect(goneRes).toEqual({ status: 'ok', gone: true })
    expect(goneH.published).toEqual([])
    expect(goneH.forgotten).toEqual([])
  })

  test('transitionDocumentAccess acquires sorted doc-grant locks after doc-access and publishes Live seal strictly post-commit', async () => {
    const h = createMirrorHarness({ generalAccess: 'edit' })
    const res = await transitionDocumentAccess({
      prisma: h.prisma,
      documentId: DOC_ID,
      now: NOW,
      effects: h.effects,
      prepare: async () => ({
        proceed: true,
        existed: true,
        slug: 'my-pad',
        ownerId: OWNER_ID,
        prevGeneralAccess: 'edit',
        nextGeneralAccess: 'invite',
        // Deliberately unsorted to verify deterministic lock ordering.
        keep: [
          { userId: USER_B, role: 'edit' },
          { userId: USER_A, role: 'view' }
        ],
        grantedBy: OWNER_ID
      })
    })

    expect(res.status).toBe('ok')
    expect(h.lockEvents).toEqual([
      { inTx: true, key: `doc-access:${DOC_ID}` },
      { inTx: true, key: `doc-grant:${DOC_ID}:${USER_A}` },
      { inTx: true, key: `doc-grant:${DOC_ID}:${USER_B}` }
    ])
    expect(h.published).toHaveLength(1)
    expect(h.published[0]?.inTx).toBe(false)
    expect(h.published[0]?.event.action).toBe('invite-only')
  })

  test('grantDocumentAccess passes existingGrant into prepare with a single findUnique under lock', async () => {
    const h = createMirrorHarness({
      generalAccess: 'invite',
      grants: [{ userId: USER_A, role: 'view' }]
    })
    const seenRoles: Array<DocumentRole | null> = []

    const outcome = await grantDocumentAccess({
      prisma: h.prisma,
      documentId: DOC_ID,
      targetUserId: USER_A,
      now: NOW,
      effects: h.effects,
      prepare: async (_tx, _now, existingGrant) => {
        seenRoles.push(existingGrant?.role ?? null)
        return { proceed: true, doc: h.doc, role: 'edit', grantedBy: OWNER_ID }
      }
    })

    expect(outcome.status).toBe('ok')
    expect(seenRoles).toEqual(['view'])
    expect(h.getFindUniqueCalls()).toBe(1)
  })

  test('stampDocumentMembersLeft short-circuits on empty userIds and stamps workspace + channel chunks concurrently', async () => {
    const touchedTables: string[] = []
    const emptySupabase = {
      from: (table: string) => {
        touchedTables.push(table)
        throw new Error(`unexpected query on ${table}`)
      }
    } as unknown as SupabaseClient

    await stampDocumentMembersLeft(
      { documentId: DOC_ID, userIds: ['not-a-uuid'], now: NOW },
      emptySupabase
    )
    expect(touchedTables).toEqual([])

    const events: string[] = []
    const { promise: workspaceGate, resolve: releaseWorkspace } = Promise.withResolvers<void>()

    const concurrentSupabase = {
      from: (table: string) => {
        if (table === 'channels') {
          return {
            select: () => ({
              eq: () => ({
                order: () => ({
                  range: async () => ({ data: [{ id: 'ch-1' }], error: null })
                })
              })
            })
          }
        }
        if (table === 'workspace_members') {
          return {
            update: () => ({
              eq: () => ({
                in: () => ({
                  is: async () => {
                    events.push('workspace:start')
                    await workspaceGate
                    events.push('workspace:end')
                    return { error: null }
                  }
                })
              })
            })
          }
        }
        if (table === 'channel_members') {
          return {
            update: () => ({
              in: () => ({
                in: () => ({
                  is: async () => {
                    events.push('channel:start')
                    releaseWorkspace()
                    return { error: null }
                  }
                })
              })
            })
          }
        }
        throw new Error(`unexpected table ${table}`)
      }
    } as unknown as SupabaseClient

    await stampDocumentMembersLeft(
      { documentId: DOC_ID, userIds: [USER_A], now: NOW },
      concurrentSupabase
    )
    expect(events).toEqual(['workspace:start', 'channel:start', 'workspace:end'])
  })

  test('withDocumentAccessLock locks doc-access inside a transaction with standard timeout options', async () => {
    const h = createMirrorHarness()
    const result = await withDocumentAccessLock(h.prisma, DOC_ID, async () => {
      h.timeline.push('callback')
      return 42
    })
    expect(result).toBe(42)
    expect(h.txOptionsSeen).toEqual([{ maxWait: 5_000, timeout: 15_000 }])
    expect(h.timeline).toEqual(['tx:begin', `lock:doc-access:${DOC_ID}`, 'callback', 'tx:commit'])
  })

  test('transitionDocumentAccess preserves active timed grant expiresAt when Public -> Invite only keeps the user', async () => {
    const futureExpiry = new Date('2026-12-20T00:00:00.000Z')
    const h = createMirrorHarness({
      generalAccess: 'view',
      grants: [{ userId: USER_A, role: 'view', expiresAt: futureExpiry } as never]
    })
    const upsertedExpiries: Array<{ userId: string; create?: Date | null; update?: Date | null }> =
      []
    const origUpsert = (h.prisma as any).documentGrant.upsert
    ;(h.prisma as any).documentGrant.upsert = async (arg: any) => {
      upsertedExpiries.push({
        userId: arg.where.documentId_userId.userId,
        create: arg.create.expiresAt,
        update: arg.update.expiresAt
      })
      return origUpsert(arg)
    }

    const res = await transitionDocumentAccess({
      prisma: h.prisma,
      documentId: DOC_ID,
      now: NOW,
      effects: h.effects,
      prepare: async () => ({
        proceed: true,
        existed: true,
        slug: 'my-pad',
        ownerId: OWNER_ID,
        prevGeneralAccess: 'view',
        nextGeneralAccess: 'invite',
        keep: [
          { userId: USER_A, role: 'edit' },
          { userId: USER_B, role: 'comment' }
        ],
        writeMetadata: async () => ({ result: undefined })
      })
    })

    expect(res.status).toBe('ok')
    expect(upsertedExpiries).toEqual([
      { userId: USER_A, create: futureExpiry, update: futureExpiry },
      { userId: USER_B, create: null, update: null }
    ])
  })

  test('transitionDocumentDeletion and revokeDocumentAccessGrant return active cancelledTransfers (including email-matched revoke)', async () => {
    const activeTransfer = {
      id: 'tr-active',
      fromOwnerId: OWNER_ID,
      toUserId: null,
      toEmail: 'alice@example.com'
    }
    const delH = createMirrorHarness({ generalAccess: 'invite' })
    const delWhereSeen: unknown[] = []
    ;(delH.prisma as any).documentOwnershipTransfer = {
      findMany: async (arg: { where: unknown }) => {
        delWhereSeen.push(arg.where)
        return [activeTransfer]
      },
      updateMany: async () => ({ count: 1 })
    }

    const delRes = await transitionDocumentDeletion({
      prisma: delH.prisma,
      documentId: DOC_ID,
      deletedAt: NOW,
      now: NOW,
      effects: delH.effects,
      prepare: async () => ({
        proceed: true,
        ownerId: OWNER_ID,
        slug: 'my-pad',
        title: 'Launch Spec',
        generalAccess: 'invite'
      })
    })
    expect(delRes).toEqual({
      status: 'ok',
      gone: false,
      cancelledTransfers: [
        {
          id: 'tr-active',
          documentId: DOC_ID,
          slug: 'my-pad',
          title: 'Launch Spec',
          fromOwnerId: OWNER_ID,
          toUserId: null,
          toEmail: 'alice@example.com'
        }
      ]
    })
    expect(delWhereSeen[0]).toMatchObject({ documentId: DOC_ID, expiresAt: { gt: NOW } })

    const revH = createMirrorHarness({
      generalAccess: 'invite',
      grants: [{ userId: USER_A, role: 'edit' }]
    })
    const revWhereSeen: unknown[] = []
    ;(revH.prisma as any).documentOwnershipTransfer = {
      findMany: async (arg: { where: unknown }) => {
        revWhereSeen.push(arg.where)
        return [activeTransfer]
      },
      updateMany: async (arg: { where: unknown }) => {
        revWhereSeen.push(arg.where)
        return { count: 1 }
      }
    }

    const revRes = await revokeDocumentAccessGrant({
      prisma: revH.prisma,
      documentId: DOC_ID,
      targetUserId: USER_A,
      targetUserEmail: 'Alice@Example.com',
      now: NOW,
      effects: revH.effects,
      prepare: async () => ({
        proceed: true,
        doc: { ...revH.doc, slug: 'my-pad', title: 'Launch Spec' },
        selfLeave: false
      })
    })
    expect(revRes).toEqual({
      status: 'ok',
      cancelledTransfers: [
        {
          id: 'tr-active',
          documentId: DOC_ID,
          slug: 'my-pad',
          title: 'Launch Spec',
          fromOwnerId: OWNER_ID,
          toUserId: null,
          toEmail: 'alice@example.com'
        }
      ]
    })
    expect(revWhereSeen[0]).toMatchObject({
      documentId: DOC_ID,
      OR: [{ toUserId: USER_A }, { toEmail: { equals: 'alice@example.com', mode: 'insensitive' } }]
    })
  })

  test('transitionDocumentAccess (invite-only & narrowing) and transitionDocumentDeletion evict current slug AND all DocumentSlugAlias cards post-commit', async () => {
    const attachAliases = (h: ReturnType<typeof createMirrorHarness>, aliasSlugs: string[]) => {
      ;(h.prisma as any).documentSlugAlias = {
        findMany: async () => aliasSlugs.map((slug) => ({ slug }))
      }
    }

    // 1. Public -> Invite only evicts current slug + both aliases post-commit.
    const inviteH = createMirrorHarness({ generalAccess: 'edit' })
    attachAliases(inviteH, ['old-name-1', 'old-name-2'])
    await transitionDocumentAccess({
      prisma: inviteH.prisma,
      documentId: DOC_ID,
      now: NOW,
      effects: inviteH.effects,
      prepare: async () => ({
        proceed: true,
        existed: true,
        slug: 'current-pad',
        ownerId: OWNER_ID,
        prevGeneralAccess: 'edit',
        nextGeneralAccess: 'invite',
        writeMetadata: async () => ({ result: undefined })
      })
    })
    expect(inviteH.forgotten).toEqual([
      { inTx: false, slug: 'current-pad' },
      { inTx: false, slug: 'old-name-1' },
      { inTx: false, slug: 'old-name-2' }
    ])

    // 2. Public edit -> view narrowing evicts current slug + aliases post-commit.
    const narrowH = createMirrorHarness({ generalAccess: 'edit' })
    attachAliases(narrowH, ['legacy-pad'])
    await transitionDocumentAccess({
      prisma: narrowH.prisma,
      documentId: DOC_ID,
      now: NOW,
      effects: narrowH.effects,
      prepare: async () => ({
        proceed: true,
        existed: true,
        slug: 'current-pad',
        ownerId: OWNER_ID,
        prevGeneralAccess: 'edit',
        nextGeneralAccess: 'view',
        writeMetadata: async () => ({ result: undefined })
      })
    })
    expect(narrowH.forgotten).toEqual([
      { inTx: false, slug: 'current-pad' },
      { inTx: false, slug: 'legacy-pad' }
    ])

    // 3. Soft-delete evicts current slug + aliases post-commit.
    const delH = createMirrorHarness({ generalAccess: 'edit' })
    attachAliases(delH, ['old-pad', 'current-pad'])
    await transitionDocumentDeletion({
      prisma: delH.prisma,
      documentId: DOC_ID,
      deletedAt: NOW,
      now: NOW,
      effects: delH.effects,
      prepare: async () => ({
        proceed: true,
        ownerId: OWNER_ID,
        slug: 'current-pad',
        generalAccess: 'edit'
      })
    })
    expect(delH.forgotten).toEqual([
      { inTx: false, slug: 'current-pad' },
      { inTx: false, slug: 'old-pad' }
    ])
  })
})
