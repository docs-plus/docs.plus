import { describe, expect, test } from 'bun:test'

import { createMockPrisma } from '../../../../tests/helpers/test-server'
import type { PrismaClient } from '../../../generated/prisma/client'
import type { DocumentRole, GeneralAccess } from '../../../lib/documentAccess'
import { duplicateDocument } from '../documentDuplicate.service'

const OWNER_ID = '11111111-1111-4111-8111-111111111111'
const CALLER_ID = '22222222-2222-4222-8222-222222222222'
const SOURCE_ID = 'sourceDoc0000000001'

interface DuplicateFixture {
  generalAccess: GeneralAccess
  disableViewerExport?: boolean
  allowVisitorCopy?: boolean
  grantRole?: DocumentRole | null
  heldAliasSlugs?: string[]
}

const makeDuplicatePrisma = (fixture: DuplicateFixture) => {
  const prisma = createMockPrisma() as any
  const createdSlugs: string[] = []
  const heldAliases = new Set(fixture.heldAliasSlugs ?? [])

  prisma.documentMetadata.findUnique = async (args: {
    where: { documentId?: string; slug?: string }
  }) => {
    if (args.where.documentId === SOURCE_ID) {
      return {
        ownerId: OWNER_ID,
        slug: 'handbook',
        title: 'Handbook',
        description: 'Desc',
        keywords: '',
        deletedAt: null,
        generalAccess: fixture.generalAccess,
        disableViewerExport: fixture.disableViewerExport ?? false,
        allowVisitorCopy: fixture.allowVisitorCopy ?? true,
        isPrivate: fixture.generalAccess === 'invite',
        readOnly: fixture.generalAccess === 'view' || fixture.generalAccess === 'comment'
      }
    }
    return null
  }

  prisma.documentGrant.findUnique = async () =>
    fixture.grantRole ? { role: fixture.grantRole, revokedAt: null, expiresAt: null } : null

  prisma.documentSlugAlias.findUnique = async (args: { where: { slug: string } }) =>
    heldAliases.has(args.where.slug) ? { documentId: 'other-doc' } : null

  prisma.documentMetadata.create = async (args: {
    data: { documentId: string; slug: string; title: string }
  }) => {
    createdSlugs.push(args.data.slug)
    return args.data
  }

  return { prisma: prisma as PrismaClient, createdSlugs }
}

describe('duplicateDocument — Make a copy precedence (#832) & alias guard (#619)', () => {
  test('allows Owner, Full access, and Can edit even when disableViewerExport=true and allowVisitorCopy=false', async () => {
    // Public view doc with both visitor restrictions turned on.
    for (const role of ['edit', 'full'] as const) {
      const { prisma } = makeDuplicatePrisma({
        generalAccess: 'view',
        disableViewerExport: true,
        allowVisitorCopy: false,
        grantRole: role
      })
      const res = await duplicateDocument(prisma, SOURCE_ID, CALLER_ID)
      expect(res.status).toBe('ok')
    }

    // Owner on Invite only doc with restrictions on.
    const ownerH = makeDuplicatePrisma({
      generalAccess: 'invite',
      disableViewerExport: true,
      allowVisitorCopy: false
    })
    expect((await duplicateDocument(ownerH.prisma, SOURCE_ID, OWNER_ID)).status).toBe('ok')

    // Can edit grantee on Invite only doc with restrictions on.
    const inviteEditH = makeDuplicatePrisma({
      generalAccess: 'invite',
      disableViewerExport: true,
      allowVisitorCopy: false,
      grantRole: 'edit'
    })
    expect((await duplicateDocument(inviteEditH.prisma, SOURCE_ID, CALLER_ID)).status).toBe('ok')
  })

  test('blocks Can view and Can comment when allowVisitorCopy=false, disableViewerExport=true, or Invite only', async () => {
    // Public view visitor with allowVisitorCopy=false -> forbidden.
    const noCopy = makeDuplicatePrisma({
      generalAccess: 'view',
      allowVisitorCopy: false,
      disableViewerExport: false
    })
    expect(await duplicateDocument(noCopy.prisma, SOURCE_ID, CALLER_ID)).toEqual({
      status: 'forbidden'
    })

    // Public comment caller with disableViewerExport=true (even when allowVisitorCopy=true) -> forbidden.
    const exportBlocked = makeDuplicatePrisma({
      generalAccess: 'comment',
      allowVisitorCopy: true,
      disableViewerExport: true
    })
    expect(await duplicateDocument(exportBlocked.prisma, SOURCE_ID, CALLER_ID)).toEqual({
      status: 'forbidden'
    })

    // Public view caller with allowVisitorCopy=true and disableViewerExport=false -> allowed.
    const allowed = makeDuplicatePrisma({
      generalAccess: 'view',
      allowVisitorCopy: true,
      disableViewerExport: false
    })
    expect((await duplicateDocument(allowed.prisma, SOURCE_ID, CALLER_ID)).status).toBe('ok')

    // Invite-only view/comment grantee -> forbidden even when allowVisitorCopy=true and disableViewerExport=false.
    for (const role of ['view', 'comment'] as const) {
      const inviteViewer = makeDuplicatePrisma({
        generalAccess: 'invite',
        allowVisitorCopy: true,
        disableViewerExport: false,
        grantRole: role
      })
      expect(await duplicateDocument(inviteViewer.prisma, SOURCE_ID, CALLER_ID)).toEqual({
        status: 'forbidden'
      })
    }

    // Unrelated stranger on Invite-only doc still collapses to not-found (no existence oracle).
    const stranger = makeDuplicatePrisma({ generalAccess: 'invite', grantRole: null })
    expect(await duplicateDocument(stranger.prisma, SOURCE_ID, CALLER_ID)).toEqual({
      status: 'not-found'
    })
  })

  test('suffixes past a DocumentSlugAlias holding the candidate copy slug (#619)', async () => {
    const { prisma, createdSlugs } = makeDuplicatePrisma({
      generalAccess: 'edit',
      heldAliasSlugs: ['handbook-copy']
    })
    const res = await duplicateDocument(prisma, SOURCE_ID, CALLER_ID)
    expect(res.status).toBe('ok')
    expect(createdSlugs).toHaveLength(1)
    expect(createdSlugs[0]).toMatch(/^handbook-copy-/)
  })

  test('prefers live WS room snapshot bytes when loaded and falls back cleanly to Postgres (#834)', async () => {
    const dbBytes = new Uint8Array([1, 2, 3, 4])
    const liveBytes = new Uint8Array([9, 8, 7, 6, 5])

    const runWithLive = async (
      readLiveSnapshot: (documentId: string) => Promise<Uint8Array | null>
    ) => {
      const { prisma } = makeDuplicatePrisma({ generalAccess: 'edit' })
      const mock = prisma as any
      let writtenData: Uint8Array | null = null
      mock.documents.findFirst = async () => ({ data: dbBytes })
      mock.documents.create = async (args: { data: { data: Uint8Array } }) => {
        writtenData = args.data.data
        return { id: 1, ...args.data }
      }
      const res = await duplicateDocument(
        prisma,
        SOURCE_ID,
        CALLER_ID,
        undefined,
        undefined,
        readLiveSnapshot
      )
      expect(res.status).toBe('ok')
      return writtenData
    }

    // Live bytes present -> written to copy instead of stale DB snapshot.
    const fromLive = await runWithLive(async () => liveBytes)
    expect(Array.from(fromLive!)).toEqual([9, 8, 7, 6, 5])

    // Live reader returns null -> falls back to Postgres bytes.
    const fromNull = await runWithLive(async () => null)
    expect(Array.from(fromNull!)).toEqual([1, 2, 3, 4])

    // Live reader rejects -> fails open to Postgres bytes.
    const fromError = await runWithLive(async () => {
      throw new Error('ws internal endpoint timeout')
    })
    expect(Array.from(fromError!)).toEqual([1, 2, 3, 4])
  })
})
