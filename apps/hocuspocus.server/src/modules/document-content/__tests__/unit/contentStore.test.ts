import { describe, expect, spyOn, test } from 'bun:test'

import { Prisma, type PrismaClient } from '../../../../generated/prisma/client'
import { PUBLIC_METADATA_SELECT } from '../../../../lib/documentMetadataSelect'
import { AppError, ValidationError } from '../../../../lib/errors'
import { logger } from '../../../../lib/logger'
import { createDocumentWithContent, type WriteAccessMirror } from '../../infra/contentStore'
import type { TiptapDocJson } from '../../types'

const validContent: TiptapDocJson = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'Body' }] }
  ]
}

const makePrismaRecorder = (
  opts: { collideFirst?: boolean; heldAliasSlugs?: readonly string[] } = {}
) => {
  const events: string[] = []
  const metadataCreates: Array<Record<string, unknown>> = []
  const metadataSelects: Array<unknown> = []
  const versionCreates: Array<Record<string, unknown>> = []
  const heldAliases = new Set(opts.heldAliasSlugs ?? [])
  let txCount = 0

  const prisma = {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      txCount += 1
      events.push(`tx:${txCount}`)
      if (opts.collideFirst && txCount === 1) {
        throw new Prisma.PrismaClientKnownRequestError('Unique constraint', {
          code: 'P2002',
          clientVersion: 'test',
          meta: { driverAdapterError: { cause: { constraint: { fields: ['slug'] } } } }
        })
      }
      const tx = {
        $executeRaw: async () => 0,
        documentMetadata: {
          findUnique: async () => null,
          create: async (arg: { data: Record<string, unknown>; select?: unknown }) => {
            metadataCreates.push(arg.data)
            metadataSelects.push(arg.select)
            return { ...arg.data, createdAt: new Date() }
          }
        },
        documentSlugAlias: {
          findUnique: async (arg: { where: { slug: string } }) =>
            heldAliases.has(arg.where.slug) ? { documentId: 'other-doc' } : null
        },
        documents: {
          create: async (arg: { data: Record<string, unknown> }) => {
            versionCreates.push(arg.data)
            return arg.data
          }
        }
      }
      return fn(tx)
    }
  } as unknown as PrismaClient

  return { prisma, events, metadataCreates, metadataSelects, versionCreates }
}

describe('createDocumentWithContent', () => {
  test('mirrors owned public documents after creation and skips mirror for ownerless documents', async () => {
    const { prisma, metadataCreates, metadataSelects } = makePrismaRecorder()
    const mirrorCalls: Array<Parameters<WriteAccessMirror>[0]> = []
    const mirror: WriteAccessMirror = async (params) => {
      mirrorCalls.push(params)
    }

    const owned = await createDocumentWithContent(prisma, {
      slug: 'public-doc',
      content: validContent,
      ownerId: 'user-1',
      writeAccessMirror: mirror
    })

    expect(owned.status).toBe('created')
    expect(mirrorCalls).toEqual([
      {
        documentId: metadataCreates[0]?.documentId as string,
        generalAccess: 'edit',
        isPrivate: false,
        ownerId: 'user-1',
        isDeleted: false
      }
    ])
    expect(metadataCreates).toHaveLength(1)
    expect(metadataCreates[0]?.isPrivate).toBe(false)
    expect(metadataCreates[0]?.generalAccess).toBe('edit')
    expect(metadataSelects[0]).toEqual(PUBLIC_METADATA_SELECT)

    const open = await createDocumentWithContent(prisma, {
      slug: 'open-doc',
      content: validContent,
      ownerId: null,
      writeAccessMirror: mirror
    })
    expect(open.status).toBe('created')
    expect(mirrorCalls).toHaveLength(1)
  })

  test('refuses isPrivate without an owner using ValidationError before mirror or database writes', async () => {
    const { prisma, metadataCreates } = makePrismaRecorder()
    let mirrorCalls = 0
    const mirror: WriteAccessMirror = async () => {
      mirrorCalls += 1
    }

    await expect(
      createDocumentWithContent(prisma, {
        slug: 'no-owner',
        content: validContent,
        ownerId: null,
        isPrivate: true,
        writeAccessMirror: mirror
      })
    ).rejects.toBeInstanceOf(ValidationError)

    expect(mirrorCalls).toBe(0)
    expect(metadataCreates).toHaveLength(0)
  })

  test('returns invalid-content before writing the access mirror or database rows', async () => {
    const { prisma, metadataCreates } = makePrismaRecorder()
    let mirrorCalls = 0
    const mirror: WriteAccessMirror = async () => {
      mirrorCalls += 1
    }

    const outcome = await createDocumentWithContent(prisma, {
      slug: 'bad-doc',
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'No H1' }] }]
      },
      ownerId: 'user-1',
      isPrivate: true,
      writeAccessMirror: mirror
    })

    expect(outcome.status).toBe('invalid-content')
    expect(mirrorCalls).toBe(0)
    expect(metadataCreates).toHaveLength(0)
  })

  test('writes the access mirror once before the transaction and sets isPrivate true across uniqueSlug retries', async () => {
    const { prisma, events, metadataCreates } = makePrismaRecorder({ collideFirst: true })
    const mirrorCalls: Array<Parameters<WriteAccessMirror>[0]> = []
    const mirror: WriteAccessMirror = async (params) => {
      events.push('mirror')
      mirrorCalls.push(params)
    }

    const outcome = await createDocumentWithContent(prisma, {
      slug: 'private-doc',
      content: validContent,
      ownerId: 'user-1',
      isPrivate: true,
      uniqueSlug: true,
      writeAccessMirror: mirror
    })

    expect(outcome.status).toBe('created')
    expect(mirrorCalls).toHaveLength(1)
    expect(mirrorCalls[0]).toEqual({
      documentId: metadataCreates[0]?.documentId as string,
      generalAccess: 'invite',
      isPrivate: true,
      ownerId: 'user-1',
      isDeleted: false
    })
    expect(events).toEqual(['mirror', 'tx:1', 'tx:2'])
    expect(metadataCreates[0]?.isPrivate).toBe(true)
  })

  test('rethrows 503 AppError from the access mirror without wrapping it as DatabaseError or writing rows', async () => {
    const { prisma, metadataCreates } = makePrismaRecorder()
    const mirror: WriteAccessMirror = async () => {
      throw new AppError('Document access could not be saved', 503, 'SERVICE_UNAVAILABLE')
    }

    let caught: unknown
    try {
      await createDocumentWithContent(prisma, {
        slug: 'mirror-down',
        content: validContent,
        ownerId: 'user-1',
        isPrivate: true,
        writeAccessMirror: mirror
      })
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(AppError)
    expect((caught as AppError).statusCode).toBe(503)
    expect((caught as AppError).code).toBe('SERVICE_UNAVAILABLE')
    expect(metadataCreates).toHaveLength(0)
  })

  test('logs a warning via mirrorOwnedDocumentAccessBestEffort when a public owned doc mirror fails without throwing', async () => {
    const { prisma } = makePrismaRecorder()
    const warnSpy = spyOn(logger, 'warn').mockImplementation(() => {})
    try {
      const outcome = await createDocumentWithContent(prisma, {
        slug: 'public-mirror-warn',
        content: validContent,
        ownerId: 'user-1',
        writeAccessMirror: async () => {
          throw new Error('supabase mirror outage')
        }
      })

      expect(outcome.status).toBe('created')
      expect(warnSpy).toHaveBeenCalled()
    } finally {
      warnSpy.mockRestore()
    }
  })

  test('persists verified viaApp for MCP actor creates and leaves viaApp null for REST API creates (#899)', async () => {
    const { prisma, versionCreates } = makePrismaRecorder()
    const noopMirror: WriteAccessMirror = async () => {}

    await createDocumentWithContent(prisma, {
      slug: 'mcp-claude-doc',
      content: validContent,
      ownerId: 'user-1',
      actor: { sub: 'user-1', viaApp: 'Claude' },
      writeAccessMirror: noopMirror
    })
    await createDocumentWithContent(prisma, {
      slug: 'mcp-fallback-doc',
      content: validContent,
      ownerId: 'user-1',
      actor: { sub: 'user-1' },
      writeAccessMirror: noopMirror
    })
    await createDocumentWithContent(prisma, {
      slug: 'rest-api-doc',
      content: validContent,
      ownerId: null,
      writeAccessMirror: noopMirror
    })

    expect(versionCreates.map((r) => ({ trigger: r.trigger, viaApp: r.viaApp }))).toEqual([
      { trigger: 'mcp', viaApp: 'Claude' },
      { trigger: 'mcp', viaApp: 'AI' },
      { trigger: 'api', viaApp: null }
    ])
  })

  test('rejects plain create with 409 Conflict and suffixes uniqueSlug create when an alias holds the slug (#619)', async () => {
    const noopMirror: WriteAccessMirror = async () => {}

    const plain = makePrismaRecorder({ heldAliasSlugs: ['retired-slug'] })
    await expect(
      createDocumentWithContent(plain.prisma, {
        slug: 'retired-slug',
        content: validContent,
        ownerId: null,
        writeAccessMirror: noopMirror
      })
    ).rejects.toMatchObject({ statusCode: 409 })
    expect(plain.metadataCreates).toHaveLength(0)

    const unique = makePrismaRecorder({ heldAliasSlugs: ['retired-slug'] })
    const outcome = await createDocumentWithContent(unique.prisma, {
      slug: 'retired-slug',
      content: validContent,
      ownerId: null,
      uniqueSlug: true,
      writeAccessMirror: noopMirror
    })
    expect(outcome.status).toBe('created')
    expect(unique.metadataCreates[0]?.slug).toMatch(/^retired-slug-/)
  })
})
