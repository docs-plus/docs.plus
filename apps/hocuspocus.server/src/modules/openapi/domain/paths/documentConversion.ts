import { documentIdParamSchema } from '../../../document-content/http/schema'
import { MAX_CONTENT_DEPTH, MAX_CONTENT_NODES } from '../../../document-content/types'
import { exportQuerySchema } from '../../../document-conversion/http/schema'
import {
  MARKDOWN_PARSE_LIMIT_MS,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_IMAGES,
  MAX_IMPORT_WORD_PARTS_BYTES,
  MAX_IMPORT_WORD_TAGS,
  MAX_IMPORT_YJS_BYTES,
  MAX_INFLATED_IMPORT_BYTES,
  MAX_MARKDOWN_CHARS,
  MAX_MARKDOWN_READ_HEAD_BYTES,
  MAX_OWNER_IMPORT_BYTES
} from '../../../document-conversion/types'
import type { JsonSchema, OpenApiPaths, SecurityRequirement } from '../../types'
import { envelopeResponse, rateLimitedRef, rateLimitedResponse } from '../components'
import { dataEnvelope, DOCUMENT_ID_NOTE, toParameters } from '../jsonSchema'

const tags = ['Document content']

/** No anonymous entry: the fallback is `requireUser`, so a tokenless caller is a
 *  401 even on a public document. Access itself is decided per document. */
const security: SecurityRequirement[] = [{ supabaseUserToken: [] }, { serviceRoleKey: [] }]

const documentIdParam = toParameters(documentIdParamSchema, 'path', {
  documentId: DOCUMENT_ID_NOTE
})

const binary: JsonSchema = { type: 'string', format: 'binary' }

const conversionErrors = {
  '400': { $ref: '#/components/responses/ValidationError' },
  '401': { $ref: '#/components/responses/Unauthorized' },
  '403': { $ref: '#/components/responses/Forbidden' },
  '404': { $ref: '#/components/responses/NotFound' },
  '429': rateLimitedRef,
  '500': { $ref: '#/components/responses/InternalError' },
  '503': { $ref: '#/components/responses/ServiceUnavailable' }
}

const importResult: JsonSchema = {
  type: 'object',
  properties: {
    content: { $ref: '#/components/schemas/TiptapDoc' },
    title: { type: 'string' },
    warnings: {
      type: 'array',
      description: 'Everything the conversion changed or dropped. Empty on a clean import.',
      items: {
        type: 'object',
        properties: {
          code: {
            type: 'string',
            enum: [
              'media-placeholder-dropped',
              'title-promoted-paragraph',
              'title-synthesized',
              'tracked-changes-accepted',
              'unsupported-element'
            ]
          },
          message: { type: 'string' }
        },
        required: ['code', 'message']
      }
    }
  },
  required: ['content', 'title', 'warnings']
}

export const documentConversionPaths: OpenApiPaths = {
  '/api/documents/{slug}/markdown': {
    get: {
      operationId: 'getPublicDocumentMarkdown',
      summary: 'Read a public document as Markdown by slug',
      description: `Public read used by content-negotiated \`Accept: text/markdown\` pad requests. Never drafts a row. Resolves current slugs and old link names (\`DocumentSlugAlias\`). Fails closed with 404 for missing, soft-deleted, Private, or unpersisted-version documents so Private existence never leaks. Returns 403 when \`disableViewerExport\` is enabled on a public \`view\` or \`comment\` document. Refuses heads larger than ${MAX_MARKDOWN_READ_HEAD_BYTES} bytes with 413 without decoding them. Concurrent reads of the same document share one head query and decode via single-flight coalescing. Guarded by a dedicated per-IP rate limit (60 requests per 60 seconds).`,
      tags,
      security: [{}],
      parameters: [
        {
          name: 'slug',
          in: 'path',
          required: true,
          description: 'Document slug (normalized before lookup).',
          schema: { type: 'string', minLength: 1 }
        }
      ],
      responses: {
        '200': {
          description: 'The document rendered as UTF-8 Markdown.',
          content: {
            'text/markdown': { schema: { type: 'string' } }
          }
        },
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
        '413': envelopeResponse(
          `The stored head snapshot exceeds ${MAX_MARKDOWN_READ_HEAD_BYTES} bytes.`
        ),
        '429': rateLimitedResponse('Dedicated per-IP limiter tripped: 60 requests per 60 seconds.'),
        '500': { $ref: '#/components/responses/InternalError' }
      }
    }
  },
  '/api/documents/{documentId}/export': {
    get: {
      operationId: 'exportDocument',
      summary: 'Download a document as a file',
      description:
        "Takes the service-role key or a Supabase user token; the browser sends its access token in the `token` header. A credential is required whatever the document's privacy — a tokenless call is a 401, not an anonymous read. A private document stays owner/grantee-only: an anonymous session or an ownerless-private document is a 401, and a signed-in non-member a 403. When `disableViewerExport` is enabled, callers with `view` or `comment` effective role receive 403 while `edit`, `full`, `owner`, and service-role callers remain allowed. Converts the persisted head snapshot, so it trails an actively edited document by the store debounce. A document with metadata but no snapshot exports as an empty file. This response is the raw file, not the house envelope — errors still carry the envelope. Conversion is lossy in named ways: DOCX drops highlights and code-block line breaks, ODT renders images as links, and every format flattens embeds to links. DOCX embeds only images hosted on this API's own media origin — the converter downloads whatever `src` it is handed, so a third-party image is dropped rather than fetched.",
      tags,
      security,
      parameters: [...documentIdParam, ...toParameters(exportQuerySchema, 'query')],
      responses: {
        '200': {
          description: 'The converted file.',
          headers: {
            'Content-Disposition': {
              description:
                '`attachment` with the slugified document title, falling back to the slug and then the id.',
              schema: { type: 'string' }
            }
          },
          content: {
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document': {
              schema: binary
            },
            'application/vnd.oasis.opendocument.text': { schema: binary },
            'text/markdown': { schema: binary }
          }
        },
        ...conversionErrors
      }
    }
  },
  '/api/documents/{documentId}/import': {
    post: {
      operationId: 'importDocument',
      summary: 'Convert an uploaded Word or Markdown file to document content',
      description: `Reads a \`.docx\` or a Markdown file and returns Tiptap JSON. Takes the same credentials as export and gates on write access on top of them: a read-only document refuses everyone but its owner with a 403, since nobody else can apply the result and the conversion costs real CPU. **No database write and no content mutation** — apply the result with \`PATCH /api/documents/{documentId}/content\`, which enforces the read-only lock on the write itself. The webapp applies the result in its own editor instead. A Markdown paragraph that is only a media URL, or a provider address written as an image, becomes the matching player node so the JSON composes with that PATCH. Picture width and height stay empty on this JSON; Settings replace writes natural size in the browser. Markdown carries no \`toc-id\`, so applying it with \`mode=replace\` re-keys every heading and orphans that heading's chat channel, fold state and \`?id=\` links; prefer \`mode=append\`. Both formats arrive as \`multipart/form-data\` — there is no raw-body variant, so one field, one size limit and one sniff cover every upload. The bytes are identified by their container, not their extension or declared MIME type: a zip is \`.docx\`, and anything else must decode as UTF-8 text. Embedded Word images are rehosted through the media route, which is the one side effect: those objects are written to storage even though the document is not. When the server has no public media URL configured each image is reported as a \`media-placeholder-dropped\` warning and the text still imports. The document owner may upload ${MAX_OWNER_IMPORT_BYTES} bytes and everyone else ${MAX_IMPORT_BYTES}. A \`.docx\` may unpack to ${MAX_INFLATED_IMPORT_BYTES} bytes for every caller, and its \`word/*.xml\` parts together to ${MAX_IMPORT_WORD_PARTS_BYTES} bytes and ${MAX_IMPORT_WORD_TAGS} paragraph and run tags. Markdown is capped at ${MAX_MARKDOWN_CHARS} characters for every caller. A result over ${MAX_CONTENT_NODES} nodes, nested deeper than ${MAX_CONTENT_DEPTH} levels, or one that encodes past ${MAX_IMPORT_YJS_BYTES} bytes of Yjs state, is refused, because a browser could not apply or load it. A \`.docx\` may hold ${MAX_IMPORT_IMAGES} images. Each server process parses one import at a time, and a second import gets a 503 at once.`,
      tags,
      security,
      parameters: documentIdParam,
      requestBody: {
        required: true,
        content: {
          'multipart/form-data': {
            // Hand-written: multipart has no zod schema — the handler reads the
            // form field itself and sniffs the magic bytes.
            schema: {
              type: 'object',
              properties: {
                documentFile: {
                  type: 'string',
                  format: 'binary',
                  description: 'A `.docx` or a Markdown file. The field name is not `file`.'
                }
              },
              required: ['documentFile']
            }
          }
        }
      },
      responses: {
        '200': {
          description: 'Converted. Apply `content` yourself; the document is untouched.',
          content: { 'application/json': { schema: dataEnvelope(importResult) } }
        },
        '413': envelopeResponse(
          `\`PAYLOAD_TOO_LARGE\`: the upload exceeds the caller's cap (${MAX_OWNER_IMPORT_BYTES} bytes for the owner, ${MAX_IMPORT_BYTES} for everyone else), unpacks past ${MAX_INFLATED_IMPORT_BYTES} bytes, or is Markdown longer than ${MAX_MARKDOWN_CHARS} characters. Markdown is refused, never truncated. \`WORD_PART_TOO_LARGE\`: the \`word/*.xml\` parts of the \`.docx\` together unpack past ${MAX_IMPORT_WORD_PARTS_BYTES} bytes. \`WORD_TOO_MANY_TAGS\`: those parts together hold more than ${MAX_IMPORT_WORD_TAGS} paragraph and run start tags (local name \`p\` or \`r\`, under any prefix). \`TOO_MANY_NODES\`: the result holds more than ${MAX_CONTENT_NODES} nodes. \`TOO_DEEP\`: the result nests deeper than ${MAX_CONTENT_DEPTH} levels. \`TOO_COMPLEX\`: the Markdown takes longer than ${MARKDOWN_PARSE_LIMIT_MS / 1000} s to parse. \`TOO_LARGE_TO_OPEN\`: the result encodes past ${MAX_IMPORT_YJS_BYTES} bytes, so a browser could not load it. \`TOO_MANY_IMAGES\`: the \`.docx\` holds more than ${MAX_IMPORT_IMAGES} images.`
        ),
        '415': envelopeResponse('A legacy OLE2 `.doc`. Re-save it as `.docx`.'),
        '422': envelopeResponse(
          'Neither a zip container nor decodable as UTF-8 text, a zip whose directory does not match its declared entry count, a zip the size check cannot read (such as ZIP64 or an unknown compression method), or a file too damaged for its converter to open.'
        ),
        ...conversionErrors,
        '503': envelopeResponse(
          '`IMPORT_BUSY`: this server process is parsing another import or other Markdown. Retry after the `Retry-After` seconds. `AUTH_UNAVAILABLE`: token verification was unreachable.'
        )
      }
    }
  }
}
