import { SEMANTIC_DOC_COLORS } from '@docs.plus/doc-diff/semanticColors'
import type { McpServerFactory } from '@modelcontextprotocol/server'
import { McpServer } from '@modelcontextprotocol/server'
import type { Logger } from 'pino'

import { registerChatTools } from '../tools/chatTools'
import { registerDocumentTools } from '../tools/documentTools'
import { createToolContext } from '../tools/toolContext'
import type { ServerFactoryDeps } from '../types'
import { callerFrom, requestIdFrom } from './controller'

const MAX_TRANSPORT_ERROR_CHARS = 200

/**
 * Logs an MCP SDK transport error without leaking JSON-RPC bodies.
 * Cuts `err.message` at `{` or 200 chars and never logs `err` whole.
 */
export const logTransportError = (logger: Logger, err: unknown, requestId?: string): void => {
  const errName = err instanceof Error ? err.name : 'Error'
  const raw = err instanceof Error ? err.message : String(err)
  const brace = raw.indexOf('{')
  const cutAt =
    brace === -1 ? MAX_TRANSPORT_ERROR_CHARS : Math.min(brace, MAX_TRANSPORT_ERROR_CHARS)
  const errMessage = raw.slice(0, cutAt).trimEnd()
  logger.warn({ errName, errMessage, ...(requestId ? { requestId } : {}) }, 'MCP transport error')
}

// Without it, claude.ai and ChatGPT fell back to a browser, whose session is not the
// person's, so a document made there had another owner.
const INSTRUCTIONS = `These tools find, read, create and edit the person's docs.plus documents and their chat, signed in as this person. A browser session is not signed in as them, so a document made there is not theirs. To start a new document, call create_document; the person owns what it makes. To change one, read the section with read_document first, then edit only what must change: replace_text for words inside a paragraph, edit_blocks to insert, replace or remove whole blocks at a numbered position, move_block to move one block, and rewrite_section to write a whole section body again while it keeps its media. For inline emphasis, use ==text==, <mark data-color="<hue>">text</mark>, <span data-text-color="<hue>">text</span> (${SEMANTIC_DOC_COLORS.join(', ')}), <sup>text</sup>, and <sub>text</sub> sparingly for emphasis or status. When a flow, a sequence, a structure, a plan or a timeline is clearer as a picture, add a diagram. Write it as a \`\`\`mermaid fenced code block in the Markdown, and the pad draws it. Before the write, docs.plus refuses a diagram that does not parse or is too large, and gives the reason.`

/** One fresh server per request, as `createMcpHandler` requires. */
export const createServerFactory =
  (deps: ServerFactoryDeps): McpServerFactory =>
  ({ authInfo }) => {
    const requestId = requestIdFrom(authInfo)
    const context = createToolContext(deps, callerFrom(authInfo), requestId)
    const server = new McpServer(
      {
        name: 'docs.plus',
        title: 'docs.plus',
        version: deps.version,
        websiteUrl: deps.appUrl,
        description: 'Find, read, create and edit your docs.plus documents and their chat.',
        // The transparent PWA icon, so the mark sits on any ground. Built from appUrl for self-hosts.
        icons: [
          {
            src: `${deps.appUrl}/icons/icon-192x192.png`,
            mimeType: 'image/png',
            sizes: ['192x192']
          }
        ]
      },
      // The tool set never changes. The SDK default (true) invites a
      // subscriptions/listen stream that would never carry a message.
      { instructions: INSTRUCTIONS, capabilities: { tools: { listChanged: false } } }
    )
    server.server.onerror = (err) => logTransportError(deps.logger, err, requestId)
    registerDocumentTools(server, deps, context)
    registerChatTools(server, deps, context)
    return server
  }
