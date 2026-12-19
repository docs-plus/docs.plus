import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'

import { optionalUser, requireNonAnonymousUser, requireUser } from '../../../api/middleware/auth'
import { houseEnvelopeHook } from '../../../http/envelope'
import type { SharingRouterDeps } from '../types'
import { createSharingHandlers } from './controller'
import {
  patchEmailInviteBodySchema,
  patchGrantBodySchema,
  patchInviteLinkBodySchema,
  postAccessRequestBodySchema,
  postApproveAccessRequestBodySchema,
  postEmailInvitesBodySchema,
  postInviteDeclineBodySchema,
  postInviteLinkBodySchema,
  postInviteOnlyBodySchema,
  postInvitePreviewBodySchema,
  postInviteRedeemBodySchema,
  postOwnershipTransferBodySchema,
  putDocumentSettingsBodySchema,
  putGeneralAccessBodySchema,
  sharingAccessRequestParamSchema,
  sharingDocParamSchema,
  sharingEmailInviteParamSchema,
  sharingGrantParamSchema,
  sharingInviteLinkRoleParamSchema
} from './schema'

export const createRouter = (deps: SharingRouterDeps): Hono => {
  const router = new Hono()
  const auth = deps.requireUser ?? requireUser
  const optionalAuth = deps.optionalUser ?? optionalUser
  const handlers = createSharingHandlers({ operations: deps.operations, logger: deps.logger })

  // Static invite routes mounted BEFORE `/:documentId/*` so params never shadow them.
  router.post(
    '/invites/preview',
    optionalAuth,
    zValidator('json', postInvitePreviewBodySchema, houseEnvelopeHook),
    (c) => handlers.postInvitePreview(c, c.req.valid('json'))
  )

  router.post(
    '/invites/redeem',
    auth,
    requireNonAnonymousUser('Sign in to accept this invitation'),
    zValidator('json', postInviteRedeemBodySchema, houseEnvelopeHook),
    (c) => handlers.postInviteRedeem(c, c.req.valid('json'))
  )

  router.post(
    '/invites/decline',
    auth,
    requireNonAnonymousUser('Sign in to decline this invitation'),
    zValidator('json', postInviteDeclineBodySchema, houseEnvelopeHook),
    (c) => handlers.postInviteDecline(c, c.req.valid('json'))
  )

  // Static slug-based access request route mounted BEFORE `/:documentId/*`.
  router.post(
    '/access-requests',
    auth,
    requireNonAnonymousUser('Sign in to request access'),
    zValidator('json', postAccessRequestBodySchema, houseEnvelopeHook),
    (c) => handlers.postAccessRequest(c, c.req.valid('json'))
  )

  router.get(
    '/:documentId/people',
    auth,
    zValidator('param', sharingDocParamSchema, houseEnvelopeHook),
    (c) => handlers.getPeople(c, c.req.valid('param'))
  )

  router.put(
    '/:documentId/general-access',
    auth,
    requireNonAnonymousUser('Sign in to change document access'),
    zValidator('param', sharingDocParamSchema, houseEnvelopeHook),
    zValidator('json', putGeneralAccessBodySchema, houseEnvelopeHook),
    (c) => handlers.putGeneralAccess(c, { ...c.req.valid('param'), ...c.req.valid('json') })
  )

  router.put(
    '/:documentId/settings',
    auth,
    requireNonAnonymousUser('Sign in to change document settings'),
    zValidator('param', sharingDocParamSchema, houseEnvelopeHook),
    zValidator('json', putDocumentSettingsBodySchema, houseEnvelopeHook),
    (c) => handlers.putDocumentSettings(c, { ...c.req.valid('param'), ...c.req.valid('json') })
  )

  router.post(
    '/:documentId/invite-only',
    auth,
    requireNonAnonymousUser('Sign in to change document access'),
    zValidator('param', sharingDocParamSchema, houseEnvelopeHook),
    zValidator('json', postInviteOnlyBodySchema, houseEnvelopeHook),
    (c) => handlers.postInviteOnly(c, { ...c.req.valid('param'), ...c.req.valid('json') })
  )

  router.post(
    '/:documentId/invite-links',
    auth,
    requireNonAnonymousUser('Sign in to manage invite links'),
    zValidator('param', sharingDocParamSchema, houseEnvelopeHook),
    zValidator('json', postInviteLinkBodySchema, houseEnvelopeHook),
    (c) => handlers.postInviteLink(c, { ...c.req.valid('param'), ...c.req.valid('json') })
  )

  router.patch(
    '/:documentId/invite-links/:role',
    auth,
    requireNonAnonymousUser('Sign in to manage invite links'),
    zValidator('param', sharingInviteLinkRoleParamSchema, houseEnvelopeHook),
    zValidator('json', patchInviteLinkBodySchema, houseEnvelopeHook),
    (c) => handlers.patchInviteLink(c, { ...c.req.valid('param'), ...c.req.valid('json') })
  )

  router.post(
    '/:documentId/invite-links/:role/reset',
    auth,
    requireNonAnonymousUser('Sign in to manage invite links'),
    zValidator('param', sharingInviteLinkRoleParamSchema, houseEnvelopeHook),
    (c) => handlers.postResetInviteLink(c, c.req.valid('param'))
  )

  router.post(
    '/:documentId/invites/email',
    auth,
    requireNonAnonymousUser('Sign in to invite people'),
    zValidator('param', sharingDocParamSchema, houseEnvelopeHook),
    zValidator('json', postEmailInvitesBodySchema, houseEnvelopeHook),
    (c) => handlers.postEmailInvites(c, c.req.valid('param'), c.req.valid('json'))
  )

  router.post(
    '/:documentId/invites/email/:inviteId/resend',
    auth,
    requireNonAnonymousUser('Sign in to manage invitations'),
    zValidator('param', sharingEmailInviteParamSchema, houseEnvelopeHook),
    (c) => handlers.postResendEmailInvite(c, c.req.valid('param'))
  )

  router.patch(
    '/:documentId/invites/email/:inviteId',
    auth,
    requireNonAnonymousUser('Sign in to manage invitations'),
    zValidator('param', sharingEmailInviteParamSchema, houseEnvelopeHook),
    zValidator('json', patchEmailInviteBodySchema, houseEnvelopeHook),
    (c) => handlers.patchEmailInvite(c, { ...c.req.valid('param'), ...c.req.valid('json') })
  )

  router.delete(
    '/:documentId/invites/email/:inviteId',
    auth,
    requireNonAnonymousUser('Sign in to manage invitations'),
    zValidator('param', sharingEmailInviteParamSchema, houseEnvelopeHook),
    (c) => handlers.deleteEmailInvite(c, c.req.valid('param'))
  )

  router.patch(
    '/:documentId/grants/:userId',
    auth,
    requireNonAnonymousUser('Sign in to manage document access'),
    zValidator('param', sharingGrantParamSchema, houseEnvelopeHook),
    zValidator('json', patchGrantBodySchema, houseEnvelopeHook),
    (c) => {
      const { documentId, userId } = c.req.valid('param')
      return handlers.patchGrant(c, {
        documentId,
        targetUserId: userId,
        ...c.req.valid('json')
      })
    }
  )

  // Mounted before `/:userId` so `/grants/me` never falls into the UUID param route.
  router.delete(
    '/:documentId/grants/me',
    auth,
    requireNonAnonymousUser('Sign in to leave this document'),
    zValidator('param', sharingDocParamSchema, houseEnvelopeHook),
    (c) => handlers.deleteOwnGrant(c, c.req.valid('param'))
  )

  router.delete(
    '/:documentId/grants/:userId',
    auth,
    requireNonAnonymousUser('Sign in to manage document access'),
    zValidator('param', sharingGrantParamSchema, houseEnvelopeHook),
    (c) => handlers.deleteGrant(c, c.req.valid('param'))
  )

  router.get(
    '/:documentId/chat-bans',
    auth,
    requireNonAnonymousUser('Sign in to manage chat moderation'),
    zValidator('param', sharingDocParamSchema, houseEnvelopeHook),
    (c) => handlers.getChatBans(c, c.req.valid('param'))
  )

  router.post(
    '/:documentId/chat-bans/:userId',
    auth,
    requireNonAnonymousUser('Sign in to moderate chat'),
    zValidator('param', sharingGrantParamSchema, houseEnvelopeHook),
    (c) => handlers.postChatBan(c, c.req.valid('param'))
  )

  router.delete(
    '/:documentId/chat-bans/:userId',
    auth,
    requireNonAnonymousUser('Sign in to moderate chat'),
    zValidator('param', sharingGrantParamSchema, houseEnvelopeHook),
    (c) => handlers.deleteChatBan(c, c.req.valid('param'))
  )

  router.get(
    '/:documentId/access-requests',
    auth,
    requireNonAnonymousUser('Sign in to review access requests'),
    zValidator('param', sharingDocParamSchema, houseEnvelopeHook),
    (c) => handlers.getAccessRequests(c, c.req.valid('param'))
  )

  router.post(
    '/:documentId/access-requests/:requestId/approve',
    auth,
    requireNonAnonymousUser('Sign in to approve access requests'),
    zValidator('param', sharingAccessRequestParamSchema, houseEnvelopeHook),
    zValidator('json', postApproveAccessRequestBodySchema, houseEnvelopeHook),
    (c) => handlers.postApproveAccessRequest(c, c.req.valid('param'), c.req.valid('json'))
  )

  router.post(
    '/:documentId/access-requests/:requestId/decline',
    auth,
    requireNonAnonymousUser('Sign in to decline access requests'),
    zValidator('param', sharingAccessRequestParamSchema, houseEnvelopeHook),
    (c) => handlers.postDeclineAccessRequest(c, c.req.valid('param'))
  )

  router.post(
    '/:documentId/ownership-transfer',
    auth,
    requireNonAnonymousUser('Sign in to transfer ownership'),
    zValidator('param', sharingDocParamSchema, houseEnvelopeHook),
    zValidator('json', postOwnershipTransferBodySchema, houseEnvelopeHook),
    (c) => handlers.postOwnershipTransfer(c, c.req.valid('param'), c.req.valid('json'))
  )

  router.delete(
    '/:documentId/ownership-transfer',
    auth,
    requireNonAnonymousUser('Sign in to cancel ownership transfer'),
    zValidator('param', sharingDocParamSchema, houseEnvelopeHook),
    (c) => handlers.deleteOwnershipTransfer(c, c.req.valid('param'))
  )

  router.post(
    '/:documentId/ownership-transfer/accept',
    auth,
    requireNonAnonymousUser('Sign in to accept ownership'),
    zValidator('param', sharingDocParamSchema, houseEnvelopeHook),
    (c) => handlers.postAcceptOwnershipTransfer(c, c.req.valid('param'))
  )

  router.post(
    '/:documentId/ownership-transfer/decline',
    auth,
    requireNonAnonymousUser('Sign in to decline ownership'),
    zValidator('param', sharingDocParamSchema, houseEnvelopeHook),
    (c) => handlers.postDeclineOwnershipTransfer(c, c.req.valid('param'))
  )

  return router
}
