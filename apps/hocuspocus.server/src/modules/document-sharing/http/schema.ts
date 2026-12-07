import { z } from 'zod'

import { documentIdField } from '../../../schemas/document.schema'
import { MAX_DOCUMENT_GRANTS, MAX_EMAIL_INVITES_PER_REQUEST } from '../types'

export const documentRoleSchema = z.enum(['full', 'edit', 'comment', 'view'])

export const inviteLinkRoleSchema = z.enum(['edit', 'comment', 'view'])

export const inviteLinkExpiryDaysSchema = z.union([z.literal(1), z.literal(7), z.literal(30)])

export const publicGeneralAccessSchema = z.enum(['edit', 'comment', 'view'])

export const agentAccessPolicySchema = z.enum([
  'owner_only',
  'collaborators_edit',
  'read_only',
  'disabled'
])

export const sharingDocParamSchema = z.object({
  documentId: documentIdField
})

export const sharingGrantParamSchema = z.object({
  documentId: documentIdField,
  userId: z.string().uuid('Valid user ID is required')
})

export const sharingInviteLinkRoleParamSchema = z.object({
  documentId: documentIdField,
  role: inviteLinkRoleSchema
})

export const sharingEmailInviteParamSchema = z.object({
  documentId: documentIdField,
  inviteId: z.string().uuid('Valid invite ID is required')
})

export const putGeneralAccessBodySchema = z.object({
  generalAccess: publicGeneralAccessSchema
})

export const postInviteOnlyBodySchema = z.object({
  keep: z
    .array(
      z.object({
        userId: z.string().uuid('Valid user ID is required'),
        role: documentRoleSchema
      })
    )
    .max(MAX_DOCUMENT_GRANTS)
    .optional()
    .default([])
})

export const patchGrantBodySchema = z.object({
  role: documentRoleSchema
})

export const postInviteLinkBodySchema = z.object({
  role: inviteLinkRoleSchema,
  expiryDays: inviteLinkExpiryDaysSchema.optional()
})

export const patchInviteLinkBodySchema = z.object({
  expiryDays: inviteLinkExpiryDaysSchema
})

export const postInvitePreviewBodySchema = z.object({
  token: z.string().min(1).max(256)
})

export const postInviteRedeemBodySchema = z.object({
  token: z.string().min(1).max(256),
  confirmMismatch: z.boolean().optional()
})

export const postEmailInvitesBodySchema = z.object({
  emails: z
    .array(z.string().trim().min(1).max(320))
    .min(1, 'At least one email address is required')
    .max(
      MAX_EMAIL_INVITES_PER_REQUEST,
      `At most ${MAX_EMAIL_INVITES_PER_REQUEST} email addresses are allowed per request`
    ),
  role: documentRoleSchema,
  note: z.string().trim().max(500).optional(),
  notify: z.boolean().optional().default(true)
})

export const patchEmailInviteBodySchema = z.object({
  role: documentRoleSchema
})

export const putDocumentSettingsBodySchema = z.object({
  agentAccessPolicy: agentAccessPolicySchema
})

export type PutGeneralAccessInput = z.infer<typeof putGeneralAccessBodySchema>
export type PostInviteOnlyInput = z.infer<typeof postInviteOnlyBodySchema>
export type PatchGrantInput = z.infer<typeof patchGrantBodySchema>
export type PostInviteLinkInput = z.infer<typeof postInviteLinkBodySchema>
export type PatchInviteLinkInput = z.infer<typeof patchInviteLinkBodySchema>
export type PostInvitePreviewInput = z.infer<typeof postInvitePreviewBodySchema>
export type PostInviteRedeemInput = z.infer<typeof postInviteRedeemBodySchema>
export type PostEmailInvitesInput = z.infer<typeof postEmailInvitesBodySchema>
export type PatchEmailInviteInput = z.infer<typeof patchEmailInviteBodySchema>
export type PutDocumentSettingsInput = z.infer<typeof putDocumentSettingsBodySchema>
