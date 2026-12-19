import {
  checkSlugQuerySchema,
  createDocumentSchema,
  DOCUMENT_TITLES_MAX_IDS,
  documentIdField,
  documentQuerySchema,
  documentTitlesQuerySchema,
  renameSlugBodySchema,
  setDocumentFavoriteSchema,
  trashPurgeSchema,
  trashRestoreSchema,
  updateDocumentMetadataSchema,
  userIdQuerySchema
} from '../../../../schemas/document.schema'
import { MAX_DUPLICATE_MEDIA_OBJECTS } from '../../../../schemas/hypermultimedia.schema'
import { MAX_TERM_CHARS, MAX_TERMS } from '../../../social-card/domain/cardRequest'
import { HOVERCARD_LIST, HOVERCARD_MAX_TERMS } from '../../../social-card/domain/hovercard'
import type {
  JsonSchema,
  OpenApiOperation,
  OpenApiParameter,
  OpenApiPaths,
  SecurityRequirement
} from '../../types'
import { envelopeResponse, rateLimitedRef, rateLimitedResponse } from '../components'
import {
  dataEnvelope,
  DOCUMENT_ID_NOTE,
  pathParam,
  queryParam,
  toJsonSchema,
  toParameters
} from '../jsonSchema'

const tags = ['Documents']

/** `optionalUser` never rejects, so anonymous is a valid credential set here. */
const optionalUserSecurity: SecurityRequirement[] = [{}, { supabaseUserToken: [] }]
const requireUserSecurity: SecurityRequirement[] = [{ supabaseUserToken: [] }]

const jsonBody = (schema: JsonSchema) => ({
  required: true,
  content: { 'application/json': { schema } }
})

const okEnvelope = (description: string, data: JsonSchema) => ({
  description,
  content: { 'application/json': { schema: dataEnvelope(data) } }
})

const ownedLifecycle = (
  operationId: string,
  summary: string,
  description: string,
  extraResponses: Record<string, unknown> = {}
): OpenApiOperation => ({
  operationId,
  summary,
  description,
  tags,
  security: requireUserSecurity,
  parameters: [pathParam('documentId', DOCUMENT_ID_NOTE)],
  responses: {
    '200': okEnvelope('Applied.', { type: 'object', additionalProperties: true }),
    '401': { $ref: '#/components/responses/Unauthorized' },
    '403': { $ref: '#/components/responses/Forbidden' },
    '404': { $ref: '#/components/responses/NotFound' },
    '429': rateLimitedRef,
    '503': { $ref: '#/components/responses/ServiceUnavailable' },
    ...extraResponses
  }
})

/** The social card sub-ids. The slug read and the card image URL take the same keys. */
const cardQueryParams: OpenApiParameter[] = [
  queryParam('id', 'Heading `toc-id` from the pad link (`id=`): a Heading card.'),
  queryParam('c', 'Chat room link id, a channel id or a heading id (`chatroom=`).'),
  queryParam('m', 'Message id (`msg_id=`), read only with `c`: a Message card.'),
  queryParam('t', `One filter term per value, at most ${MAX_TERMS}: a Filter card.`, {
    type: 'array',
    items: { type: 'string' }
  }),
  queryParam('mode', 'Filter mode; only `and` is carried.', { type: 'string', enum: ['and'] }),
  queryParam('version', 'History version number: a Version card.', { type: 'integer', minimum: 1 })
]

const socialCard: JsonSchema = {
  type: 'object',
  description:
    'Sent only when the read asked with `card=1` and the pad has a card. The page head points `og:image` at `GET /api/documents/{documentId}/card.png?{query}`.',
  properties: {
    query: { type: 'string', description: 'The card image query string, `v` included.' },
    title: { type: ['string', 'null'], description: '`og:title`; null keeps the Pad title.' },
    description: {
      type: ['string', 'null'],
      description: "`og:description`; null keeps the page's own description."
    },
    alt: { type: 'string', description: 'Image alt text, from drawn values only.' },
    path: { type: 'string', description: '`og:url` path for this card.' }
  },
  required: ['query', 'title', 'description', 'alt', 'path']
}

export const documentsPaths: OpenApiPaths = {
  '/api/documents': {
    get: {
      operationId: 'listDocuments',
      summary: 'List or search documents',
      description:
        "Full-text search when any of `title` / `keywords` / `description` is present, otherwise a plain list. Without a verified `ownerId === token.sub` requester, private rows are clamped out of both the page and `total`. `deleted=true` is the caller's own Trash and requires a token. `scope=owned` returns the caller's live docs; `scope=shared` returns non-owned live docs with an active `DocumentGrant` (including Invite only), carrying `myRole`, `generalAccess`, `ownerDisplay`, and `isFavorite` while omitting `lastOpenedAt`; `scope=joined` excludes every active grant doc; `scope=all` merges owned, shared, and joined with zero duplicates.",
      tags,
      security: optionalUserSecurity,
      parameters: toParameters(documentQuerySchema, 'query', {
        ownerId: 'Requires a matching `token` header; a mismatch against the JWT subject is a 403.',
        scope:
          'Requires a `token` header. Absent keeps the legacy owner or fleet list. With `deleted=true` it is a 400. A failed membership read is a 503.',
        sort: 'Allowlisted; an unknown value falls back to `updatedAt_desc`.',
        limit: 'Page size, 1–100. Out of range is a 400 from the service, not the validator.',
        offset: 'Pagination offset, >= 0. Out of range is a 400 from the service.'
      }),
      responses: {
        '200': okEnvelope('A page of documents.', {
          $ref: '#/components/schemas/DocumentListPage'
        }),
        '400': { $ref: '#/components/responses/ValidationError' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '429': rateLimitedRef,
        '503': { $ref: '#/components/responses/ServiceUnavailable' }
      }
    },
    post: {
      operationId: 'createDocument',
      summary: 'Create a document',
      description:
        '`content` and `ownerId` are accepted only under the service-role key — a user JWT presenting either gets 403 and nothing is written. With `content`, the encode runs first and the metadata row plus version 1 are written in one transaction.',
      tags,
      security: [{ supabaseUserToken: [] }, { serviceRoleKey: [] }],
      requestBody: jsonBody(toJsonSchema(createDocumentSchema)),
      responses: {
        '200': okEnvelope('The created document.', {
          $ref: '#/components/schemas/DocumentSummary'
        }),
        '400': { $ref: '#/components/responses/ValidationError' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '409': { $ref: '#/components/responses/Conflict' },
        '413': { $ref: '#/components/responses/PayloadTooLarge' },
        '422': { $ref: '#/components/responses/UnprocessableEntity' },
        '429': rateLimitedRef,
        '503': { $ref: '#/components/responses/ServiceUnavailable' }
      }
    }
  },
  '/api/documents/titles': {
    get: {
      operationId: 'getDocumentTitles',
      summary: 'Batch fetch document titles by id',
      description: `Returns a map of \`documentId\` to \`{ title, slug }\` for up to ${DOCUMENT_TITLES_MAX_IDS} live documents. Returns public documents and private documents owned by the caller. Omits missing, soft-deleted, and other users' private documents without failing. Sends \`Cache-Control: private, no-store\`.`,
      tags,
      security: requireUserSecurity,
      parameters: toParameters(documentTitlesQuerySchema, 'query', {
        ids: `Comma-separated document IDs (1–${DOCUMENT_TITLES_MAX_IDS} unique values, deduplicated).`
      }),
      responses: {
        '200': okEnvelope('Map of documentId to title and slug.', {
          type: 'object',
          additionalProperties: {
            type: 'object',
            properties: {
              title: { type: ['string', 'null'] },
              slug: { type: 'string' }
            },
            required: ['title', 'slug']
          }
        }),
        '400': { $ref: '#/components/responses/ValidationError' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '429': rateLimitedRef,
        '503': { $ref: '#/components/responses/ServiceUnavailable' }
      }
    }
  },
  // One template for three operations: OpenAPI forbids two paths that differ only
  // in a parameter name. This segment really is a slug on GET and an id on
  // PUT/DELETE. `docRef` names the union honestly.
  '/api/documents/{docRef}': {
    get: {
      operationId: 'getDocumentBySlug',
      summary: 'Fetch one document by slug',
      description:
        'An unmatched slug returns a synthesized draft with no `id` or `createdAt` rather than a 404. Old link names (`DocumentSlugAlias`) resolve to the canonical document with `matchedAlias: true` (skipping social-card attachment so SSR can 307-redirect). A soft-deleted slug or old link name returns 404. Public documents are open to anyone; Invite only documents admit the owner and active grant holders. Allowed replies include `generalAccess`, `agentAccessPolicy`, `disableViewerExport`, `allowVisitorCopy`, `effectiveRole`, and `storedGrantRole`, plus `myAccessRequest` for signed-in `view`/`comment` callers on owned documents. Blocked replies carry a top-level `access` hint of `sign-in-required` or `denied` (and `hasPendingRequest`/`cooldownUntil` on `denied` with zero metadata leaks).',
      tags,
      security: optionalUserSecurity,
      parameters: [
        pathParam('docRef', 'The document **slug**.'),
        ...toParameters(userIdQuerySchema, 'query', {
          userId: 'Accepted for access context; owner identity always comes from the token subject.'
        }),
        queryParam(
          'card',
          '`1` asks for the social preview card. The webapp sends it on a full page load only.',
          { type: 'string', enum: ['1'] }
        ),
        ...cardQueryParams
      ],
      responses: {
        '200': okEnvelope('Document metadata, or a synthesized draft.', {
          allOf: [
            { $ref: '#/components/schemas/DocumentSummary' },
            {
              type: 'object',
              properties: {
                card: socialCard,
                myAccessRequest: {
                  type: ['object', 'null'],
                  properties: {
                    status: { type: 'string', enum: ['pending', 'declined'] },
                    requestedRole: { type: 'string', enum: ['edit', 'comment', 'view'] },
                    cooldownUntil: { type: ['string', 'null'], format: 'date-time' }
                  },
                  required: ['status', 'requestedRole', 'cooldownUntil']
                }
              }
            }
          ]
        }),
        '400': { $ref: '#/components/responses/ValidationError' },
        '403': {
          description: 'Private document, and the caller is not its owner.',
          content: {
            'application/json': {
              schema: {
                allOf: [
                  { $ref: '#/components/schemas/ErrorEnvelope' },
                  {
                    type: 'object',
                    properties: {
                      access: { type: 'string', enum: ['sign-in-required', 'denied'] },
                      hasPendingRequest: { type: 'boolean' },
                      cooldownUntil: { type: ['string', 'null'], format: 'date-time' }
                    },
                    required: ['access']
                  }
                ]
              }
            }
          }
        },
        '404': { $ref: '#/components/responses/NotFound' },
        '429': rateLimitedRef,
        '503': { $ref: '#/components/responses/ServiceUnavailable' }
      }
    },
    put: {
      operationId: 'updateDocumentMetadata',
      summary: 'Upsert document metadata',
      description:
        "Addressed by **`documentId`**. Every field is optional. `readOnly` and `isPrivate` are owner-only — a non-owner's change to either is silently ignored and logged server-side. `slug` is used only when the row is created; it never renames a document.",
      tags,
      security: optionalUserSecurity,
      parameters: [
        pathParam(
          'docRef',
          'The `documentId` (19 characters for a new document).',
          toJsonSchema(documentIdField)
        )
      ],
      requestBody: jsonBody(toJsonSchema(updateDocumentMetadataSchema)),
      responses: {
        '200': okEnvelope('The updated document.', {
          $ref: '#/components/schemas/DocumentSummary'
        }),
        '400': { $ref: '#/components/responses/ValidationError' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
        '429': rateLimitedRef
      }
    },
    delete: {
      operationId: 'deleteDocument',
      summary: 'Soft-delete a document',
      description:
        'Owner-only. Stamps `deletedAt`; the row survives for restore and is reaped after `DOC_DELETE_RETENTION_DAYS` (default 30). Idempotent — a missing row returns success.',
      tags,
      security: requireUserSecurity,
      parameters: [pathParam('docRef', 'The 19-character `documentId`.')],
      responses: {
        '200': okEnvelope('Deleted, or already gone.', {
          type: 'object',
          additionalProperties: true
        }),
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '429': rateLimitedRef,
        '503': { $ref: '#/components/responses/ServiceUnavailable' }
      }
    }
  },
  '/api/documents/{documentId}/restore': {
    post: ownedLifecycle(
      'restoreDocument',
      'Restore a soft-deleted document',
      'Owner-only. Clears `deletedAt`. Idempotent.'
    )
  },
  '/api/documents/{documentId}/favorite': {
    put: {
      operationId: 'setDocumentFavorite',
      summary: 'Favorite or unfavorite a document',
      description:
        'Owner or active non-expired `DocumentGrant` holder (`403` once revoked). Writes a `DocumentFavorite` row for the token subject. Soft-deleted documents are 404. The join row survives a later soft-delete so restore stays favorited.',
      tags,
      security: requireUserSecurity,
      parameters: [pathParam('documentId', DOCUMENT_ID_NOTE)],
      requestBody: jsonBody(toJsonSchema(setDocumentFavoriteSchema)),
      responses: {
        '200': okEnvelope('The new favorite state.', {
          type: 'object',
          properties: {
            documentId: { type: 'string' },
            isFavorite: { type: 'boolean' }
          },
          required: ['documentId', 'isFavorite']
        }),
        '400': { $ref: '#/components/responses/ValidationError' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
        '429': rateLimitedRef,
        '503': { $ref: '#/components/responses/ServiceUnavailable' }
      }
    }
  },
  '/api/documents/{documentId}/opened': {
    post: ownedLifecycle(
      'touchDocumentOpened',
      'Record that the owner opened a document',
      'Owner-only. Sets `lastOpenedAt` with raw SQL so `@updatedAt` does not move. Soft-deleted documents are 404. Writes more than 30 seconds apart; a closer repeat is a no-op success.'
    )
  },
  '/api/documents/{documentId}/slug/check': {
    get: {
      operationId: 'checkDocumentSlugAvailability',
      summary: 'Check custom link name availability',
      description:
        'Owner-only, non-anonymous, per-user rate limit (60 requests per minute). Refuses soft-deleted documents (404), non-owners (403), and Invite only documents (409 `DOCUMENT_PRIVATE`). Returns `Cache-Control: private, no-store` and one of five availability states: `free`, `own` (an earlier link name of this document), `same` (the current link name), `taken` (held as a current or old link name by another document), or `reserved`.',
      tags,
      security: requireUserSecurity,
      parameters: [
        pathParam('documentId', DOCUMENT_ID_NOTE),
        ...toParameters(checkSlugQuerySchema, 'query', {
          name: 'Proposed custom link name (3–60 lowercase letters, digits, and single internal hyphens).'
        })
      ],
      responses: {
        '200': okEnvelope('Link name availability check result.', {
          type: 'object',
          properties: {
            name: { type: 'string' },
            status: { type: 'string', enum: ['free', 'own', 'same', 'taken', 'reserved'] }
          },
          required: ['name', 'status']
        }),
        '400': { $ref: '#/components/responses/ValidationError' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
        '409': envelopeResponse('Document is Invite only (`DOCUMENT_PRIVATE`).'),
        '429': rateLimitedResponse('Per-user slug check limiter tripped (60 requests per minute).')
      }
    }
  },
  '/api/documents/{documentId}/slug': {
    put: {
      operationId: 'renameDocumentSlug',
      summary: 'Rename a document custom link name',
      description:
        'Owner-only, non-anonymous, per-user rate limit (10 renames per hour). Refuses Invite only documents (`409 DOCUMENT_PRIVATE`), reserved names (`409 SLUG_RESERVED`), names held by another document (`409 SLUG_TAKEN`), and documents already holding 20 old link names (`409 ALIAS_LIMIT`, except when reclaiming one of this document’s own earlier names). Records the previous slug as a `DocumentSlugAlias` and invalidates cached link cards for both old and new names.',
      tags,
      security: requireUserSecurity,
      parameters: [pathParam('documentId', DOCUMENT_ID_NOTE)],
      requestBody: jsonBody(toJsonSchema(renameSlugBodySchema)),
      responses: {
        '200': okEnvelope('Document renamed (or unchanged no-op).', {
          type: 'object',
          properties: {
            slug: { type: 'string' },
            previousSlug: { type: 'string' }
          },
          required: ['slug', 'previousSlug']
        }),
        '400': { $ref: '#/components/responses/ValidationError' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
        '409': envelopeResponse(
          'Conflict (`SLUG_TAKEN`, `SLUG_RESERVED`, `ALIAS_LIMIT`, or `DOCUMENT_PRIVATE`).'
        ),
        '429': rateLimitedResponse('Per-user slug rename limiter tripped (10 renames per hour).')
      }
    }
  },
  '/api/documents/{documentId}/duplicate': {
    post: ownedLifecycle(
      'duplicateDocument',
      'Duplicate a document',
      `Requires a non-anonymous signed-in user (anonymous sessions get 403). Owner, Full access, and Can edit callers can always duplicate; Can comment and Can view callers can duplicate only on public documents where \`allowVisitorCopy\` is true and \`disableViewerExport\` is false (otherwise 403). Missing, soft-deleted, and unreadable Private sources all return 404 so Private existence never leaks. Reads the live Yjs room snapshot from the WebSocket process when loaded (falling back to Postgres \`Documents\` bytes) and writes it into a fresh caller-owned document (\`isPrivate: false\`, \`readOnly: false\`, \`deletedAt: null\`) without modifying or claiming the source row; the slug is \`<title> (copy)\`, uniquified across current and alias slugs. Media is cloned, not shared: the source's objects are copied under the copy's own prefix and the snapshot's URLs repointed there, so purging either document leaves the other intact. Capped at ${MAX_DUPLICATE_MEDIA_OBJECTS} media objects. Media under a document in Trash or a Private document the caller cannot read is not copied and does not count. Enforces a per-user 10 / 15 min rate limit and gates snapshots of 4 MiB or more behind the process-wide large-decode slot (503 with \`Retry-After: 10\` when busy).`,
      {
        '200': okEnvelope('The duplicated document.', {
          type: 'object',
          properties: {
            documentId: { type: 'string' },
            slug: { type: 'string' },
            title: { type: 'string' }
          },
          required: ['documentId', 'slug', 'title']
        }),
        '413': envelopeResponse(
          `The source's snapshot names more than ${MAX_DUPLICATE_MEDIA_OBJECTS} readable media objects outside Trash. Each one is copied inside the request, so the count is refused up front rather than left to time out.`
        ),
        '429': rateLimitedResponse(
          'Global IP limiter or per-user duplicate limiter tripped (10 requests per 15 minutes per user).'
        ),
        '503': {
          description:
            'Large-decode gate busy (`SERVICE_UNAVAILABLE`, retry after `Retry-After: 10`), or Supabase auth is unreachable (`AUTH_UNAVAILABLE`).',
          headers: {
            'Retry-After': {
              description: 'Seconds until retry (`10` when the large-decode gate is busy).',
              schema: { type: 'integer' }
            }
          },
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } }
          }
        }
      }
    )
  },
  '/api/documents/{documentId}/permanent': {
    delete: {
      ...ownedLifecycle(
        'permanentDeleteDocument',
        'Purge a soft-deleted document',
        'Owner-only. Removes chat and views via the `purge_document_footprint` RPC, editor media via a storage-prefix delete, then the metadata row. Refuses a live document with 400. Idempotent.'
      ),
      responses: {
        '200': okEnvelope('Purged, or already gone.', {
          type: 'object',
          additionalProperties: true
        }),
        '400': { $ref: '#/components/responses/ValidationError' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '429': rateLimitedRef,
        '503': { $ref: '#/components/responses/ServiceUnavailable' }
      }
    }
  },
  '/api/documents/trash/purge': {
    post: {
      operationId: 'purgeTrash',
      summary: 'Bulk permanent-delete from Trash',
      description:
        'Owner-only. Omit `ids` to empty the whole trash, or pass a selection capped at 500. Enqueues the purge onto the worker and answers `202` immediately; the worker drains owned soft-deleted documents in batches.',
      tags,
      security: requireUserSecurity,
      requestBody: jsonBody(toJsonSchema(trashPurgeSchema)),
      responses: {
        '202': okEnvelope('Purge queued.', {
          type: 'object',
          properties: { queued: { type: 'boolean', enum: [true] } },
          required: ['queued']
        }),
        '400': { $ref: '#/components/responses/ValidationError' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '429': rateLimitedRef,
        '503': { $ref: '#/components/responses/ServiceUnavailable' }
      }
    }
  },
  '/api/documents/trash/restore': {
    post: {
      operationId: 'restoreTrash',
      summary: 'Bulk restore from Trash',
      description: 'Owner-only. Non-owned ids are skipped rather than rejected.',
      tags,
      security: requireUserSecurity,
      requestBody: jsonBody(toJsonSchema(trashRestoreSchema)),
      responses: {
        '200': okEnvelope('Restore count.', {
          type: 'object',
          properties: { restored: { type: 'integer' } },
          required: ['restored']
        }),
        '400': { $ref: '#/components/responses/ValidationError' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '429': rateLimitedRef,
        '503': { $ref: '#/components/responses/ServiceUnavailable' }
      }
    }
  },
  '/api/documents/{docName}/hovercard': {
    get: {
      operationId: 'getPadHovercard',
      summary: 'Link hovercard for one pad link',
      description:
        'Reads by slug and never drafts. A Private pad answers `{ locked: true }` to anyone but its owner, and also when Auth is unreachable; nothing else is read then. The query keys pick one link kind, in the order the app uses: `version`, `history=1`, `terms` (filter), `msg_id` with `chatroom` (message), `chatroom` (chat), `id` (heading), else the pad. A key with a bad shape is dropped, and the next kind answers. An unknown heading, room, message or version, a failed chat read on a chat or message link, or a head over 1 MiB for a filter, answers the pad kind. On a heading link a failed chat read leaves `messages` out. Chat facts are counts and dates only: no message text, author or user id. Every reply sends `Cache-Control: private, no-store`, because the answer depends on the reader.',
      tags,
      security: optionalUserSecurity,
      parameters: [
        pathParam('docName', 'The document **slug**.'),
        queryParam('id', 'Heading `toc-id` (`id=` in the pad link).'),
        queryParam('chatroom', 'Chat room link id: a heading `toc-id` or a channel id.'),
        queryParam('msg_id', 'Message uuid, read only with `chatroom`.'),
        queryParam(
          'terms',
          `One filter term per \`terms\` key, as in the pad URL path. At most ${HOVERCARD_MAX_TERMS}, each at most ${MAX_TERM_CHARS} characters.`,
          { type: 'array', items: { type: 'string' } }
        ),
        queryParam('mode', 'Filter mode. A missing value is `or`, as in the app.', {
          type: 'string',
          enum: ['and', 'or']
        }),
        queryParam('version', 'History version number.', { type: 'integer', minimum: 1 }),
        queryParam('history', 'The History link.', { type: 'string', enum: ['1'] })
      ],
      responses: {
        '200': okEnvelope('The card for the link kind, or a locked notice.', {
          oneOf: [
            {
              type: 'object',
              properties: { locked: { type: 'boolean', enum: [true] } },
              required: ['locked']
            },
            {
              type: 'object',
              properties: {
                kind: { type: 'string', enum: ['pad'] },
                title: { type: 'string' },
                sections: { type: 'array', items: { type: 'string' }, maxItems: HOVERCARD_LIST },
                total: { type: 'integer', minimum: 0 }
              },
              required: ['kind', 'title', 'sections', 'total']
            },
            {
              type: 'object',
              properties: {
                kind: { type: 'string', enum: ['heading'] },
                padTitle: { type: 'string' },
                title: { type: 'string' },
                trail: { type: 'array', items: { type: 'string' } },
                subsections: { type: 'integer', minimum: 0 },
                lines: { type: 'array', items: { type: 'string' }, maxItems: HOVERCARD_LIST },
                messages: {
                  type: 'integer',
                  minimum: 0,
                  description: 'Left out when the chat read failed.'
                }
              },
              required: ['kind', 'padTitle', 'title', 'trail', 'subsections', 'lines']
            },
            {
              type: 'object',
              properties: {
                kind: { type: 'string', enum: ['chat'] },
                padTitle: { type: 'string' },
                heading: { type: 'string' },
                trail: { type: 'array', items: { type: 'string' } },
                messages: { type: 'integer', minimum: 0 },
                lastMessageAt: { type: 'string', format: 'date-time' }
              },
              required: ['kind', 'padTitle', 'heading', 'trail', 'messages']
            },
            {
              type: 'object',
              properties: {
                kind: { type: 'string', enum: ['message'] },
                padTitle: { type: 'string' },
                heading: { type: 'string' },
                trail: { type: 'array', items: { type: 'string' } },
                sentAt: { type: 'string', format: 'date-time' },
                replies: { type: 'integer', minimum: 0 },
                reactions: { type: 'integer', minimum: 0 }
              },
              required: ['kind', 'padTitle', 'heading', 'trail', 'sentAt', 'replies', 'reactions']
            },
            {
              type: 'object',
              properties: {
                kind: { type: 'string', enum: ['filter'] },
                padTitle: { type: 'string' },
                terms: { type: 'array', items: { type: 'string' } },
                mode: { type: 'string', enum: ['and', 'or'] },
                shown: { type: 'array', items: { type: 'string' }, maxItems: HOVERCARD_LIST },
                shownCount: { type: 'integer', minimum: 0 },
                total: { type: 'integer', minimum: 0 }
              },
              required: ['kind', 'padTitle', 'terms', 'mode', 'shown', 'shownCount', 'total']
            },
            {
              type: 'object',
              properties: {
                kind: { type: 'string', enum: ['version'] },
                padTitle: { type: 'string' },
                version: { type: 'integer', minimum: 1 },
                name: { type: 'string' },
                savedAt: { type: 'string', format: 'date-time' },
                sectionsChanged: { type: 'integer', minimum: 0 },
                wordsAdded: { type: 'integer', minimum: 0 },
                wordsRemoved: { type: 'integer', minimum: 0 }
              },
              required: ['kind', 'padTitle', 'version', 'savedAt']
            },
            {
              type: 'object',
              properties: {
                kind: { type: 'string', enum: ['history'] },
                padTitle: { type: 'string' },
                versions: { type: 'integer', minimum: 0 },
                lastSavedAt: { type: 'string', format: 'date-time' }
              },
              required: ['kind', 'padTitle', 'versions']
            }
          ]
        }),
        '400': { $ref: '#/components/responses/ValidationError' },
        '404': { $ref: '#/components/responses/NotFound' },
        '429': rateLimitedRef,
        '500': { $ref: '#/components/responses/InternalError' }
      }
    }
  },
  '/api/documents/{documentId}/card.png': {
    get: {
      operationId: 'getSocialCardImage',
      summary: 'Social preview card image',
      description:
        'A 1200 × 630 PNG drawn from stored values only. Kinds turn on with `SOCIAL_CARD_KINDS`. `v` is a cache key only; the server computes its own, which is also the `ETag`. Every refusal (Private, deleted, ownerless, missing, bad id shape) is the same `404`, so the route never tells a Private pad from a missing one. The route answers `302` to the static Fallback image, never `5xx`, in four cases. The cases are a kind that is off, a full render queue, a chat read that failed for now, and a render error. Rate-limited by its own bucket.',
      tags,
      security: [{}],
      parameters: [
        pathParam('documentId', DOCUMENT_ID_NOTE),
        ...cardQueryParams,
        queryParam('v', 'The card version from the slug read. Ignored by the server.')
      ],
      responses: {
        '200': {
          description: 'The card. `Cache-Control: public, max-age=3600`, `X-Robots-Tag: noindex`.',
          content: { 'image/png': { schema: { type: 'string', format: 'binary' } } },
          headers: {
            'Cache-Control': { schema: { type: 'string' } },
            ETag: { schema: { type: 'string' } }
          }
        },
        '302': {
          description: 'The static Fallback image, `Cache-Control: public, max-age=300`.',
          headers: { Location: { schema: { type: 'string', format: 'uri' } } }
        },
        '304': { description: '`If-None-Match` equals the current `ETag`.' },
        '404': {
          description: 'No card for this id. One body and header set for every refusal.',
          content: { 'text/plain': { schema: { type: 'string' } } }
        },
        '429': rateLimitedRef
      }
    }
  }
}
