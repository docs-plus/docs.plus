import type { PrismaClient } from '../../../generated/prisma/client'
import type { AccessTransitionEffects } from '../../../lib/documentAccessTransactions'
import type { SharingStorePort } from '../types'
import { createPrismaAccessStore, sharingTransitionEffects } from './prismaAccessStore'
import { createPrismaEmailInviteStore } from './prismaEmailInviteStore'
import { createPrismaInviteLinkStore } from './prismaInviteLinkStore'

export { sharingTransitionEffects }

export const createPrismaSharingStore = (deps: {
  prisma: PrismaClient
  effects: AccessTransitionEffects
}): SharingStorePort => {
  const access = createPrismaAccessStore(deps)
  const links = createPrismaInviteLinkStore(deps)
  const emails = createPrismaEmailInviteStore(deps)

  return {
    ...access,
    createOrGetInviteLink: links.createOrGetInviteLink,
    updateInviteLinkExpiry: links.updateInviteLinkExpiry,
    resetInviteLink: links.resetInviteLink,
    grantMatchedEmailRecipient: emails.grantMatchedEmailRecipient,
    createPendingEmailInvite: emails.createPendingEmailInvite,
    findPendingEmailInviteForManager: emails.findPendingEmailInviteForManager,
    extendPendingEmailInvite: emails.extendPendingEmailInvite,
    updateEmailInviteRole: emails.updateEmailInviteRole,
    revokeEmailInvite: emails.revokeEmailInvite,
    readInviteForPreview: (verified) =>
      verified.kind === 'link'
        ? links.readLinkInviteForPreview(verified.id)
        : emails.readEmailInviteForPreview(verified.id),
    redeemInvite: ({ verified, callerId, callerEmail, confirmMismatch, now }) =>
      verified.kind === 'link'
        ? links.redeemLinkInvite({ id: verified.id, callerId, now })
        : emails.redeemEmailInvite({
            id: verified.id,
            callerId,
            callerEmail,
            confirmMismatch,
            now
          })
  }
}
