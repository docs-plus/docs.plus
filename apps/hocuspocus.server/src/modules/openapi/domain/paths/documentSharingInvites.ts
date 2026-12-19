import {
  patchEmailInviteBodySchema,
  patchInviteLinkBodySchema,
  postAccessRequestBodySchema,
  postApproveAccessRequestBodySchema,
  postEmailInvitesBodySchema,
  postInviteDeclineBodySchema,
  postInviteLinkBodySchema,
  postInvitePreviewBodySchema,
  postInviteRedeemBodySchema,
  postOwnershipTransferBodySchema
} from '../../../document-sharing/http/schema'
import {
  MAX_EMAIL_INVITES_PER_HOUR,
  MAX_EMAIL_INVITES_PER_REQUEST,
  MAX_PENDING_EMAIL_INVITES
} from '../../../document-sharing/types'
import type { OpenApiPaths } from '../../types'
import { envelopeResponse, rateLimitedRef } from '../components'
import { DOCUMENT_ID_NOTE, pathParam, toJsonSchema } from '../jsonSchema'
import {
  accessRequestRoleEnum,
  accessRequestViewSchema,
  documentRoleEnum,
  effectiveRoleEnum,
  emailInviteSummarySchema,
  inviteLinkRoleEnum,
  inviteLinkViewSchema,
  jsonBody,
  okEnvelope,
  optionalUserSecurity,
  requireUserSecurity,
  sharingErrorResponses,
  sharingTags
} from './documentSharingSchemas'

const tags = sharingTags
const DOCUMENT_UNAVAILABLE_410 = envelopeResponse(
  'Target document is trashed or purged (`DOCUMENT_UNAVAILABLE`).'
)

export const documentSharingInvitePaths: OpenApiPaths = {
  '/api/documents/invites/preview': {
    post: {
      operationId: 'previewDocumentInvite',
      summary: 'Preview a document invite token',
      description:
        'Public (`optionalUser`), fail-closed `30/min/IP` rate limit, `Cache-Control: no-store`. Verifies a domain-separated `dpi_`, `dpe_`, or `dpt_` HMAC token in constant time and returns document preview details. Malformed, forged, expired, revoked, accepted, declined, cancelled, or trashed tokens all return one uniform `404` with zero metadata leaks. Returns `503` when Redis or `INVITE_LINK_SECRET` is unavailable.',
      tags,
      security: optionalUserSecurity,
      requestBody: jsonBody(toJsonSchema(postInvitePreviewBodySchema)),
      responses: {
        '200': okEnvelope('Active invite or ownership transfer preview.', {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['link', 'email', 'transfer'] },
            documentId: { type: 'string' },
            slug: { type: 'string' },
            title: { type: 'string' },
            role: effectiveRoleEnum,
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
        'Signed-in non-anonymous callers only, fail-closed `10/min/user` rate limit, `Cache-Control: no-store`. Runs under `pg_advisory_xact_lock` on `(documentId, userId)`. Returns `410 DOCUMENT_UNAVAILABLE` if the target document is trashed or purged, preserves higher or equal existing grants (`already-granted`), blocks older `dpi_` links created before a collaborator was revoked, enforces exact verified email match (`403 EMAIL_MISMATCH_FORBIDDEN`) on `dpe_` Full access invites and `dpt_` ownership transfers, and atomically transfers ownership (keeping the previous owner at `full` access) when redeeming `dpt_`.',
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
        ...sharingErrorResponses({ '410': DOCUMENT_UNAVAILABLE_410 })
      }
    }
  },
  '/api/documents/invites/decline': {
    post: {
      operationId: 'declineDocumentInvite',
      summary: 'Decline a pending ownership transfer token',
      description:
        'Signed-in non-anonymous callers only, fail-closed `10/min/user` rate limit, `Cache-Control: no-store`. Verifies a `dpt_` ownership transfer token, enforces exact verified email match (`403 EMAIL_MISMATCH_FORBIDDEN`), marks the transfer declined, and notifies the document owner.',
      tags,
      security: requireUserSecurity,
      requestBody: jsonBody(toJsonSchema(postInviteDeclineBodySchema)),
      responses: {
        '200': okEnvelope('Ownership transfer declined.', {
          type: 'object',
          properties: {
            status: { type: 'string', enum: ['declined'] },
            documentId: { type: 'string' }
          },
          required: ['status', 'documentId']
        }),
        ...sharingErrorResponses({ '410': DOCUMENT_UNAVAILABLE_410 })
      }
    }
  },
  '/api/documents/access-requests': {
    post: {
      operationId: 'createDocumentAccessRequest',
      summary: 'Request access to a locked or read-only document by slug',
      description:
        'Signed-in non-anonymous callers only, fail-closed `10/hr/user` rate limit, `Cache-Control: private, no-store`. Resolves the target document by canonical slug or old link name (`DocumentSlugAlias`). Returns `404` for missing, trashed, or ownerless open documents; `409 ALREADY_HAS_ACCESS` when the caller already holds the requested role or higher; `429 COOLDOWN_ACTIVE` (with `Retry-After` and `cooldownUntil`) during a 7-day decline cooldown; or idempotently returns an existing pending request. Notifies the owner and active Full access managers by bell notification and email.',
      tags,
      security: requireUserSecurity,
      requestBody: jsonBody(toJsonSchema(postAccessRequestBodySchema)),
      responses: {
        '200': okEnvelope('Pending access request created or returned.', {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            status: { type: 'string', enum: ['pending'] },
            requestedRole: accessRequestRoleEnum,
            createdAt: { type: 'string', format: 'date-time' }
          },
          required: ['id', 'status', 'requestedRole', 'createdAt']
        }),
        ...sharingErrorResponses({
          '409': envelopeResponse(
            'Caller already holds this role or higher (`ALREADY_HAS_ACCESS`).'
          )
        })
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
        ...sharingErrorResponses()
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
        ...sharingErrorResponses()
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
        ...sharingErrorResponses()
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
        ...sharingErrorResponses()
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
        ...sharingErrorResponses()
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
        ...sharingErrorResponses()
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
        ...sharingErrorResponses()
      }
    }
  },
  '/api/documents/{documentId}/access-requests': {
    get: {
      operationId: 'listDocumentAccessRequests',
      summary: 'List pending access requests for a document',
      description:
        'Owner or Full access only. Lists pending access requests oldest-first with joined requester profiles and email addresses. Sends `Cache-Control: private, no-store`.',
      tags,
      security: requireUserSecurity,
      parameters: [pathParam('documentId', DOCUMENT_ID_NOTE)],
      responses: {
        '200': okEnvelope('Pending access requests.', {
          type: 'object',
          properties: {
            accessRequests: { type: 'array', items: accessRequestViewSchema }
          },
          required: ['accessRequests']
        }),
        ...sharingErrorResponses()
      }
    }
  },
  '/api/documents/{documentId}/access-requests/{requestId}/approve': {
    post: {
      operationId: 'approveDocumentAccessRequest',
      summary: 'Approve a pending access request',
      description:
        'Owner or Full access only. Atomically grants the requested role (or the manager-overridden `role` in the request body) under advisory locks, mirrors to Supabase, marks the request approved, and notifies the requester. Returns `409 ALREADY_HANDLED` if already resolved.',
      tags,
      security: requireUserSecurity,
      parameters: [
        pathParam('documentId', DOCUMENT_ID_NOTE),
        pathParam('requestId', 'Pending access request UUID.', { type: 'string', format: 'uuid' })
      ],
      requestBody: jsonBody(toJsonSchema(postApproveAccessRequestBodySchema)),
      responses: {
        '200': okEnvelope('Access request approved.', {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            documentId: { type: 'string' },
            requesterUserId: { type: 'string', format: 'uuid' },
            role: documentRoleEnum,
            status: { type: 'string', enum: ['approved'] }
          },
          required: ['id', 'documentId', 'requesterUserId', 'role', 'status']
        }),
        ...sharingErrorResponses({
          '409': envelopeResponse('Request already resolved (`ALREADY_HANDLED`).')
        })
      }
    }
  },
  '/api/documents/{documentId}/access-requests/{requestId}/decline': {
    post: {
      operationId: 'declineDocumentAccessRequest',
      summary: 'Decline a pending access request',
      description:
        'Owner or Full access only. Marks the pending request declined with a 7-day `cooldownUntil` and sends a decline email notification. Returns `409 ALREADY_HANDLED` if already resolved.',
      tags,
      security: requireUserSecurity,
      parameters: [
        pathParam('documentId', DOCUMENT_ID_NOTE),
        pathParam('requestId', 'Pending access request UUID.', { type: 'string', format: 'uuid' })
      ],
      responses: {
        '200': okEnvelope('Access request declined.', {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            documentId: { type: 'string' },
            status: { type: 'string', enum: ['declined'] },
            cooldownUntil: { type: 'string', format: 'date-time' }
          },
          required: ['id', 'documentId', 'status', 'cooldownUntil']
        }),
        ...sharingErrorResponses({
          '409': envelopeResponse('Request already resolved (`ALREADY_HANDLED`).')
        })
      }
    }
  },
  '/api/documents/{documentId}/ownership-transfer': {
    post: {
      operationId: 'createDocumentOwnershipTransfer',
      summary: 'Initiate an accept-required ownership transfer',
      description:
        'Owner-only, fail-closed `5/hr/user` rate limit, `Cache-Control: private, no-store`. Accepts either `targetUserId` or `email` (never self-transfer). Creates a 7-day pending transfer, emails a worker-signed `dpt_` acceptance link (never placing `dpt_` in bell notifications or BullMQ payloads), and sends an in-app bell notification if the recipient already has an account. Returns `409 TRANSFER_ALREADY_PENDING` if an active transfer already exists.',
      tags,
      security: requireUserSecurity,
      parameters: [pathParam('documentId', DOCUMENT_ID_NOTE)],
      requestBody: jsonBody(toJsonSchema(postOwnershipTransferBodySchema)),
      responses: {
        '200': okEnvelope('Pending ownership transfer created.', {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            documentId: { type: 'string' },
            fromOwnerId: { type: 'string', format: 'uuid' },
            toUserId: { type: ['string', 'null'], format: 'uuid' },
            toEmail: { type: 'string' },
            expiresAt: { type: 'string', format: 'date-time' },
            createdAt: { type: 'string', format: 'date-time' }
          },
          required: [
            'id',
            'documentId',
            'fromOwnerId',
            'toUserId',
            'toEmail',
            'expiresAt',
            'createdAt'
          ]
        }),
        ...sharingErrorResponses({
          '409': envelopeResponse(
            'An active transfer is already pending (`TRANSFER_ALREADY_PENDING`).'
          )
        })
      }
    },
    delete: {
      operationId: 'cancelDocumentOwnershipTransfer',
      summary: 'Cancel an active ownership transfer',
      description:
        'Owner-only. Stamps `cancelledAt` on the active transfer and emails a cancellation notice to the recipient.',
      tags,
      security: requireUserSecurity,
      parameters: [pathParam('documentId', DOCUMENT_ID_NOTE)],
      responses: {
        '200': okEnvelope('Ownership transfer cancelled.', {
          type: 'object',
          properties: { cancelled: { type: 'boolean', enum: [true] } },
          required: ['cancelled']
        }),
        ...sharingErrorResponses()
      }
    }
  },
  '/api/documents/{documentId}/ownership-transfer/accept': {
    post: {
      operationId: 'acceptDocumentOwnershipTransfer',
      summary: 'Accept an active ownership transfer from inside the document',
      description:
        'Signed-in non-anonymous recipient only. Enforces exact verified email match (`403 EMAIL_MISMATCH_FORBIDDEN`) and live document (`410 DOCUMENT_UNAVAILABLE`). Atomically swaps ownership under advisory locks, retains the previous owner at `full` access, mirrors to Supabase fail-closed, broadcasts WebSocket `4410 ownership-transferred` to both parties, and emails an acceptance receipt to the previous owner.',
      tags,
      security: requireUserSecurity,
      parameters: [pathParam('documentId', DOCUMENT_ID_NOTE)],
      responses: {
        '200': okEnvelope('Ownership transfer accepted.', {
          type: 'object',
          properties: {
            status: { type: 'string', enum: ['accepted'] },
            documentId: { type: 'string' },
            slug: { type: 'string' },
            ownerId: { type: 'string', format: 'uuid' }
          },
          required: ['status', 'documentId', 'slug', 'ownerId']
        }),
        ...sharingErrorResponses({ '410': DOCUMENT_UNAVAILABLE_410 })
      }
    }
  },
  '/api/documents/{documentId}/ownership-transfer/decline': {
    post: {
      operationId: 'declineDocumentOwnershipTransfer',
      summary: 'Decline an active ownership transfer from inside the document',
      description:
        'Signed-in non-anonymous recipient only. Enforces exact verified email match (`403 EMAIL_MISMATCH_FORBIDDEN`), marks the active transfer declined, and emails a decline notice to the document owner.',
      tags,
      security: requireUserSecurity,
      parameters: [pathParam('documentId', DOCUMENT_ID_NOTE)],
      responses: {
        '200': okEnvelope('Ownership transfer declined.', {
          type: 'object',
          properties: {
            status: { type: 'string', enum: ['declined'] },
            documentId: { type: 'string' }
          },
          required: ['status', 'documentId']
        }),
        ...sharingErrorResponses({ '410': DOCUMENT_UNAVAILABLE_410 })
      }
    }
  }
}
