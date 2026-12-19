import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import type { Logger } from 'pino'

import type { PrismaClient } from '../../../generated/prisma/client'
import { houseEnvelopeHook } from '../../../http/envelope'
import type { VerifyServiceRole } from '../../../http/serviceRole'
import { requireServiceRole } from '../../../http/serviceRole'
import type { LoadMaskedAiAuthorIds } from '../../../lib/aiProvenanceMask'
import type { GetOwnerProfiles } from '../../../lib/profiles'
import type { WsVersionsClient } from '../infra/wsVersionsClient'
import {
  createCheckpointHandler,
  createDeleteVersionHandler,
  createDiffHandler,
  createGetVersionHandler,
  createListVersionsHandler,
  createRestoreHandler,
  versionBodyLimit
} from './controller'
import {
  checkpointBodySchema,
  contentQuerySchema,
  diffQuerySchema,
  documentIdParamSchema,
  listQuerySchema,
  versionParamSchema
} from './schema'

export interface RouterDeps {
  prisma: PrismaClient
  logger: Logger
  verifyServiceRole: VerifyServiceRole
  getOwnerProfiles: GetOwnerProfiles
  loadMaskedAiAuthorIds?: LoadMaskedAiAuthorIds
  wsVersions: WsVersionsClient
}

/**
 * Version routes are two segments or more, so they can never shadow the legacy
 * `/:docName` read. Auth is per-route rather than a `use` prefix: an unmatched
 * wildcard here would gate the routers mounted beside this one.
 */
export const createRouter = (deps: RouterDeps): Hono => {
  const router = new Hono()
  const auth = requireServiceRole(deps.verifyServiceRole)
  const listPath = '/:documentId/versions'
  const versionPath = '/:documentId/versions/:version'
  const diffPath = '/:documentId/versions/:version/diff'
  const restorePath = '/:documentId/versions/:version/restore'

  router.get(
    listPath,
    auth,
    zValidator('param', documentIdParamSchema, houseEnvelopeHook),
    zValidator('query', listQuerySchema, houseEnvelopeHook),
    createListVersionsHandler({
      prisma: deps.prisma,
      logger: deps.logger,
      getOwnerProfiles: deps.getOwnerProfiles,
      loadMaskedAiAuthorIds: deps.loadMaskedAiAuthorIds
    })
  )

  router.post(
    listPath,
    auth,
    versionBodyLimit(),
    zValidator('param', documentIdParamSchema, houseEnvelopeHook),
    zValidator('json', checkpointBodySchema, houseEnvelopeHook),
    createCheckpointHandler({ prisma: deps.prisma, wsVersions: deps.wsVersions })
  )

  router.get(
    versionPath,
    auth,
    zValidator('param', versionParamSchema, houseEnvelopeHook),
    zValidator('query', contentQuerySchema, houseEnvelopeHook),
    createGetVersionHandler({ prisma: deps.prisma, logger: deps.logger })
  )

  router.get(
    diffPath,
    auth,
    zValidator('param', versionParamSchema, houseEnvelopeHook),
    zValidator('query', diffQuerySchema, houseEnvelopeHook),
    createDiffHandler({
      prisma: deps.prisma,
      logger: deps.logger,
      getOwnerProfiles: deps.getOwnerProfiles
    })
  )

  router.delete(
    versionPath,
    auth,
    zValidator('param', versionParamSchema, houseEnvelopeHook),
    createDeleteVersionHandler({ prisma: deps.prisma })
  )

  router.post(
    restorePath,
    auth,
    versionBodyLimit(),
    zValidator('param', versionParamSchema, houseEnvelopeHook),
    createRestoreHandler({ prisma: deps.prisma, wsVersions: deps.wsVersions })
  )

  return router
}
