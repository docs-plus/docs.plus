import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'

import { optionalUser, requireNonAnonymousUser, requireUser } from '../../../api/middleware/auth'
import { houseEnvelopeHook } from '../../../http/envelope'
import type { InitDeps } from '../types'
import { createSharingHandlers } from './controller'
import {
  patchEmailInviteBodySchema,
  patchGrantBodySchema,
  patchInviteLinkBodySchema,
  postEmailInvitesBodySchema,
  postInviteLinkBodySchema,
  postInviteOnlyBodySchema,
  postInvitePreviewBodySchema,
  postInviteRedeemBodySchema,
  putDocumentSettingsBodySchema,
  putGeneralAccessBodySchema,
  sharingDocParamSchema,
  sharingEmailInviteParamSchema,
  sharingGrantParamSchema,
  sharingInviteLinkRoleParamSchema
} from './schema'

export const createRouter = (deps: InitDeps): Hono => {
  const router = new Hono()
  const auth = deps.requireUser ?? requireUser
  const optionalAuth = deps.optionalUser ?? optionalUser
  const handlers = createSharingHandlers(deps)

  // Static invite routes mounted BEFORE `/:documentId/*` so params never shadow them.
  router.post(
    '/invites/preview',
    optionalAuth,
    zValidator('json', postInvitePreviewBodySchema, houseEnvelopeHook),
    handlers.postInvitePreview
  )

  router.post(
    '/invites/redeem',
    auth,
    requireNonAnonymousUser('Sign in to accept this invitation'),
    zValidator('json', postInviteRedeemBodySchema, houseEnvelopeHook),
    handlers.postInviteRedeem
  )

  router.get(
    '/:documentId/people',
    auth,
    zValidator('param', sharingDocParamSchema, houseEnvelopeHook),
    handlers.getPeople
  )

  router.put(
    '/:documentId/general-access',
    auth,
    requireNonAnonymousUser('Sign in to change document access'),
    zValidator('param', sharingDocParamSchema, houseEnvelopeHook),
    zValidator('json', putGeneralAccessBodySchema, houseEnvelopeHook),
    handlers.putGeneralAccess
  )

  router.put(
    '/:documentId/settings',
    auth,
    requireNonAnonymousUser('Sign in to change document settings'),
    zValidator('param', sharingDocParamSchema, houseEnvelopeHook),
    zValidator('json', putDocumentSettingsBodySchema, houseEnvelopeHook),
    handlers.putDocumentSettings
  )

  router.post(
    '/:documentId/invite-only',
    auth,
    requireNonAnonymousUser('Sign in to change document access'),
    zValidator('param', sharingDocParamSchema, houseEnvelopeHook),
    zValidator('json', postInviteOnlyBodySchema, houseEnvelopeHook),
    handlers.postInviteOnly
  )

  router.post(
    '/:documentId/invite-links',
    auth,
    requireNonAnonymousUser('Sign in to manage invite links'),
    zValidator('param', sharingDocParamSchema, houseEnvelopeHook),
    zValidator('json', postInviteLinkBodySchema, houseEnvelopeHook),
    handlers.postInviteLink
  )

  router.patch(
    '/:documentId/invite-links/:role',
    auth,
    requireNonAnonymousUser('Sign in to manage invite links'),
    zValidator('param', sharingInviteLinkRoleParamSchema, houseEnvelopeHook),
    zValidator('json', patchInviteLinkBodySchema, houseEnvelopeHook),
    handlers.patchInviteLink
  )

  router.post(
    '/:documentId/invite-links/:role/reset',
    auth,
    requireNonAnonymousUser('Sign in to manage invite links'),
    zValidator('param', sharingInviteLinkRoleParamSchema, houseEnvelopeHook),
    handlers.postResetInviteLink
  )

  router.post(
    '/:documentId/invites/email',
    auth,
    requireNonAnonymousUser('Sign in to invite people'),
    zValidator('param', sharingDocParamSchema, houseEnvelopeHook),
    zValidator('json', postEmailInvitesBodySchema, houseEnvelopeHook),
    handlers.postEmailInvites
  )

  router.post(
    '/:documentId/invites/email/:inviteId/resend',
    auth,
    requireNonAnonymousUser('Sign in to manage invitations'),
    zValidator('param', sharingEmailInviteParamSchema, houseEnvelopeHook),
    handlers.postResendEmailInvite
  )

  router.patch(
    '/:documentId/invites/email/:inviteId',
    auth,
    requireNonAnonymousUser('Sign in to manage invitations'),
    zValidator('param', sharingEmailInviteParamSchema, houseEnvelopeHook),
    zValidator('json', patchEmailInviteBodySchema, houseEnvelopeHook),
    handlers.patchEmailInvite
  )

  router.delete(
    '/:documentId/invites/email/:inviteId',
    auth,
    requireNonAnonymousUser('Sign in to manage invitations'),
    zValidator('param', sharingEmailInviteParamSchema, houseEnvelopeHook),
    handlers.deleteEmailInvite
  )

  router.patch(
    '/:documentId/grants/:userId',
    auth,
    requireNonAnonymousUser('Sign in to manage document access'),
    zValidator('param', sharingGrantParamSchema, houseEnvelopeHook),
    zValidator('json', patchGrantBodySchema, houseEnvelopeHook),
    handlers.patchGrant
  )

  // Mounted before `/:userId` so `/grants/me` never falls into the UUID param route.
  router.delete(
    '/:documentId/grants/me',
    auth,
    requireNonAnonymousUser('Sign in to leave this document'),
    zValidator('param', sharingDocParamSchema, houseEnvelopeHook),
    handlers.deleteOwnGrant
  )

  router.delete(
    '/:documentId/grants/:userId',
    auth,
    requireNonAnonymousUser('Sign in to manage document access'),
    zValidator('param', sharingGrantParamSchema, houseEnvelopeHook),
    handlers.deleteGrant
  )

  return router
}
