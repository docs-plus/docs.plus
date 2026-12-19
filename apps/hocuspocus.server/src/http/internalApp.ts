import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { requestId } from 'hono/request-id'
import type { Logger } from 'pino'

import { captureUnknown } from '../lib/instrument'
import { fail } from './envelope'

export interface BaseInternalAppDeps {
  logger?: Logger
  errorLabel?: string
}

/**
 * Shared Hono shell for WS-process internal endpoints: adopts forwarded `X-Request-Id`,
 * enforces the house 404 envelope, and converts unhandled throws into structured 500s
 * while passing `HTTPException` 4xx responses (such as malformed JSON) through intact.
 */
export const createBaseInternalApp = (deps: BaseInternalAppDeps = {}): Hono => {
  const app = new Hono()
  app.use('*', requestId())
  app.notFound((c) => fail(c, 404, 'NOT_FOUND', 'Not found'))

  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse()
    const reqId = c.get('requestId') as string | undefined
    deps.logger?.error(
      { err, requestId: reqId, path: c.req.path },
      deps.errorLabel ?? 'Internal endpoint threw'
    )
    captureUnknown(err, { extra: { requestId: reqId, path: c.req.path } })
    return fail(c, 500, 'INTERNAL_SERVER_ERROR', 'Internal server error')
  })

  return app
}
