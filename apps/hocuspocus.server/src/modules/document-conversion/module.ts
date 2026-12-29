import type { Hono } from 'hono'
import type { Logger } from 'pino'

import type { PrismaClient } from '../../generated/prisma/client'
import type { ReadLiveSnapshot } from '../../lib/liveSnapshotClient'
import { createRouter } from './http/router'

export interface InitDeps {
  prisma: PrismaClient
  logger: Logger
  /**
   * Origin the media route answers on. Without one, imported images are dropped
   * and DOCX export embeds none, since it is also the export fetch allowlist.
   */
  mediaPublicBaseUrl: string | null
  /** A `Cookie` header that lets DOCX export load a Private document's media as `uid`. */
  mediaCookieFor: (uid: string) => string | null
  /** Reads live WS room bytes when loaded; export falls back to Postgres when omitted or `null`. */
  readLiveSnapshot?: ReadLiveSnapshot
}

export interface InitResult {
  router: Hono
}

export const init = (deps: InitDeps): InitResult => ({ router: createRouter(deps) })
