import { describe, expect, test } from 'bun:test'
import { PREAMBLE_SECTION_KEY, SECTION_PRINT_VERSION } from '@docs.plus/doc-diff'
import { TiptapTransformer } from '@hocuspocus/transformer'
import * as Y from 'yjs'

import { EMPTY_DOCUMENT_GRID_PREVIEW } from '../documentGridPreview'
import { migrationExtensions } from '../migration-extensions'
import {
  computeDocumentSectionPrintsOutcome,
  extractSnapshotProjection,
  persistSnapshotProjection,
  type ProjectionPrismaClient,
  writeHeadMetadataProjection
} from '../snapshotProjection'

const snapshot = (content: Record<string, unknown>[]): Uint8Array =>
  Y.encodeStateAsUpdate(
    TiptapTransformer.toYdoc({ type: 'doc', content }, 'default', migrationExtensions)
  )

const docWithHeading = (title: string, body: string, tocId: string) => [
  {
    type: 'heading',
    attrs: { level: 1, 'toc-id': tocId },
    content: [{ type: 'text', text: title }]
  },
  {
    type: 'paragraph',
    content: [{ type: 'text', text: body }]
  }
]

interface CapturedQuery {
  sql: string
  values: unknown[]
}

/**
 * In-memory fake for `ProjectionPrismaClient` that records raw SQL templates/params
 * and simulates head-guarded `DocumentMetadata` UPDATE + `Documents.sectionPrints` CTE.
 */
function createProjectionFake(opts?: {
  headVersion?: number
  priorPrints?: string | null
  failFirstMetadataWrite?: boolean
  failAllMetadataWrites?: boolean
  failSectionPrintsWrite?: boolean
}) {
  const queries: CapturedQuery[] = []
  let headVersion = opts?.headVersion ?? 1
  let storedCardData: string | null = null
  let storedPreview: string | null = null
  const storedPrints = new Map<number, string | null>()
  if (opts?.priorPrints !== undefined && headVersion > 1) {
    storedPrints.set(headVersion - 1, opts.priorPrints)
  }
  let metadataAttempts = 0

  const prisma: ProjectionPrismaClient = {
    $executeRaw: (async () => 0) as ProjectionPrismaClient['$executeRaw'],
    $queryRaw: (async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?')
      queries.push({ sql, values })

      if (sql.includes('UPDATE "DocumentMetadata"')) {
        metadataAttempts += 1
        if (opts?.failAllMetadataWrites) throw new Error('22P05 invalid jsonb')
        if (opts?.failFirstMetadataWrite && metadataAttempts === 1) {
          throw new Error('22P05 unsupported unicode escape')
        }
        const [cardPayload, previewPayload, hasPreview, _docId1, _docId2, version] = values as [
          string | null,
          string | null,
          boolean,
          string,
          string,
          number
        ]
        if (version !== headVersion) return []
        const cardChanged = storedCardData !== cardPayload
        const previewChanged = hasPreview && storedPreview !== previewPayload
        if (!cardChanged && !previewChanged) return []
        storedCardData = cardPayload
        if (hasPreview) storedPreview = previewPayload
        return [{ cardChanged }]
      }

      if (sql.includes('UPDATE "Documents"') && sql.includes('"sectionPrints"')) {
        if (opts?.failSectionPrintsWrite) throw new Error('sectionPrints db error')
        const [_docId1, versionPrev, printsPayload, _docId2, versionCur] = values as [
          string,
          number,
          string,
          string,
          number
        ]
        expect(versionPrev).toBe(versionCur)
        storedPrints.set(versionCur, printsPayload)
        const prev = storedPrints.get(versionCur - 1) ?? null
        return [{ unchanged: prev !== null && printsPayload !== null && prev === printsPayload }]
      }

      throw new Error(`Unexpected query: ${sql}`)
    }) as ProjectionPrismaClient['$queryRaw']
  }

  return {
    prisma,
    queries,
    setHeadVersion: (v: number) => {
      headVersion = v
    },
    getState: () => ({ storedCardData, storedPreview, storedPrints })
  }
}

describe('snapshotProjection', () => {
  test('computeDocumentSectionPrintsOutcome computes Preamble + heading prints and enforces caps', () => {
    const sampleDoc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Intro preamble' }] },
        {
          type: 'heading',
          attrs: { level: 1, 'toc-id': 'h1' },
          content: [{ type: 'text', text: 'Title' }]
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'Body text' }] }
      ]
    }

    const ok = computeDocumentSectionPrintsOutcome(sampleDoc, 512)
    expect(ok.reason).toBeNull()
    expect(ok.prints?.v).toBe(SECTION_PRINT_VERSION)
    expect(ok.prints?.s[PREAMBLE_SECTION_KEY]).toBeString()
    expect(ok.prints?.s.h1).toBeString()

    expect(computeDocumentSectionPrintsOutcome(sampleDoc, 999, { maxBytes: 500 })).toEqual({
      prints: null,
      reason: 'byte-cap'
    })
    expect(computeDocumentSectionPrintsOutcome(sampleDoc, 100, { maxSections: 1 })).toEqual({
      prints: null,
      reason: 'section-cap'
    })
    expect(computeDocumentSectionPrintsOutcome(sampleDoc, 100, { maxJsonBytes: 10 })).toEqual({
      prints: null,
      reason: 'json-cap'
    })
    expect(computeDocumentSectionPrintsOutcome(null, 100)).toEqual({
      prints: null,
      reason: 'invalid-doc'
    })
  })

  test('writes cardData + preview in one head-guarded UPDATE and writes 0 rows for BOTH on stale version', async () => {
    const fake = createProjectionFake({ headVersion: 2 })
    const bytes = snapshot(docWithHeading('Launch', 'Body text', 'h1'))
    const extracted = extractSnapshotProjection({ documentId: 'doc-1', versionData: bytes })

    expect(extracted.decodeOk).toBe(true)
    expect(extracted.cardPayload).not.toBeNull()
    expect(extracted.printsPayload).not.toBeNull()

    // Stale version (1 < headVersion 2) updates neither cardData nor preview.
    const stale = await persistSnapshotProjection(fake.prisma, {
      documentId: 'doc-1',
      version: 1,
      extracted,
      writeSectionPrints: false
    })
    expect(stale.metadataUpdated).toBe(false)
    expect(stale.cardOutcome).toBe('skipped')
    expect(fake.getState().storedCardData).toBeNull()
    expect(fake.getState().storedPreview).toBeNull()

    // Matching head version writes both in a single DocumentMetadata UPDATE.
    const fresh = await persistSnapshotProjection(fake.prisma, {
      documentId: 'doc-1',
      version: 2,
      extracted
    })
    expect(fresh.metadataUpdated).toBe(true)
    expect(fresh.cardOutcome).toBe('ok')
    expect(fresh.sectionPrintsUnchanged).toBe(false)
    expect(fake.getState().storedCardData).toBe(extracted.cardPayload)
    expect(fake.getState().storedPreview).toBe(extracted.previewPayload)

    // Verify locked SQL contract clauses on the single DocumentMetadata UPDATE.
    const metaQuery = fake.queries.find((q) => q.sql.includes('UPDATE "DocumentMetadata"'))!
    expect(metaQuery.sql).toContain('FOR NO KEY UPDATE OF dm')
    expect(metaQuery.sql).toContain('::text AS jsonb')
    expect(metaQuery.sql).toContain('::int4')
  })

  test('metadata write failure retries fail-closed to cardData = NULL while sectionPrints succeeds', async () => {
    const fake = createProjectionFake({ headVersion: 1, failFirstMetadataWrite: true })
    const bytes = snapshot(docWithHeading('Launch', 'Body text', 'h1'))
    const extracted = extractSnapshotProjection({ documentId: 'doc-1', versionData: bytes })

    const result = await persistSnapshotProjection(fake.prisma, {
      documentId: 'doc-1',
      version: 1,
      extracted
    })
    expect(result.cardOutcome).toBe('nulled')
    expect(result.metadataUpdated).toBe(true)
    expect(fake.getState().storedCardData).toBeNull()
    expect(fake.getState().storedPreview).toBe(JSON.stringify(EMPTY_DOCUMENT_GRID_PREVIEW))
    expect(fake.getState().storedPrints.get(1)).toBe(extracted.printsPayload)
  })

  test('backfill-card-data mode (previewPayload omitted) preserves existing preview', async () => {
    const fake = createProjectionFake({ headVersion: 1 })
    await writeHeadMetadataProjection(fake.prisma, {
      documentId: 'doc-1',
      version: 1,
      cardPayload: '{"old":true}',
      previewPayload: '{"heading":"Keep me","lines":[]}'
    })

    const res = await writeHeadMetadataProjection(fake.prisma, {
      documentId: 'doc-1',
      version: 1,
      cardPayload: '{"fresh":true}'
    })
    expect(res).toEqual({ updated: true, cardChanged: true })
    expect(fake.getState().storedCardData).toBe('{"fresh":true}')
    expect(fake.getState().storedPreview).toBe('{"heading":"Keep me","lines":[]}')
  })

  test('volatile-only edit yields identical prints and sectionPrintsUnchanged: true', async () => {
    const v1 = extractSnapshotProjection({
      documentId: 'doc-1',
      versionData: snapshot([
        {
          type: 'heading',
          attrs: { level: 1, 'toc-id': 'h1' },
          content: [{ type: 'text', text: 'Title' }]
        },
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'docs',
              marks: [{ type: 'hyperlink', attrs: { href: 'https://docs.plus', 'toc-id': 'm1' } }]
            }
          ]
        }
      ])
    })
    const v2 = extractSnapshotProjection({
      documentId: 'doc-1',
      versionData: snapshot([
        {
          type: 'heading',
          attrs: { level: 1, 'toc-id': 'h1' },
          content: [{ type: 'text', text: 'Title' }]
        },
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'docs',
              marks: [{ type: 'hyperlink', attrs: { href: 'https://docs.plus', 'toc-id': 'm2' } }]
            }
          ]
        }
      ])
    })
    expect(v2.printsPayload).toBe(v1.printsPayload)

    const fake = createProjectionFake({ headVersion: 2, priorPrints: v1.printsPayload })
    const res = await persistSnapshotProjection(fake.prisma, {
      documentId: 'doc-1',
      version: 2,
      extracted: v2
    })
    expect(res.sectionPrintsUnchanged).toBe(true)
  })

  test('undecodable bytes fail closed on cardData, empty preview, and sectionPrintsUnchanged: false', async () => {
    const extracted = extractSnapshotProjection({
      documentId: 'doc-bad',
      versionData: new Uint8Array([9, 9, 9, 9])
    })
    expect(extracted.decodeOk).toBe(false)
    expect(extracted.cardPayload).toBeNull()
    expect(extracted.previewPayload).toBe(JSON.stringify(EMPTY_DOCUMENT_GRID_PREVIEW))
    expect(extracted.printsPayload).toBeNull()
    expect(extracted.printsSkipReason).toBe('decode-failed')

    const fake = createProjectionFake({ headVersion: 2, priorPrints: '{"v":"1","s":{}}' })
    const res = await persistSnapshotProjection(fake.prisma, {
      documentId: 'doc-bad',
      version: 2,
      extracted
    })
    expect(res.sectionPrintsUnchanged).toBe(false)
    expect(res.cardOutcome).toBe('nulled')
    expect(fake.getState().storedCardData).toBeNull()
  })
})
