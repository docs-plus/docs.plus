import { createMcpHandler, type McpServerFactory } from '@modelcontextprotocol/server'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { Logger } from 'pino'

import { fail } from '../../../http/envelope'
import {
  type BearerCheck,
  createAuthenticate,
  createMetadataHandler,
  createOriginGate,
  createTransportHandler,
  type EndpointDeps,
  MCP_METHODS,
  MCP_MOUNT_PATH,
  RESOURCE_METADATA_PATH
} from './controller'
import { logTransportError } from './serverFactory'

// A tool's Markdown is capped at 64 KiB chars; UTF-8 and JSON escaping stay well
// inside 1 MiB. Without a cap, Bun buffers up to its 128 MiB default.
const MAX_MCP_BODY_BYTES = 1024 * 1024

export interface RouterDeps extends EndpointDeps {
  factory: McpServerFactory
  checkBearer: BearerCheck
  logger: Logger
}

export const createRouter = (deps: RouterDeps): { router: Hono; close: () => Promise<void> } => {
  const router = new Hono()
  // Built per init, not per module: the handler holds no transport, and the
  // factory builds a fresh server and transport for every request.
  const handler = createMcpHandler(deps.factory, {
    maxSubscriptions: 0,
    maxRequestBodySize: MAX_MCP_BODY_BYTES,
    onerror: (err) => logTransportError(deps.logger, err)
  })

  router.get(RESOURCE_METADATA_PATH, createMetadataHandler(deps))
  router.on(
    MCP_METHODS,
    '/',
    createOriginGate(deps),
    bodyLimit({
      maxSize: MAX_MCP_BODY_BYTES,
      onError: (c) => fail(c, 413, 'PAYLOAD_TOO_LARGE', 'Request body is too large')
    }),
    createTransportHandler(createAuthenticate(deps.publicBaseUrl, deps.checkBearer), handler)
  )
  return { router, close: () => handler.close() }
}

/** Mounted at `RESOURCE_METADATA_PATH`: the two RFC 9728 URLs a client may probe instead of the 401 header. */
export const createWellKnownRouter = (deps: EndpointDeps): Hono => {
  const router = new Hono()
  const metadata = createMetadataHandler(deps)
  router.get('/', metadata)
  router.get(MCP_MOUNT_PATH, metadata)
  return router
}
