import {
  agentAccessPolicySchema,
  inviteLinkRoleSchema,
  patchEmailInviteBodySchema,
  patchGrantBodySchema,
  patchInviteLinkBodySchema,
  postEmailInvitesBodySchema,
  postInviteLinkBodySchema,
  postInviteOnlyBodySchema,
  postInvitePreviewBodySchema,
  postInviteRedeemBodySchema,
  putDocumentSettingsBodySchema,
  putGeneralAccessBodySchema
} from '../../../document-sharing/http/schema'
import {
  MAX_DOCUMENT_GRANTS,
  MAX_EMAIL_INVITES_PER_HOUR,
  MAX_EMAIL_INVITES_PER_REQUEST,
  MAX_PENDING_EMAIL_INVITES
} from '../../../document-sharing/types'
import type { JsonSchema, OpenApiPaths, SecurityRequirement } from '../../types'
import { envelopeResponse, rateLimitedRef } from '../components'
import { dataEnvelope, DOCUMENT_ID_NOTE, pathParam, toJsonSchema } from '../jsonSchema'

const tags = ['Documents']
const requireUserSecurity: SecurityRequirement[] = [{ supabaseUserToken: [] }]
const optionalUserSecurity: SecurityRequirement[] = [{}, { supabaseUserToken: [] }]

const jsonBody = (schema: JsonSchema) => ({
  required: true,
  content: { 'application/json': { schema } }
})

const okEnvelope = (description: string, data: JsonSchema) => ({
  description,
  content: { 'application/json': { schema: dataEnvelope(data) } }
})

const profileLiteSchema: JsonSchema = {
  type: ['object', 'null'],
  properties: {
    id: { type: 'string' },
    username: { type: ['string', 'null'] },
    avatar_url: { type: ['string', 'null'] },
    avatar_updated_at: { type: ['string', 'null'] },
    full_name: { type: ['string', 'null'] },
    display_name: { type: ['string', 'null'] }
  },
  required: ['id', 'avatar_url', 'avatar_updated_at', 'full_name', 'display_name']
}

const generalAccessEnum: JsonSchema = {
  type: 'string',
  enum: ['edit', 'comment', 'view', 'invite']
}

const agentAccessPolicyEnum: JsonSchema = toJsonSchema(agentAccessPolicySchema)

const documentRoleEnum: JsonSchema = {
  type: 'string',
  enum: ['full', 'edit', 'comment', 'view']
}

const inviteLinkRoleEnum: JsonSchema = toJsonSchema(inviteLinkRoleSchema)

const effectiveRoleEnum: JsonSchema = {
  type: 'string',
  enum: ['owner', 'full', 'edit', 'comment', 'view']
}

const inviteLinkViewSchema: JsonSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', format: 'uuid' },
    role: inviteLinkRoleEnum,
    expiresAt: { type: 'string', format: 'date-time' },
    url: { type: 'string', format: 'uri' },
    useCount: { type: 'integer', minimum: 0 }
  },
  required: ['id', 'role', 'expiresAt', 'url', 'useCount']
}

const pendingEmailInviteSchema: JsonSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', format: 'uuid' },
    email: { type: 'string' },
    role: documentRoleEnum,
    note: { type: ['string', 'null'] },
    expiresAt: { type: 'string', format: 'date-time' },
    createdAt: { type: 'string', format: 'date-time' }
  },
  required: ['id', 'email', 'role', 'note', 'expiresAt', 'createdAt']
}

const emailInviteSummarySchema: JsonSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', format: 'uuid' },
    email: { type: 'string' },
    role: documentRoleEnum,
    expiresAt: { type: 'string', format: 'date-time' }
  },
  required: ['id', 'email', 'role', 'expiresAt']
}

export const documentSharingPaths: OpenApiPaths = {
  '/api/documents/invites/preview': {
    post: {
      operationId: 'previewDocumentInvite',
      summary: 'Preview a document invite token',
      description:
        'Public (`optionalUser`), fail-closed `30/min/IP` rate limit, `Cache-Control: no-store`. Verifies a domain-separated `dpi_` or `dpe_` HMAC token in constant time and returns document preview details. Malformed, forged, expired, revoked, accepted, or trashed tokens all return one uniform `404` with zero metadata leaks. Returns `503` when Redis or `INVITE_LINK_SECRET` is unavailable.',
      tags,
      security: optionalUserSecurity,
      requestBody: jsonBody(toJsonSchema(postInvitePreviewBodySchema)),
      responses: {
        '200': okEnvelope('Active invite preview.', {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['link', 'email'] },
            documentId: { type: 'string' },
            slug: { type: 'string' },
            title: { type: 'string' },
            role: documentRoleEnum,
            inviterName: { type: 'string' },
            expiresAt: { type: 'string', format: 'date-time' },
            email: { type: 'string' },
            note: { type: ['string', 'null'] },
            emailMismatch: { type: 'boolean' },
            allowMismatchClaim: { type: 'boolean' }
          },
          required: ['kind', 'documentId', 'slug', 'title', 'role', 'inviterName', 'expiresAt']
        }),
        '400': { $ref: '#/components/responses/ValidationError' },
        '404': { $ref: '#/components/responses/NotFound' },
        '429': rateLimitedRef,
        '503': { $ref: '#/components/responses/ServiceUnavailable' }
      }
    }
  },
  '/api/documents/invites/redeem': {
    post: {
      operationId: 'redeemDocumentInvite',
      summary: 'Redeem a document invite token',
      description:
        'Signed-in non-anonymous callers only, fail-closed `10/min/user` rate limit, `Cache-Control: no-store`. Runs under `pg_advisory_xact_lock` on `(documentId, userId)`. Returns `410 DOCUMENT_UNAVAILABLE` if the target document is trashed or purged, preserves higher or equal existing grants (`already-granted`), blocks older `dpi_` links created before a collaborator was revoked, and enforces exact verified email match (`403 EMAIL_MISMATCH_FORBIDDEN`) on `dpe_` Full access invites.',
      tags,
      security: requireUserSecurity,
      requestBody: jsonBody(toJsonSchema(postInviteRedeemBodySchema)),
      responses: {
        '200': okEnvelope('Invite redemption outcome.', {
          type: 'object',
          properties: {
            status: { type: 'string', enum: ['granted', 'already-granted', 'email-mismatch'] },
            documentId: { type: 'string' },
            slug: { type: 'string' },
            role: effectiveRoleEnum,
            invitedEmail: { type: 'string' },
            currentEmail: { type: 'string' },
            allowMismatchClaim: { type: 'boolean' }
          },
          required: ['status', 'documentId', 'slug', 'role']
        }),
        '400': { $ref: '#/components/responses/ValidationError' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
        '410': envelopeResponse('Target document is trashed or purged (`DOCUMENT_UNAVAILABLE`).'),
        '429': rateLimitedRef,
        '503': { $ref: '#/components/responses/ServiceUnavailable' }
      }
    }
  },
  '/api/documents/{documentId}/people': {
    get: {
      operationId: 'getDocumentPeople',
      summary: 'List people with access, editors, visitors, and manager invites',
      description:
        'Returns document access state, `agentAccessPolicy`, active grants, named editors, the newest named edit, and active visitor count. Grant `email` fields, active `inviteLinks`, and `pendingEmailInvites` appear only to Owner and Full access callers. The `visitors` array appears only to the document owner. Missing or soft-deleted documents answer 404. Invite only documents check active grants and return 403 when blocked. Sends `Cache-Control: private, no-store`.',
      tags,
      security: requireUserSecurity,
      parameters: [pathParam('documentId', DOCUMENT_ID_NOTE)],
      responses: {
        '200': okEnvelope('Document people, access grants, and manager invites.', {
          type: 'object',
          properties: {
            generalAccess: generalAccessEnum,
            agentAccessPolicy: agentAccessPolicyEnum,
            effectiveRole: effectiveRoleEnum,
            grants: {
              type: 'array',
              maxItems: MAX_DOCUMENT_GRANTS,
              items: {
                type: 'object',
                properties: {
                  userId: { type: 'string', format: 'uuid' },
                  role: documentRoleEnum,
                  email: {
                    type: ['string', 'null'],
                    description: 'Included only for Owner and Full access callers.'
                  },
                  profile: profileLiteSchema,
                  grantedBy: { type: 'string' },
                  createdAt: { type: 'string', format: 'date-time' },
                  expiresAt: { type: ['string', 'null'], format: 'date-time' },
                  effectiveRole: effectiveRoleEnum
                },
                required: [
                  'userId',
                  'role',
                  'profile',
                  'grantedBy',
                  'createdAt',
                  'expiresAt',
                  'effectiveRole'
                ]
              }
            },
            inviteLinks: {
              type: 'array',
              description: 'Included only for Owner and Full access callers.',
              items: inviteLinkViewSchema
            },
            pendingEmailInvites: {
              type: 'array',
              description: 'Included only for Owner and Full access callers.',
              items: pendingEmailInviteSchema
            },
            lastEdit: {
              type: ['object', 'null'],
              properties: {
                userId: { type: 'string' },
                profile: profileLiteSchema,
                lastEditAt: { type: 'string', format: 'date-time' }
              },
              required: ['userId', 'profile', 'lastEditAt']
            },
            editors: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  userId: { type: 'string' },
                  profile: profileLiteSchema,
                  lastEditAt: { type: ['string', 'null'], format: 'date-time' },
                  isOwner: { type: 'boolean' }
                },
                required: ['userId', 'profile', 'lastEditAt', 'isOwner']
              }
            },
            visitorCount: { type: 'integer', minimum: 0 },
            visitors: {
              type: 'array',
              description: 'Included only when the caller is the document owner.',
              items: {
                type: 'object',
                properties: {
                  userId: { type: 'string' },
                  profile: profileLiteSchema,
                  lastSeenAt: { type: 'string', format: 'date-time' }
                },
                required: ['userId', 'profile', 'lastSeenAt']
              }
            }
          },
          required: [
            'generalAccess',
            'agentAccessPolicy',
            'effectiveRole',
            'grants',
            'lastEdit',
            'editors',
            'visitorCount'
          ]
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
  '/api/documents/{documentId}/general-access': {
    put: {
      operationId: 'updateDocumentGeneralAccess',
      summary: 'Change public general access level',
      description:
        'Owner-only. Widens an Invite only document to public (`edit`, `comment`, or `view`) or switches between public levels. Refuses open documents without an owner with 400. Writes legacy flags and Supabase mirror in lockstep, revokes below-floor invite links when widening, forgets cached link cards when narrowing, and closes affected WebSocket clients with code 4410.',
      tags,
      security: requireUserSecurity,
      parameters: [pathParam('documentId', DOCUMENT_ID_NOTE)],
      requestBody: jsonBody(toJsonSchema(putGeneralAccessBodySchema)),
      responses: {
        '200': okEnvelope('Updated general access state.', {
          type: 'object',
          properties: {
            documentId: { type: 'string' },
            generalAccess: generalAccessEnum,
            isPrivate: { type: 'boolean' },
            readOnly: { type: 'boolean' }
          },
          required: ['documentId', 'generalAccess', 'isPrivate', 'readOnly']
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
  '/api/documents/{documentId}/settings': {
    put: {
      operationId: 'updateDocumentSettings',
      summary: 'Update owner-only document settings',
      description:
        'Owner-only. Sets per-document MCP connected AI app access policy (`owner_only`, `collaborators_edit`, `read_only`, or `disabled`). Refuses open documents with 400 and non-owners (including Full access) with 403.',
      tags,
      security: requireUserSecurity,
      parameters: [pathParam('documentId', DOCUMENT_ID_NOTE)],
      requestBody: jsonBody(toJsonSchema(putDocumentSettingsBodySchema)),
      responses: {
        '200': okEnvelope('Updated document settings.', {
          type: 'object',
          properties: {
            agentAccessPolicy: agentAccessPolicyEnum
          },
          required: ['agentAccessPolicy']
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
  '/api/documents/{documentId}/invite-only': {
    post: {
      operationId: 'switchDocumentToInviteOnly',
      summary: 'Switch a document to Invite only',
      description: `Owner-only atomic transition to Invite only. Preserves existing active grants and upserts chosen keep-list roles (up to ${MAX_DOCUMENT_GRANTS} active grants, skipping the owner). Writes Supabase grant and access mirrors before Postgres, stamps left_at on unkept chat members, forgets cached link cards, and emits WebSocket eviction (4409) or role-change reconnect (4410).`,
      tags,
      security: requireUserSecurity,
      parameters: [pathParam('documentId', DOCUMENT_ID_NOTE)],
      requestBody: jsonBody(toJsonSchema(postInviteOnlyBodySchema)),
      responses: {
        '200': okEnvelope('Document switched to Invite only.', {
          type: 'object',
          properties: {
            documentId: { type: 'string' },
            generalAccess: { type: 'string', enum: ['invite'] },
            isPrivate: { type: 'boolean', enum: [true] },
            readOnly: { type: 'boolean', enum: [false] },
            keptUserIds: { type: 'array', items: { type: 'string', format: 'uuid' } }
          },
          required: ['documentId', 'generalAccess', 'isPrivate', 'readOnly', 'keptUserIds']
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
  '/api/documents/{documentId}/invite-links': {
    post: {
      operationId: 'createDocumentInviteLink',
      summary: 'Create or return a role-scoped invite link',
      description:
        'Owner or Full access only. Creates (or returns) the one active `dpi_` invite link for a role strictly above the document general access (`edit`, `comment`, or `view`; never `full`). Expiry is 1, 7 (default), or 30 days. Sends `Cache-Control: private, no-store`.',
      tags,
      security: requireUserSecurity,
      parameters: [pathParam('documentId', DOCUMENT_ID_NOTE)],
      requestBody: jsonBody(toJsonSchema(postInviteLinkBodySchema)),
      responses: {
        '200': okEnvelope('Active invite link.', inviteLinkViewSchema),
        '400': { $ref: '#/components/responses/ValidationError' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
        '429': rateLimitedRef,
        '503': { $ref: '#/components/responses/ServiceUnavailable' }
      }
    }
  },
  '/api/documents/{documentId}/invite-links/{role}': {
    patch: {
      operationId: 'updateDocumentInviteLinkExpiry',
      summary: 'Update invite link expiration',
      description:
        'Owner or Full access only. Updates `expiresAt` on the active invite link for `role` to `1`, `7`, or `30` days from now.',
      tags,
      security: requireUserSecurity,
      parameters: [
        pathParam('documentId', DOCUMENT_ID_NOTE),
        pathParam('role', 'Invite link role (`edit`, `comment`, or `view`).', inviteLinkRoleEnum)
      ],
      requestBody: jsonBody(toJsonSchema(patchInviteLinkBodySchema)),
      responses: {
        '200': okEnvelope('Updated invite link.', inviteLinkViewSchema),
        '400': { $ref: '#/components/responses/ValidationError' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
        '429': rateLimitedRef,
        '503': { $ref: '#/components/responses/ServiceUnavailable' }
      }
    }
  },
  '/api/documents/{documentId}/invite-links/{role}/reset': {
    post: {
      operationId: 'resetDocumentInviteLink',
      summary: 'Reset a role-scoped invite link',
      description:
        'Owner or Full access only. Fail-closed `10/hr/doc` rate limit. Revokes the current link for `role` and mints a fresh link id; existing collaborators keep their grants.',
      tags,
      security: requireUserSecurity,
      parameters: [
        pathParam('documentId', DOCUMENT_ID_NOTE),
        pathParam('role', 'Invite link role (`edit`, `comment`, or `view`).', inviteLinkRoleEnum)
      ],
      responses: {
        '200': okEnvelope('Fresh invite link.', inviteLinkViewSchema),
        '400': { $ref: '#/components/responses/ValidationError' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
        '429': rateLimitedRef,
        '503': { $ref: '#/components/responses/ServiceUnavailable' }
      }
    }
  },
  '/api/documents/{documentId}/invites/email': {
    post: {
      operationId: 'createDocumentEmailInvites',
      summary: 'Invite people by email or grant existing accounts immediately',
      description: `Owner or Full access only. Accepts up to ${MAX_EMAIL_INVITES_PER_REQUEST} email addresses per request, enforced against a fail-closed ${MAX_EMAIL_INVITES_PER_HOUR} recipient emails/hour caller cap and ${MAX_PENDING_EMAIL_INVITES} open pending invites per document. Validates syntax and DNS MX records with bounded concurrency, checks bounce suppression, grants verified existing users immediately, and creates 14-day pending \`dpe_\` invites for unregistered recipients.`,
      tags,
      security: requireUserSecurity,
      parameters: [pathParam('documentId', DOCUMENT_ID_NOTE)],
      requestBody: jsonBody(toJsonSchema(postEmailInvitesBodySchema)),
      responses: {
        '200': okEnvelope('Per-address invite results.', {
          type: 'object',
          properties: {
            results: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  email: { type: 'string' },
                  status: {
                    type: 'string',
                    enum: [
                      'granted',
                      'invited',
                      'skipped-self',
                      'suppressed',
                      'invalid',
                      'already-pending',
                      'cap-reached'
                    ]
                  },
                  role: documentRoleEnum,
                  inviteId: { type: 'string', format: 'uuid' }
                },
                required: ['email', 'status']
              }
            }
          },
          required: ['results']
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
  '/api/documents/{documentId}/invites/email/{inviteId}/resend': {
    post: {
      operationId: 'resendDocumentEmailInvite',
      summary: 'Resend a pending email invitation',
      description:
        'Owner or Full access only. Fail-closed 1 per 5 minutes cooldown per invite. Checks bounce suppression, extends `expiresAt` by 14 days, and queues a worker-signed invite email.',
      tags,
      security: requireUserSecurity,
      parameters: [
        pathParam('documentId', DOCUMENT_ID_NOTE),
        pathParam('inviteId', 'Pending email invite UUID.', { type: 'string', format: 'uuid' })
      ],
      responses: {
        '200': okEnvelope('Resent email invite.', emailInviteSummarySchema),
        '400': { $ref: '#/components/responses/ValidationError' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
        '429': rateLimitedRef,
        '503': { $ref: '#/components/responses/ServiceUnavailable' }
      }
    }
  },
  '/api/documents/{documentId}/invites/email/{inviteId}': {
    patch: {
      operationId: 'updateDocumentEmailInviteRole',
      summary: 'Change the role of a pending email invitation',
      description:
        'Owner or Full access only. Updates `role` on an active, unaccepted, non-revoked pending email invite.',
      tags,
      security: requireUserSecurity,
      parameters: [
        pathParam('documentId', DOCUMENT_ID_NOTE),
        pathParam('inviteId', 'Pending email invite UUID.', { type: 'string', format: 'uuid' })
      ],
      requestBody: jsonBody(toJsonSchema(patchEmailInviteBodySchema)),
      responses: {
        '200': okEnvelope('Updated email invite.', emailInviteSummarySchema),
        '400': { $ref: '#/components/responses/ValidationError' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
        '429': rateLimitedRef,
        '503': { $ref: '#/components/responses/ServiceUnavailable' }
      }
    },
    delete: {
      operationId: 'revokeDocumentEmailInvite',
      summary: 'Cancel a pending email invitation',
      description:
        'Owner or Full access only. Stamps `revokedAt` so the invite token cannot redeem.',
      tags,
      security: requireUserSecurity,
      parameters: [
        pathParam('documentId', DOCUMENT_ID_NOTE),
        pathParam('inviteId', 'Pending email invite UUID.', { type: 'string', format: 'uuid' })
      ],
      responses: {
        '200': okEnvelope('Invitation cancelled.', {
          type: 'object',
          properties: { revoked: { type: 'boolean', enum: [true] } },
          required: ['revoked']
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
  '/api/documents/{documentId}/grants/me': {
    delete: {
      operationId: 'leaveDocumentGrant',
      summary: 'Leave a shared document',
      description:
        'Revokes the caller own access grant (self-leave). Refuses the document owner with 400. Deletes the Supabase grant mirror before updating Postgres under an advisory lock, stamps left_at on workspace and channel memberships, and closes caller sockets with code 4410 so the open tab re-authenticates or exits cleanly.',
      tags,
      security: requireUserSecurity,
      parameters: [pathParam('documentId', DOCUMENT_ID_NOTE)],
      responses: {
        '200': okEnvelope('Grant revoked.', {
          type: 'object',
          properties: {
            documentId: { type: 'string' },
            userId: { type: 'string', format: 'uuid' },
            revoked: { type: 'boolean', enum: [true] }
          },
          required: ['documentId', 'userId', 'revoked']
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
  '/api/documents/{documentId}/grants/{userId}': {
    patch: {
      operationId: 'upsertDocumentGrant',
      summary: 'Grant or change collaborator role',
      description: `Owner or Full access only. Upserts an active grant up to Full access, capped at ${MAX_DOCUMENT_GRANTS} active grants per document, and never changes the document owner. Mirrors to Supabase before writing Postgres under advisory locks and triggers a targeted 4410 WebSocket reconnect.`,
      tags,
      security: requireUserSecurity,
      parameters: [
        pathParam('documentId', DOCUMENT_ID_NOTE),
        pathParam('userId', 'Target user UUID.', { type: 'string', format: 'uuid' })
      ],
      requestBody: jsonBody(toJsonSchema(patchGrantBodySchema)),
      responses: {
        '200': okEnvelope('Updated grant.', {
          type: 'object',
          properties: {
            documentId: { type: 'string' },
            userId: { type: 'string', format: 'uuid' },
            role: documentRoleEnum,
            effectiveRole: effectiveRoleEnum,
            grantedBy: { type: 'string' },
            createdAt: { type: 'string', format: 'date-time' }
          },
          required: ['documentId', 'userId', 'role', 'effectiveRole', 'grantedBy', 'createdAt']
        }),
        '400': { $ref: '#/components/responses/ValidationError' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
        '429': rateLimitedRef,
        '503': { $ref: '#/components/responses/ServiceUnavailable' }
      }
    },
    delete: {
      operationId: 'revokeDocumentGrant',
      summary: 'Revoke a collaborator grant',
      description:
        'Owner or Full access only; never removes the document owner. Deletes the Supabase grant mirror before revoking in Postgres under an advisory lock, stamps left_at on workspace and channel memberships, and closes target sockets with 4409 on Invite only documents or 4410 on public documents.',
      tags,
      security: requireUserSecurity,
      parameters: [
        pathParam('documentId', DOCUMENT_ID_NOTE),
        pathParam('userId', 'Target user UUID.', { type: 'string', format: 'uuid' })
      ],
      responses: {
        '200': okEnvelope('Grant revoked.', {
          type: 'object',
          properties: {
            documentId: { type: 'string' },
            userId: { type: 'string', format: 'uuid' },
            revoked: { type: 'boolean', enum: [true] }
          },
          required: ['documentId', 'userId', 'revoked']
        }),
        '400': { $ref: '#/components/responses/ValidationError' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
        '429': rateLimitedRef,
        '503': { $ref: '#/components/responses/ServiceUnavailable' }
      }
    }
  }
}
