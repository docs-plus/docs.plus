import {
  patchGrantBodySchema,
  postInviteOnlyBodySchema,
  putDocumentSettingsBodySchema,
  putGeneralAccessBodySchema
} from '../../../document-sharing/http/schema'
import { MAX_DOCUMENT_GRANTS } from '../../../document-sharing/types'
import type { OpenApiPaths } from '../../types'
import { DOCUMENT_ID_NOTE, pathParam, toJsonSchema } from '../jsonSchema'
import {
  accessRequestViewSchema,
  agentAccessPolicyEnum,
  chatBanViewSchema,
  documentRoleEnum,
  effectiveRoleEnum,
  generalAccessEnum,
  inviteLinkViewSchema,
  jsonBody,
  okEnvelope,
  pendingEmailInviteSchema,
  pendingOwnershipTransferSchema,
  profileLiteSchema,
  requireUserSecurity,
  sharingErrorResponses,
  sharingTags
} from './documentSharingSchemas'

const tags = sharingTags

export const documentSharingAccessPaths: OpenApiPaths = {
  '/api/documents/{documentId}/people': {
    get: {
      operationId: 'getDocumentPeople',
      summary: 'List people with access, editors, visitors, and manager invites',
      description:
        'Returns document access state, `agentAccessPolicy`, `disableViewerExport`, `allowVisitorCopy`, active grants, named editors, the newest named edit, and active visitor count. Grant `email` fields, active `inviteLinks`, `pendingEmailInvites`, `accessRequests`, and `chatBans` appear only to Owner and Full access callers. Grant `expiresAt` is visible only to Owner/Full access callers and the affected grantee (`null` to other peers). `pendingTransfer` appears strictly to the current owner and the named recipient (never carrying raw `dpt_` tokens). The `visitors` array appears only to the document owner. Missing or soft-deleted documents answer 404. Invite only documents check active grants and return 403 when blocked. Sends `Cache-Control: private, no-store`.',
      tags,
      security: requireUserSecurity,
      parameters: [pathParam('documentId', DOCUMENT_ID_NOTE)],
      responses: {
        '200': okEnvelope('Document people, access grants, and manager invites.', {
          type: 'object',
          properties: {
            generalAccess: generalAccessEnum,
            agentAccessPolicy: agentAccessPolicyEnum,
            disableViewerExport: { type: 'boolean' },
            allowVisitorCopy: { type: 'boolean' },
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
            chatBans: {
              type: 'array',
              description: 'Included only for Owner and Full access callers.',
              items: chatBanViewSchema
            },
            accessRequests: {
              type: 'array',
              description:
                'Pending access requests. Included only for Owner and Full access callers.',
              items: accessRequestViewSchema
            },
            pendingTransfer: {
              ...pendingOwnershipTransferSchema,
              description:
                'Active pending ownership transfer. Included strictly for the document owner and the named recipient.'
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
            'disableViewerExport',
            'allowVisitorCopy',
            'effectiveRole',
            'grants',
            'lastEdit',
            'editors',
            'visitorCount'
          ]
        }),
        ...sharingErrorResponses()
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
        ...sharingErrorResponses()
      }
    }
  },
  '/api/documents/{documentId}/settings': {
    put: {
      operationId: 'updateDocumentSettings',
      summary: 'Update owner-only document settings',
      description:
        'Owner-only. Updates one or more owner-controlled settings: MCP connected AI app access policy (`agentAccessPolicy`), read-only export/print/copy lock (`disableViewerExport`), and public visitor duplication toggle (`allowVisitorCopy`). Refuses open documents with 400 and non-owners (including Full access) with 403. Broadcasts a non-disconnecting stateless `settings` update to live room peers.',
      tags,
      security: requireUserSecurity,
      parameters: [pathParam('documentId', DOCUMENT_ID_NOTE)],
      requestBody: jsonBody(toJsonSchema(putDocumentSettingsBodySchema)),
      responses: {
        '200': okEnvelope('Updated document settings.', {
          type: 'object',
          properties: {
            agentAccessPolicy: agentAccessPolicyEnum,
            disableViewerExport: { type: 'boolean' },
            allowVisitorCopy: { type: 'boolean' }
          },
          required: ['agentAccessPolicy', 'disableViewerExport', 'allowVisitorCopy']
        }),
        ...sharingErrorResponses()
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
        ...sharingErrorResponses()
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
        ...sharingErrorResponses()
      }
    }
  },
  '/api/documents/{documentId}/grants/{userId}': {
    patch: {
      operationId: 'upsertDocumentGrant',
      summary: 'Grant or change collaborator role',
      description: `Owner or Full access only. Upserts an active grant up to Full access, capped at ${MAX_DOCUMENT_GRANTS} active grants per document, and never changes the document owner. Optional \`expiresAt\` accepts an ISO-8601 timestamp up to 365 days in the future, \`null\` to clear expiry, or omit to preserve an existing active expiry. Mirrors to Supabase before writing Postgres under advisory locks and triggers a targeted 4410 WebSocket reconnect.`,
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
            createdAt: { type: 'string', format: 'date-time' },
            expiresAt: { type: ['string', 'null'], format: 'date-time' }
          },
          required: [
            'documentId',
            'userId',
            'role',
            'effectiveRole',
            'grantedBy',
            'createdAt',
            'expiresAt'
          ]
        }),
        ...sharingErrorResponses()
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
        ...sharingErrorResponses()
      }
    }
  },
  '/api/documents/{documentId}/chat-bans': {
    get: {
      operationId: 'listDocumentChatBans',
      summary: 'List users removed from document chat',
      description:
        'Owner or Full access only. Lists chat-banned users for this document with joined profiles. Sends `Cache-Control: private, no-store`.',
      tags,
      security: requireUserSecurity,
      parameters: [pathParam('documentId', DOCUMENT_ID_NOTE)],
      responses: {
        '200': okEnvelope('Active chat bans.', {
          type: 'object',
          properties: {
            chatBans: { type: 'array', items: chatBanViewSchema }
          },
          required: ['chatBans']
        }),
        ...sharingErrorResponses()
      }
    }
  },
  '/api/documents/{documentId}/chat-bans/{userId}': {
    post: {
      operationId: 'banDocumentChatUser',
      summary: 'Remove a user from a public document chat',
      description:
        'Owner or Full access only. Refuses open documents, Invite only documents (use grant removal instead), targeting the document owner, and self-banning with 400. Upserts `public.document_chat_bans` via service role and stamps `left_at` on `workspace_members` and `channel_members`.',
      tags,
      security: requireUserSecurity,
      parameters: [
        pathParam('documentId', DOCUMENT_ID_NOTE),
        pathParam('userId', 'Target user UUID.', { type: 'string', format: 'uuid' })
      ],
      responses: {
        '200': okEnvelope('User removed from chat.', {
          type: 'object',
          properties: {
            documentId: { type: 'string' },
            userId: { type: 'string', format: 'uuid' },
            bannedBy: { type: ['string', 'null'], format: 'uuid' },
            createdAt: { type: 'string', format: 'date-time' }
          },
          required: ['documentId', 'userId', 'bannedBy', 'createdAt']
        }),
        ...sharingErrorResponses()
      }
    },
    delete: {
      operationId: 'unbanDocumentChatUser',
      summary: 'Restore a banned user to document chat',
      description:
        'Owner or Full access only. Deletes `(document_id, user_id)` from `public.document_chat_bans`. Idempotent and allowed even if the document later switched to Invite only.',
      tags,
      security: requireUserSecurity,
      parameters: [
        pathParam('documentId', DOCUMENT_ID_NOTE),
        pathParam('userId', 'Target user UUID.', { type: 'string', format: 'uuid' })
      ],
      responses: {
        '200': okEnvelope('Chat ban removed.', {
          type: 'object',
          properties: {
            documentId: { type: 'string' },
            userId: { type: 'string', format: 'uuid' },
            unbanned: { type: 'boolean', enum: [true] }
          },
          required: ['documentId', 'userId', 'unbanned']
        }),
        ...sharingErrorResponses()
      }
    }
  }
}
