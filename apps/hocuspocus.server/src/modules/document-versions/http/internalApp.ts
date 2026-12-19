import type { Hocuspocus } from '@hocuspocus/server'
import { zValidator } from '@hono/zod-validator'
import type { Hono } from 'hono'
import type { Logger } from 'pino'

import { houseEnvelopeHook } from '../../../http/envelope'
import { createBaseInternalApp } from '../../../http/internalApp'
import { requireServiceRole } from '../../../http/serviceRole'
import type { VerifyServiceRole, VersionOps } from '../types'
import {
  createInternalCheckpointHandler,
  createInternalRestoreHandler,
  versionBodyLimit
} from './controller'
import { checkpointBodySchema, documentIdParamSchema, versionParamSchema } from './schema'

export interface InternalAppDeps {
  verifyServiceRole: VerifyServiceRole
  ops: VersionOps
  hocuspocus?: Hocuspocus
  logger: Logger
}

/**
 * The WS process's internal version endpoints — POST only, because the reads
 * and the delete are plain Prisma and REST already holds the client. Never
 * Traefik-routed; `requestId()` adopts the caller's forwarded id across the hop.
 */
export const createInternalApp = (deps: InternalAppDeps): Hono => {
  const app = createBaseInternalApp({
    logger: deps.logger,
    errorLabel: 'Internal version op threw'
  })
  const auth = requireServiceRole(deps.verifyServiceRole)
  const checkpointPath = '/internal/documents/:documentId/versions'
  const restorePath = '/internal/documents/:documentId/versions/:version/restore'

  app.post(
    checkpointPath,
    auth,
    versionBodyLimit(),
    zValidator('param', documentIdParamSchema, houseEnvelopeHook),
    zValidator('json', checkpointBodySchema, houseEnvelopeHook),
    createInternalCheckpointHandler(deps.ops, deps.hocuspocus)
  )

  app.post(
    restorePath,
    auth,
    versionBodyLimit(),
    zValidator('param', versionParamSchema, houseEnvelopeHook),
    createInternalRestoreHandler(deps.ops, deps.hocuspocus)
  )

  return app
}
