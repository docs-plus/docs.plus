import {
  accessRequestRoleSchema,
  agentAccessPolicySchema,
  inviteLinkRoleSchema
} from '../../../document-sharing/http/schema'
import type { JsonSchema, OpenApiResponse, SchemaRef, SecurityRequirement } from '../../types'
import { rateLimitedRef } from '../components'
import { dataEnvelope, toJsonSchema } from '../jsonSchema'

export const sharingTags = ['Documents']
export const requireUserSecurity: SecurityRequirement[] = [{ supabaseUserToken: [] }]
export const optionalUserSecurity: SecurityRequirement[] = [{}, { supabaseUserToken: [] }]

export const jsonBody = (schema: JsonSchema) => ({
  required: true,
  content: { 'application/json': { schema } }
})

export const okEnvelope = (description: string, data: JsonSchema) => ({
  description,
  content: { 'application/json': { schema: dataEnvelope(data) } }
})

/** Standard authenticated document-sharing error responses, with optional status additions (409/410). */
export const sharingErrorResponses = (
  extra: Record<string, OpenApiResponse | SchemaRef> = {}
): Record<string, OpenApiResponse | SchemaRef> => ({
  '400': { $ref: '#/components/responses/ValidationError' },
  '401': { $ref: '#/components/responses/Unauthorized' },
  '403': { $ref: '#/components/responses/Forbidden' },
  '404': { $ref: '#/components/responses/NotFound' },
  ...extra,
  '429': rateLimitedRef,
  '503': { $ref: '#/components/responses/ServiceUnavailable' }
})

export const profileLiteSchema: JsonSchema = {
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

export const generalAccessEnum: JsonSchema = {
  type: 'string',
  enum: ['edit', 'comment', 'view', 'invite']
}

export const agentAccessPolicyEnum: JsonSchema = toJsonSchema(agentAccessPolicySchema)

export const documentRoleEnum: JsonSchema = {
  type: 'string',
  enum: ['full', 'edit', 'comment', 'view']
}

export const inviteLinkRoleEnum: JsonSchema = toJsonSchema(inviteLinkRoleSchema)

export const accessRequestRoleEnum: JsonSchema = toJsonSchema(accessRequestRoleSchema)

export const effectiveRoleEnum: JsonSchema = {
  type: 'string',
  enum: ['owner', 'full', 'edit', 'comment', 'view']
}

export const inviteLinkViewSchema: JsonSchema = {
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

export const pendingEmailInviteSchema: JsonSchema = {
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

export const emailInviteSummarySchema: JsonSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', format: 'uuid' },
    email: { type: 'string' },
    role: documentRoleEnum,
    expiresAt: { type: 'string', format: 'date-time' }
  },
  required: ['id', 'email', 'role', 'expiresAt']
}

export const chatBanViewSchema: JsonSchema = {
  type: 'object',
  properties: {
    userId: { type: 'string', format: 'uuid' },
    bannedBy: { type: ['string', 'null'], format: 'uuid' },
    createdAt: { type: 'string', format: 'date-time' },
    profile: profileLiteSchema
  },
  required: ['userId', 'bannedBy', 'createdAt', 'profile']
}

export const accessRequestViewSchema: JsonSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', format: 'uuid' },
    requesterUserId: { type: 'string', format: 'uuid' },
    requestedRole: accessRequestRoleEnum,
    message: { type: ['string', 'null'] },
    createdAt: { type: 'string', format: 'date-time' },
    profile: profileLiteSchema,
    email: { type: ['string', 'null'] }
  },
  required: ['id', 'requesterUserId', 'requestedRole', 'message', 'createdAt', 'profile']
}

export const pendingOwnershipTransferSchema: JsonSchema = {
  type: ['object', 'null'],
  properties: {
    id: { type: 'string', format: 'uuid' },
    fromOwnerId: { type: 'string', format: 'uuid' },
    toUserId: { type: ['string', 'null'], format: 'uuid' },
    toEmail: { type: 'string' },
    expiresAt: { type: 'string', format: 'date-time' },
    createdAt: { type: 'string', format: 'date-time' },
    fromOwnerProfile: profileLiteSchema,
    toProfile: profileLiteSchema,
    isRecipient: { type: 'boolean' }
  },
  required: ['id', 'fromOwnerId', 'toUserId', 'toEmail', 'expiresAt', 'createdAt']
}
