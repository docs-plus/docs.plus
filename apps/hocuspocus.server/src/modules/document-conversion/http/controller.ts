import type { Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { Logger } from 'pino'
import slugify from 'slugify'

import { authUnavailableResponse } from '../../../api/middleware/auth'
import type { PrismaClient } from '../../../generated/prisma/client'
import { fail, ok } from '../../../http/envelope'
import {
  canExportDocument,
  type GeneralAccess,
  hasRoleAtLeast,
  isDocumentOwner,
  resolveCallerDocumentAccess,
  resolveGeneralAccess
} from '../../../lib/documentAccess'
import {
  LARGE_DECODE_BYTES,
  LARGE_DECODE_WAIT_MS,
  largeDecodeGate
} from '../../../lib/largeDecodeGate'
import type { ReadLiveSnapshot } from '../../../lib/liveSnapshotClient'
import { ydocToPmJson } from '../../../lib/nested-flat-migration'
import { createSingleFlight } from '../../../lib/singleFlight'
import { resolveDocumentBySlug } from '../../../lib/slug'
import { findHeadRow } from '../../document-content/infra/contentStore'
import { MAX_CONTENT_DEPTH, MAX_CONTENT_NODES } from '../../document-content/types'
import { exportDocx } from '../domain/docxExport'
import { importDocx, TooManyImagesError } from '../domain/docxImport'
import { titleHeadingText } from '../domain/ensureTitleHeading'
import { checkImportSize, type ImportSizeRefusal } from '../domain/importGuards'
import { exportMarkdown } from '../domain/markdownExport'
import {
  MarkdownTooDeepError,
  MAX_MARKDOWN_NESTING,
  toImportResult
} from '../domain/markdownImport'
import {
  MarkdownParserBusyError,
  MarkdownTooSlowError,
  parseMarkdownIsolated
} from '../domain/markdownParser'
import { exportOdt } from '../domain/odtExport'
import {
  ENTRY_COUNT_MISMATCH,
  PART_TOO_LARGE,
  TOO_MANY_TAGS,
  zipInflateSize
} from '../domain/zipInflateSize'
import { createImageUpload } from '../infra/imageUpload'
import type { ExportFormat, ImportFormat, TiptapDocJson } from '../types'
import {
  IMPORT_MULTIPART_SLACK_BYTES,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_IMAGES,
  MAX_IMPORT_WORD_PARTS_BYTES,
  MAX_IMPORT_WORD_TAGS,
  MAX_IMPORT_YJS_BYTES,
  MAX_INFLATED_IMPORT_BYTES,
  MAX_MARKDOWN_CHARS,
  MAX_MARKDOWN_READ_HEAD_BYTES,
  MAX_OWNER_IMPORT_BYTES,
  startsWith
} from '../types'

interface ConversionMeta {
  slug: string
  ownerId: string | null
  deletedAt: Date | null
  generalAccess?: GeneralAccess | null
  disableViewerExport?: boolean
  isPrivate: boolean
  readOnly: boolean
}

// The shared `findDocumentMeta` projection carries no access columns, so the gate
// fields ride this one lookup instead of a second round trip per request.
const findConversionMeta = (
  prisma: PrismaClient,
  documentId: string
): Promise<ConversionMeta | null> =>
  prisma.documentMetadata.findUnique({
    where: { documentId },
    select: {
      slug: true,
      ownerId: true,
      deletedAt: true,
      generalAccess: true,
      disableViewerExport: true,
      isPrivate: true,
      readOnly: true
    }
  })

/** Service-role passes. User tokens resolve orthogonal access and fail closed on lookup error. */
const deny = async (
  c: Context,
  prisma: PrismaClient,
  documentId: string,
  meta: ConversionMeta,
  want: 'read' | 'write' | 'export'
): Promise<Response | null> => {
  if (c.get('serviceRole')) return null

  const caller = { userId: c.get('userId'), isAnonymous: c.get('user')?.is_anonymous }
  // Export needs `full-resolution` so elevated `edit`/`full` grantees on a public
  // `view`/`comment` document are not falsely blocked by `disableViewerExport`.
  const accessWant = want === 'export' ? 'full-resolution' : want
  const resolution = await resolveCallerDocumentAccess(prisma, documentId, meta, caller, {
    want: accessWant
  })

  switch (resolution.status) {
    case 'allow':
      if (want === 'write' && !hasRoleAtLeast(resolution.effectiveRole, 'edit')) {
        return fail(c, 403, 'FORBIDDEN', 'This document is read-only')
      }
      if (
        want === 'export' &&
        !canExportDocument({
          effectiveRole: resolution.effectiveRole,
          disableViewerExport: meta.disableViewerExport
        })
      ) {
        return fail(c, 403, 'FORBIDDEN', 'Export is disabled for this document')
      }
      return null
    case 'not-found':
      return fail(c, 404, 'NOT_FOUND', 'Document not found')
    case 'unavailable':
      return authUnavailableResponse(c)
    case 'sign-in-required':
      return fail(c, 401, 'UNAUTHORIZED', 'Sign in to access this document')
    case 'denied':
      return fail(c, 403, 'FORBIDDEN', 'This document is private')
  }
}

const EXPORT_MEDIA_TYPES: Record<ExportFormat, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  md: 'text/markdown; charset=utf-8',
  odt: 'application/vnd.oasis.opendocument.text'
}

// Strict slugify emits `[a-z0-9-]` or nothing at all. An all-emoji title would
// otherwise degenerate to `filename=".docx"`, and only slugified text is safe to
// interpolate into the header.
const exportFilename = (
  title: string,
  slug: string,
  documentId: string,
  format: ExportFormat
): string => {
  const strict = (value: string): string => slugify(value, { lower: true, strict: true })
  return `${strict(title) || strict(slug) || documentId}.${format}`
}

const renderExport = async (
  format: ExportFormat,
  doc: TiptapDocJson,
  title: string,
  mediaBaseUrl: string | null,
  mediaCookie: string | null
): Promise<Uint8Array> => {
  switch (format) {
    case 'docx':
      return exportDocx(doc, title, mediaBaseUrl, mediaCookie)
    case 'md':
      return Buffer.from(exportMarkdown(doc), 'utf8')
    case 'odt':
      return exportOdt(doc, title)
    default: {
      const exhaustive: never = format
      return exhaustive
    }
  }
}

export interface ExportControllerDeps {
  prisma: PrismaClient
  logger: Logger
  /** Doubles as the DOCX image allowlist — see `renderDocumentHtml`. */
  mediaPublicBaseUrl: string | null
  mediaCookieFor: (uid: string) => string | null
  largeDecodeWaitMs?: number
  readLiveSnapshot?: ReadLiveSnapshot
}

const EXPORT_BUSY_RETRY_SECONDS = '10'

export const createGetExportHandler =
  (deps: ExportControllerDeps) =>
  async (c: Context): Promise<Response> => {
    const documentId = c.req.param('documentId') as string
    const { format } = c.req.valid('query' as never) as { format: ExportFormat }

    const meta = await findConversionMeta(deps.prisma, documentId)
    if (!meta || meta.deletedAt) return fail(c, 404, 'NOT_FOUND', 'Document not found')
    const denied = await deny(c, deps.prisma, documentId, meta, 'export')
    if (denied) return denied

    // Prefer live room Yjs bytes over Postgres so recent edits inside the store
    // debounce window export immediately (#967). Fails open to stored head.
    const requestId = c.get('requestId') as string | undefined
    let liveBytes: Uint8Array | null = null
    if (deps.readLiveSnapshot) {
      const candidate = await deps.readLiveSnapshot(documentId, requestId).catch(() => null)
      if (candidate && candidate.byteLength > 0) {
        liveBytes = candidate
      }
    }

    const head = liveBytes ? null : await findHeadRow(deps.prisma, documentId)
    const snapshotBytes = liveBytes ?? head?.data ?? null
    const snapshotSource = liveBytes ? 'live' : 'stored'
    // Metadata without a snapshot is a document nobody has persisted yet, which
    // exports as an empty file rather than a 404 — same rule as GET /content.
    const gated = await largeDecodeGate.runAsync(
      {
        bytes: snapshotBytes?.byteLength ?? 0,
        route: 'export',
        waitMs: deps.largeDecodeWaitMs ?? LARGE_DECODE_WAIT_MS
      },
      async (): Promise<
        { ok: true; bytes: Uint8Array; title: string } | { ok: false; response: Response }
      > => {
        let doc: TiptapDocJson = { type: 'doc', content: [] }
        if (snapshotBytes) {
          const decoded = ydocToPmJson(snapshotBytes)
          if (!decoded.ok) {
            deps.logger.error(
              {
                err: decoded.error,
                documentId,
                source: snapshotSource,
                ...(head ? { version: head.version } : {})
              },
              'Snapshot decode failed'
            )
            return {
              ok: false,
              response: fail(
                c,
                500,
                'INTERNAL_SERVER_ERROR',
                'Stored document content could not be decoded'
              )
            }
          }
          doc = decoded.json as unknown as TiptapDocJson
        }

        const title = titleHeadingText(doc) || meta.slug
        // The gate above already allowed this read. The media route still needs the
        // owner's cookie, or a Private document exports with no images.
        const mediaCookie =
          resolveGeneralAccess(meta) === 'invite' && meta.ownerId
            ? deps.mediaCookieFor(meta.ownerId)
            : null
        try {
          const bytes = await renderExport(format, doc, title, deps.mediaPublicBaseUrl, mediaCookie)
          return { ok: true, bytes, title }
        } catch (error) {
          deps.logger.error({ err: error, documentId, format }, 'Document export failed')
          return {
            ok: false,
            response: fail(
              c,
              500,
              'INTERNAL_SERVER_ERROR',
              `The document could not be converted to ${format}`
            )
          }
        }
      }
    )

    if (!gated.ok) {
      deps.logger.warn(
        {
          documentId,
          snapshotBytes: snapshotBytes?.byteLength ?? 0,
          source: snapshotSource,
          format
        },
        'Export refused: large decode slot busy'
      )
      c.header('Retry-After', EXPORT_BUSY_RETRY_SECONDS)
      return fail(
        c,
        503,
        'SERVICE_UNAVAILABLE',
        'A large document is being read. Try again shortly.'
      )
    }

    if (!gated.value.ok) return gated.value.response
    const { bytes, title } = gated.value

    // Only the 200 leaves the house envelope — a binary body cannot carry it.
    return new Response(bytes, {
      headers: {
        'Content-Type': EXPORT_MEDIA_TYPES[format],
        'Content-Disposition': `attachment; filename="${exportFilename(title, meta.slug, documentId, format)}"`
      }
    })
  }

export interface MarkdownReadControllerDeps {
  prisma: PrismaClient
  logger: Logger
}

type PublicMarkdownOutcome =
  | { kind: 'ok'; markdown: string }
  | { kind: 'not-found' }
  | { kind: 'too-large' }
  | { kind: 'decode-error' }

/**
 * Reads a public document's head snapshot only when `octet_length(data) <= maxBytes`,
 * so oversized blobs never leave Postgres or decode in `rest-api`'s 512M cgroup.
 */
const readPublicHeadWithin = async (
  prisma: PrismaClient,
  documentId: string,
  maxBytes: number
): Promise<{ version: number; data: Uint8Array | null } | null> => {
  const rows = await prisma.$queryRaw<{ version: number; data: Uint8Array | null }[]>`
    SELECT version, CASE WHEN octet_length(data) <= ${maxBytes} THEN data END AS data
    FROM "Documents"
    WHERE "documentId" = ${documentId}
    ORDER BY version DESC
    LIMIT 1
  `
  return rows[0] ?? null
}

/**
 * Public Markdown read by slug (`GET /api/documents/:slug/markdown`, #822).
 * Never drafts a row. Fails closed with 404 on missing, trashed, Private, or
 * unpersisted-version documents so Private existence never leaks. Coalesces
 * concurrent reads of a hot document through `createSingleFlight`.
 */
const MARKDOWN_META_SELECT = {
  documentId: true,
  generalAccess: true,
  disableViewerExport: true,
  isPrivate: true,
  readOnly: true,
  deletedAt: true
} as const

export const createGetMarkdownHandler = (deps: MarkdownReadControllerDeps) => {
  const renderOnce = createSingleFlight<PublicMarkdownOutcome>()

  return async (c: Context): Promise<Response> => {
    const rawSlug = c.req.param('slug')?.trim()
    if (!rawSlug) return fail(c, 404, 'NOT_FOUND', 'Document not found')

    const meta =
      (await resolveDocumentBySlug(deps.prisma, rawSlug, MARKDOWN_META_SELECT))?.row ?? null

    if (!meta || meta.deletedAt) {
      return fail(c, 404, 'NOT_FOUND', 'Document not found')
    }
    const generalAccess = resolveGeneralAccess(meta)
    if (generalAccess === 'invite') {
      return fail(c, 404, 'NOT_FOUND', 'Document not found')
    }
    if (
      !canExportDocument({
        effectiveRole: generalAccess,
        disableViewerExport: meta.disableViewerExport
      })
    ) {
      return fail(c, 403, 'FORBIDDEN', 'Export is disabled for this document')
    }

    let outcome: PublicMarkdownOutcome
    try {
      outcome = await renderOnce(meta.documentId, async () => {
        const head = await readPublicHeadWithin(
          deps.prisma,
          meta.documentId,
          MAX_MARKDOWN_READ_HEAD_BYTES
        )
        if (!head) return { kind: 'not-found' }
        if (!head.data) return { kind: 'too-large' }

        const decoded = ydocToPmJson(head.data)
        if (!decoded.ok) {
          deps.logger.error(
            { err: decoded.error, documentId: meta.documentId, version: head.version },
            'Public markdown snapshot decode failed'
          )
          return { kind: 'decode-error' }
        }

        return {
          kind: 'ok',
          markdown: exportMarkdown(decoded.json as unknown as TiptapDocJson)
        }
      })
    } catch (error) {
      deps.logger.error(
        { err: error, documentId: meta.documentId },
        'Public markdown conversion failed'
      )
      return fail(c, 500, 'INTERNAL_SERVER_ERROR', 'The document could not be converted to md')
    }

    if (outcome.kind === 'not-found') {
      return fail(c, 404, 'NOT_FOUND', 'Document not found')
    }
    if (outcome.kind === 'too-large') {
      return fail(
        c,
        413,
        'PAYLOAD_TOO_LARGE',
        `Document exceeds the ${MAX_MARKDOWN_READ_HEAD_BYTES}-byte Markdown read limit`
      )
    }
    if (outcome.kind === 'decode-error') {
      return fail(c, 500, 'INTERNAL_SERVER_ERROR', 'Stored document content could not be decoded')
    }

    const body = Buffer.from(outcome.markdown, 'utf8')
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': EXPORT_MEDIA_TYPES.md,
        'Content-Length': String(body.byteLength),
        Vary: 'Accept',
        'X-Robots-Tag': 'noindex, nofollow',
        'Cache-Control': 'no-store'
      }
    })
  }
}

const UPLOAD_FIELD = 'documentFile'

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04]
const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0]

type UploadKind = ImportFormat | 'legacy-doc'

// Extensions and declared MIME types both lie often enough that the container is
// the only honest signal. OOXML is a zip, and OLE2 is a real `.doc`. Markdown has
// no magic, so it is the residue — the strict decode below is its real gate.
const sniffUpload = (bytes: Uint8Array): UploadKind => {
  if (startsWith(bytes, ZIP_MAGIC)) return 'docx'
  if (startsWith(bytes, OLE2_MAGIC)) return 'legacy-doc'
  return 'md'
}

// `fatal` is what rejects a binary upload that fell through the sniff. The default
// BOM handling strips the U+FEFF a Windows editor writes. A kept U+FEFF hides the
// opening `#`, and the whole file imports as one promoted paragraph.
const decodeUtf8 = (bytes: Uint8Array): string | null => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

const IMPORT_FAILED: Record<ImportFormat, string> = {
  docx: 'The upload could not be read as a Word document',
  md: 'The upload could not be read as Markdown'
}

const uploadCap = (isOwner: boolean): number =>
  isOwner ? MAX_OWNER_IMPORT_BYTES : MAX_IMPORT_BYTES

const uploadTooLarge = (c: Context, isOwner: boolean): Response =>
  fail(
    c,
    413,
    'PAYLOAD_TOO_LARGE',
    isOwner
      ? `The upload exceeds the owner's ${MAX_OWNER_IMPORT_BYTES}-byte limit`
      : `The upload exceeds the ${MAX_IMPORT_BYTES}-byte limit; only the document owner may import up to ${MAX_OWNER_IMPORT_BYTES} bytes`
  )

// Built per request, after the owner is known, so nobody buffers past their own cap.
// It reads Content-Length when there is one, and counts a chunked body as it arrives.
const refuseOverCap = async (c: Context, isOwner: boolean): Promise<Response | null> =>
  (await bodyLimit({
    maxSize: uploadCap(isOwner) + IMPORT_MULTIPART_SLACK_BYTES,
    onError: (limited) => uploadTooLarge(limited, isOwner)
  })(c, async () => {})) || null

const SIZE_REFUSALS: Record<ImportSizeRefusal, string> = {
  TOO_MANY_NODES: `The import holds more than ${MAX_CONTENT_NODES} nodes, the most one document may hold`,
  TOO_DEEP: `The import nests deeper than ${MAX_CONTENT_DEPTH} levels, the most one document may hold`,
  TOO_LARGE_TO_OPEN: `The import encodes past ${MAX_IMPORT_YJS_BYTES} bytes, so a browser could not load the document`
}

// Matches the large-decode gate's own wait, so a retry lands after one parse.
const IMPORT_BUSY_RETRY_SECONDS = '10'
const IMPORT_BUSY_MESSAGE = 'Another import is running on this server. Try again in a few seconds.'

export interface ImportControllerDeps {
  prisma: PrismaClient
  logger: Logger
  mediaPublicBaseUrl: string | null
}

/**
 * No database write and no content mutation. The webapp applies the result in
 * the browser, through its own editor. Admission still costs write access,
 * because a locked document's readers can never apply the result.
 */
export const createPostImportHandler =
  (deps: ImportControllerDeps) =>
  async (c: Context): Promise<Response> => {
    const documentId = c.req.param('documentId') as string

    const meta = await findConversionMeta(deps.prisma, documentId)
    if (!meta || meta.deletedAt) return fail(c, 404, 'NOT_FOUND', 'Document not found')
    const denied = await deny(c, deps.prisma, documentId, meta, 'write')
    if (denied) return denied

    // The owner flag comes from the stored `ownerId`, never from the client.
    const isOwner = isDocumentOwner(meta, c.get('userId'))
    const overCap = await refuseOverCap(c, isOwner)
    if (overCap) return overCap

    let form: FormData
    try {
      form = await c.req.formData()
    } catch {
      return fail(c, 400, 'VALIDATION_ERROR', 'Expected a multipart/form-data body')
    }

    const upload = form.get(UPLOAD_FIELD)
    if (!(upload instanceof File)) {
      return fail(c, 400, 'VALIDATION_ERROR', `Expected a file in the \`${UPLOAD_FIELD}\` field`)
    }
    if (upload.size > uploadCap(isOwner)) return uploadTooLarge(c, isOwner)

    const buffer = Buffer.from(await upload.arrayBuffer())
    const kind = sniffUpload(buffer)
    if (kind === 'legacy-doc') {
      return fail(
        c,
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        'legacy .doc is not supported — re-save as .docx'
      )
    }

    // A 306 KiB upload can unpack to 40 MiB, so every import takes the slot. No
    // queue: a second import answers at once instead of stacking loop blocks.
    const gated = await largeDecodeGate.runAsync(
      {
        bytes: Math.max(LARGE_DECODE_BYTES, buffer.length),
        route: 'import',
        waitMs: 0
      },
      () => convertUpload(c, deps, { documentId, slug: meta.slug, buffer, kind })
    )
    if (!gated.ok) {
      deps.logger.warn({ code: 'IMPORT_BUSY', uploadBytes: buffer.length }, 'Import refused')
      c.header('Retry-After', IMPORT_BUSY_RETRY_SECONDS)
      return fail(c, 503, 'IMPORT_BUSY', IMPORT_BUSY_MESSAGE)
    }
    return gated.value
  }

interface ConvertUploadInput {
  documentId: string
  slug: string
  buffer: Buffer
  kind: ImportFormat
}

const convertUpload = async (
  c: Context,
  deps: ImportControllerDeps,
  { documentId, slug, buffer, kind }: ConvertUploadInput
): Promise<Response> => {
  // mammoth's unzip is unbounded, so the upload cap alone lets a few hundred
  // compressed KiB inflate the process to death.
  if (kind === 'docx') {
    const unpacked = zipInflateSize(
      buffer,
      MAX_INFLATED_IMPORT_BYTES,
      MAX_IMPORT_WORD_PARTS_BYTES,
      MAX_IMPORT_WORD_TAGS
    )
    // Unmeasured is refused, not admitted: the walk alone bounds mammoth's unzip.
    if (unpacked === null) {
      deps.logger.warn({ code: 'ZIP_UNREADABLE', uploadBytes: buffer.length }, 'Import refused')
      return fail(c, 422, 'UNPROCESSABLE_ENTITY', IMPORT_FAILED.docx)
    }
    if (unpacked === PART_TOO_LARGE) {
      deps.logger.warn(
        { code: 'WORD_PART_TOO_LARGE', uploadBytes: buffer.length },
        'Import refused'
      )
      return fail(
        c,
        413,
        'WORD_PART_TOO_LARGE',
        `The word/*.xml parts together unpack to more than the ${MAX_IMPORT_WORD_PARTS_BYTES}-byte limit`
      )
    }
    if (unpacked === TOO_MANY_TAGS) {
      deps.logger.warn({ code: 'WORD_TOO_MANY_TAGS', uploadBytes: buffer.length }, 'Import refused')
      return fail(
        c,
        413,
        'WORD_TOO_MANY_TAGS',
        `The word/*.xml parts together hold more than ${MAX_IMPORT_WORD_TAGS} paragraph and run tags`
      )
    }
    if (unpacked === ENTRY_COUNT_MISMATCH) {
      deps.logger.warn(
        { code: 'ZIP_ENTRY_COUNT_MISMATCH', uploadBytes: buffer.length },
        'Import refused'
      )
      return fail(
        c,
        422,
        'UNPROCESSABLE_ENTITY',
        'The upload is not a valid zip: its directory does not match its entry count'
      )
    }
    if (unpacked > MAX_INFLATED_IMPORT_BYTES) {
      return fail(
        c,
        413,
        'PAYLOAD_TOO_LARGE',
        `The upload unpacks to more than the ${MAX_INFLATED_IMPORT_BYTES}-byte limit`
      )
    }
  }

  let markdown: string | null = null
  if (kind === 'md') {
    markdown = decodeUtf8(buffer)
    if (markdown === null) {
      return fail(c, 422, 'UNPROCESSABLE_ENTITY', 'The upload is neither a .docx file nor text')
    }
    // A reject, never a truncate, for owner and non-owner alike. Hostile Markdown
    // past this blocks the event loop for minutes (bench-import.ts).
    if (markdown.length > MAX_MARKDOWN_CHARS) {
      return fail(
        c,
        413,
        'PAYLOAD_TOO_LARGE',
        `Markdown is capped at ${MAX_MARKDOWN_CHARS} characters — convert the document to .docx and import that instead`
      )
    }
  }

  try {
    const result =
      markdown === null
        ? await importDocx(buffer, {
            fallbackTitle: slug,
            uploadImage: createImageUpload({ documentId, publicBaseUrl: deps.mediaPublicBaseUrl })
          })
        : toImportResult(await parseMarkdownIsolated(markdown), slug)
    // Refused here, the replace never reaches the room, so nothing is saved.
    const refusal = checkImportSize(result.content)
    if (refusal) return fail(c, 413, refusal, SIZE_REFUSALS[refusal])
    return ok(c, result)
  } catch (error) {
    if (error instanceof MarkdownTooDeepError) {
      deps.logger.warn(
        { code: 'TOO_DEEP', uploadBytes: buffer.length, depth: error.depth },
        'Import refused'
      )
      return fail(
        c,
        413,
        'TOO_DEEP',
        `Markdown nests deeper than ${MAX_MARKDOWN_NESTING} levels, the most one import may nest`
      )
    }
    if (error instanceof MarkdownTooSlowError) {
      deps.logger.warn({ code: 'TOO_COMPLEX', uploadBytes: buffer.length }, 'Import refused')
      return fail(
        c,
        413,
        'TOO_COMPLEX',
        'Markdown takes too long to parse. Split the file and import each part.'
      )
    }
    if (error instanceof MarkdownParserBusyError) {
      deps.logger.warn({ code: 'IMPORT_BUSY', uploadBytes: buffer.length }, 'Import refused')
      c.header('Retry-After', IMPORT_BUSY_RETRY_SECONDS)
      return fail(c, 503, 'IMPORT_BUSY', IMPORT_BUSY_MESSAGE)
    }
    if (error instanceof TooManyImagesError) {
      deps.logger.warn(
        { code: 'TOO_MANY_IMAGES', uploadBytes: buffer.length, images: error.images },
        'Import refused'
      )
      return fail(
        c,
        413,
        'TOO_MANY_IMAGES',
        `The upload holds more than ${MAX_IMPORT_IMAGES} images, the most one import may hold`
      )
    }
    // A truncated or re-zipped file passes the magic-byte sniff and only fails
    // here, so this stays the caller's problem — retrying will not fix it.
    deps.logger.error({ err: error, documentId, format: kind }, 'Document import failed')
    return fail(c, 422, 'UNPROCESSABLE_ENTITY', IMPORT_FAILED[kind])
  }
}
