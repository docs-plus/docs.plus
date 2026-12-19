import type { Hocuspocus } from '@hocuspocus/server'
import { zValidator } from '@hono/zod-validator'
import type { Hono } from 'hono'
import type { Logger } from 'pino'
import * as Y from 'yjs'
import { z } from 'zod'

import { houseEnvelopeHook, ok } from '../http/envelope'
import { createBaseInternalApp } from '../http/internalApp'
import type { VerifyServiceRole } from '../http/serviceRole'
import { requireServiceRole } from '../http/serviceRole'

export const LIVE_SNAPSHOT_PATH = '/internal/documents/:documentId/snapshot/live'

const liveSnapshotParamSchema = z.object({
  documentId: z.string().trim().min(1).max(128)
})

export interface LiveSnapshotAppDeps {
  hocuspocus: Hocuspocus
  verifyServiceRole: VerifyServiceRole
  logger: Logger
}

/**
 * Serves raw Yjs snapshots for loaded rooms on the WS internal HTTP port.
 * Returns `{ snapshotBase64: null }` when the room is cold, loading, or still a draft.
 */
export const createLiveSnapshotApp = (deps: LiveSnapshotAppDeps): Hono => {
  const app = createBaseInternalApp({
    logger: deps.logger,
    errorLabel: 'Internal live snapshot threw'
  })

  app.use(LIVE_SNAPSHOT_PATH, requireServiceRole(deps.verifyServiceRole))

  // POST matches the internal hop client; this route only reads live room bytes.
  app.post(
    LIVE_SNAPSHOT_PATH,
    zValidator('param', liveSnapshotParamSchema, houseEnvelopeHook),
    (c) => {
      const { documentId } = c.req.valid('param')
      const room = deps.hocuspocus.documents.get(documentId)
      if (!room || room.isLoading || Boolean(room.getMap('metadata').get('isDraft'))) {
        return ok(c, { snapshotBase64: null })
      }
      const bytes = Y.encodeStateAsUpdate(room)
      return ok(c, { snapshotBase64: Buffer.from(bytes).toString('base64') })
    }
  )

  return app
}
