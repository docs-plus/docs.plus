import { config } from '../../config/env'
import { createDocumentSharingOperations } from './domain/sharingOperations'
import { createRouter } from './http/router'
import { createFailClosedInviteRateLimiter } from './infra/inviteRateLimit'
import { createPrismaSharingStore, sharingTransitionEffects } from './infra/prismaSharingStore'
import { resolveSharingDirectoryPort } from './infra/sharingDirectory'
import type { DocumentSharingOperations, InitDeps, InitResult } from './types'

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

  const directory = resolveSharingDirectoryPort(deps.directory)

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
