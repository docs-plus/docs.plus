import { config } from '../../config/env'
import { createDocumentSharingOperations } from './domain/sharingOperations'
import { createRouter } from './http/router'
import { createFailClosedInviteRateLimiter } from './infra/inviteRateLimit'
import { createPrismaAccessRequestStore } from './infra/prismaAccessRequestStore'
import { createPrismaAccessStore, sharingTransitionEffects } from './infra/prismaAccessStore'
import { createPrismaEmailInviteStore } from './infra/prismaEmailInviteStore'
import { createPrismaInviteLinkStore } from './infra/prismaInviteLinkStore'
import { createPrismaOwnershipTransferStore } from './infra/prismaOwnershipTransferStore'
import { resolveSharingDirectoryPort } from './infra/sharingDirectory'
import type { DocumentSharingOperations, InitDeps, InitResult, SharingStorePort } from './types'

const createPrismaSharingStore = (deps: {
  prisma: NonNullable<InitDeps['prisma']>
  effects: ReturnType<typeof sharingTransitionEffects>
}): SharingStorePort => {
  const { readLinkInviteForPreview, redeemLinkInvite, ...linkStore } =
    createPrismaInviteLinkStore(deps)
  const { readEmailInviteForPreview, redeemEmailInvite, ...emailStore } =
    createPrismaEmailInviteStore(deps)
  const requestStore = createPrismaAccessRequestStore(deps)
  const { readTransferForPreview, redeemTransferById, ...transferStore } =
    createPrismaOwnershipTransferStore(deps)

  return {
    ...createPrismaAccessStore(deps),
    ...linkStore,
    ...emailStore,
    ...requestStore,
    ...transferStore,
    readInviteForPreview: (verified) => {
      if (verified.kind === 'link') return readLinkInviteForPreview(verified.id)
      if (verified.kind === 'email') return readEmailInviteForPreview(verified.id)
      return readTransferForPreview(verified.id)
    },
    redeemInvite: ({ verified, callerId, callerEmail, confirmMismatch, now }) => {
      if (verified.kind === 'link') {
        return redeemLinkInvite({ id: verified.id, callerId, now })
      }
      if (verified.kind === 'email') {
        return redeemEmailInvite({
          id: verified.id,
          callerId,
          callerEmail,
          confirmMismatch,
          now
        })
      }
      return redeemTransferById({ id: verified.id, callerId, callerEmail, now })
    }
  }
}

export const buildDocumentSharingOperations = (deps: InitDeps): DocumentSharingOperations => {
  if (deps.operations) return deps.operations

  let store = deps.store
  if (!store) {
    if (!deps.prisma) {
      throw new Error('documentSharing.init requires prisma, store, or operations')
    }
    store = createPrismaSharingStore({
      prisma: deps.prisma,
      effects: sharingTransitionEffects(deps)
    })
  }

  const directory = resolveSharingDirectoryPort({
    ...deps.directory,
    ...(deps.stampMembersLeft && !deps.directory?.stampChatBanMembersLeft
      ? { stampChatBanMembersLeft: deps.stampMembersLeft }
      : {})
  })

  return createDocumentSharingOperations({
    store,
    directory,
    consumeRateLimit: deps.consumeRateLimit ?? createFailClosedInviteRateLimiter(deps.redis),
    logger: deps.logger,
    inviteLinkSecret: deps.inviteLinkSecret,
    appUrl: deps.appUrl ?? 'https://docs.plus',
    supabaseUrl: deps.supabaseUrl !== undefined ? deps.supabaseUrl : config.supabase.url,
    now: deps.now
  })
}

export const init = (deps: InitDeps): InitResult => ({
  router: createRouter({
    operations: buildDocumentSharingOperations(deps),
    logger: deps.logger,
    requireUser: deps.requireUser,
    optionalUser: deps.optionalUser
  })
})
