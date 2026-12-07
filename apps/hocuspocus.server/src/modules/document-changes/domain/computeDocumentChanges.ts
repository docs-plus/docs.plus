import { resolveDocumentAnchor } from '../../../lib/documentAnchor'
import { largeDecodeGate } from '../../../lib/largeDecodeGate'
import { toBufferView } from '../../../lib/ydoc'
import { readContent } from '../../document-content/domain/readContent'
import type { TiptapDocJson } from '../../document-content/types'
import type {
  AnchorRef,
  AnchorRow,
  ChangeSummary,
  ComputeDeps,
  ComputeDocumentChanges,
  ComputeOutcome,
  ComputeRequest,
  ProfileLite,
  SectionChange,
  SnapshotBytes,
  WindowSummary
} from '../types'
import { buildSectionTree } from './buildSectionTree'
import { compareDocs, noSectionChanges } from './compareDocs'

/** A factory, not a constant: a shared `triggers` or `contributors` array that one
 *  caller sorted or pushed into would corrupt every later request in the process. */
const emptySummary = (): ChangeSummary => ({
  ...noSectionChanges(),
  versions: 0,
  triggers: [],
  contributors: []
})

/**
 * Derived from the counts the response itself reports, so `changed: true` with a
 * zeroed summary cannot be built. Reading it off the byte compare instead marks
 * a window carrying only the editor's `toc-id` stamping pass as changed, and the
 * digest then mails "0 sections changed".
 */
const anyChanged = (summary: ChangeSummary): boolean =>
  summary.sectionsAdded +
    summary.sectionsRemoved +
    summary.sectionsModified +
    summary.sectionsMoved >
  0

/**
 * Read-only compute over two stored snapshots. The deps are a subset with no auth
 * middleware, so the digest worker imports this factory by deep path.
 */
export const createComputeDocumentChanges = (deps: ComputeDeps): ComputeDocumentChanges => {
  const { prisma } = deps
  const decodeGate = deps.decodeGate ?? largeDecodeGate
  const decodeRoute = deps.decodeRoute ?? 'document-changes'
  const decodeWaitMs = deps.decodeWaitMs
  const fallbackOnPrunedBaseline = Boolean(deps.fallbackOnPrunedBaseline)

  const findMeta = (documentId: string): Promise<{ deletedAt: Date | null } | null> =>
    prisma.documentMetadata.findUnique({
      where: { documentId },
      select: { deletedAt: true }
    })

  // `until` never falls back; `since` falls back only when `fallbackOnPrunedBaseline` is on
  // and retention already pruned version 1 (`oldest.version > 1`).
  const resolveHeadAnchor = async (documentId: string, at: Date): Promise<AnchorRow | null> => {
    const { anchor } = await resolveDocumentAnchor(prisma, documentId, at, {
      fallbackToOldest: false
    })
    return anchor
  }

  const resolveBaselineAnchor = async (documentId: string, at: Date): Promise<AnchorRow | null> => {
    const { anchor, baselinePruned } = await resolveDocumentAnchor(prisma, documentId, at, {
      fallbackToOldest: fallbackOnPrunedBaseline
    })
    if (baselinePruned && anchor?.version === 1) return null
    return anchor
  }

  const fetchWindow = async (
    documentId: string,
    afterVersion: number,
    toVersion: number
  ): Promise<WindowSummary> => {
    const rows = await prisma.$queryRaw<WindowSummary[]>`
      WITH win AS (
        SELECT trigger, "triggeredBy", contributors
        FROM "Documents"
        WHERE "documentId" = ${documentId}
          AND version > ${afterVersion}
          AND version <= ${toVersion}
      )
      SELECT
        (SELECT COUNT(*)::int FROM win) AS versions,
        COALESCE(
          (SELECT ARRAY_AGG(DISTINCT trigger) FROM win WHERE trigger IS NOT NULL),
          ARRAY[]::text[]
        ) AS triggers,
        COALESCE(
          (
            SELECT ARRAY_AGG(DISTINCT uid)
            FROM (
              SELECT "triggeredBy" AS uid FROM win WHERE "triggeredBy" IS NOT NULL AND "triggeredBy" <> ''
              UNION
              SELECT unnest(contributors) AS uid FROM win
            ) u
            WHERE uid IS NOT NULL AND uid <> ''
          ),
          ARRAY[]::text[]
        ) AS "userIds"
    `
    const row = rows[0]
    return {
      versions: Number(row?.versions ?? 0),
      triggers: Array.isArray(row?.triggers) ? row.triggers : [],
      userIds: Array.isArray(row?.userIds) ? row.userIds : []
    }
  }

  const fetchPairBytes = (ids: number[]): Promise<SnapshotBytes[]> =>
    prisma.documents.findMany({
      where: { id: { in: ids } },
      select: { id: true, data: true }
    })

  /** Attribution is decoration: a profile outage drops the names, never the request. */
  const resolveProfiles = async (ids: string[]): Promise<ProfileLite[]> => {
    if (ids.length === 0) return []
    try {
      return await deps.getOwnerProfiles(ids)
    } catch (error) {
      deps.logger.warn({ err: error }, 'Change digest profile lookup failed')
      return []
    }
  }

  const windowSummary = async (
    documentId: string,
    afterVersion: number,
    toVersion: number
  ): Promise<ChangeSummary> => {
    const win = await fetchWindow(documentId, afterVersion, toVersion)
    return {
      ...emptySummary(),
      versions: win.versions,
      triggers: [...win.triggers],
      contributors: await resolveProfiles(win.userIds)
    }
  }

  return async (request: ComputeRequest): Promise<ComputeOutcome> => {
    const startedAt = Date.now()
    const { documentId, since, until, scope } = request

    const meta = await findMeta(documentId)
    if (!meta || meta.deletedAt) return { ok: false, reason: 'not-found' }

    const [head, baseline] = await Promise.all([
      resolveHeadAnchor(documentId, until),
      resolveBaselineAnchor(documentId, since)
    ])

    // One shape for every outcome, so `changed` cannot disagree with the counts
    // beside it.
    const respond = (
      outcome: string,
      anchors: { baseline: AnchorRef | null; head: AnchorRef | null },
      summary: ChangeSummary,
      sections: SectionChange[]
    ): ComputeOutcome => {
      const changed = anyChanged(summary)
      deps.logger.info(
        { documentId, scope, outcome, changed, durationMs: Date.now() - startedAt },
        'Document changes computed'
      )
      return {
        ok: true,
        result: {
          documentId,
          since,
          until,
          ...anchors,
          changed,
          summary,
          ...(scope === 'headings' ? { sections: buildSectionTree(sections) } : {})
        }
      }
    }

    // Head null regardless of whether rows exist: an `until` before the first
    // save has nothing to report, and branching "no head means draft" would run
    // the attribution query against an undefined head version.
    if (!head) return respond('no-head', { baseline: null, head: null }, emptySummary(), [])

    const anchors = {
      baseline: baseline && { version: baseline.version, createdAt: baseline.createdAt },
      head: { version: head.version, createdAt: head.createdAt }
    }

    // Same or newer baseline row: nothing was saved in the window, so `versions: 0` is
    // exact truth and no query can add to it.
    if (baseline && (baseline.id === head.id || baseline.version >= head.version)) {
      return respond('same-anchor', anchors, emptySummary(), [])
    }

    const ids = baseline ? [baseline.id, head.id] : [head.id]
    const [summary, rows] = await Promise.all([
      windowSummary(documentId, baseline?.version ?? 0, head.version),
      fetchPairBytes(ids)
    ])
    // Retention can delete a row between resolving the anchor and reading it. The
    // document still exists, so this is not the same answer as a missing document.
    const headBytes = rows.find((row) => row.id === head.id)
    if (!headBytes) return { ok: false, reason: 'anchor-missing' }
    // Symmetric with the head row above. Treating a vanished baseline as "no
    // baseline" would mail a whole-document-new wall for an untouched document.
    const baselineBytes = baseline ? rows.find((row) => row.id === baseline.id) : undefined
    if (baseline && !baselineBytes) return { ok: false, reason: 'anchor-missing' }

    // A named checkpoint mints a row holding bytes identical to its predecessor.
    // Comparing them costs nothing and skips two decodes (and never touches `decodeGate`).
    if (baselineBytes && toBufferView(baselineBytes.data).equals(toBufferView(headBytes.data))) {
      return respond('identical-bytes', anchors, summary, [])
    }

    // Gate strictly synchronous decode + diff after all SQL and profile HTTP I/O has finished.
    const largestBytes = Math.max(baselineBytes?.data.byteLength ?? 0, headBytes.data.byteLength)
    const gated = await decodeGate.runSync(
      { bytes: largestBytes, route: decodeRoute, waitMs: decodeWaitMs },
      (): ComputeOutcome => {
        const headJson = readContent(headBytes.data, 'json')
        if (!headJson.ok) return { ok: false, reason: 'undecodable', error: headJson.error }
        let baselineJson: TiptapDocJson | null = null
        if (baselineBytes) {
          const read = readContent(baselineBytes.data, 'json')
          if (!read.ok) return { ok: false, reason: 'undecodable', error: read.error }
          baselineJson = read.content
        }

        const { sections, counts } = compareDocs(baselineJson, headJson.content, (error, tocId) =>
          deps.logger.warn({ err: error, documentId, tocId }, 'Section magnitude failed')
        )
        // The window carries zero counts, so the compared counts replace them.
        return respond('computed', anchors, { ...summary, ...counts }, sections)
      }
    )

    if (!gated.ok) return { ok: false, reason: 'busy' }
    return gated.value
  }
}
