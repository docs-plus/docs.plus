import type { AiAppProvenanceLabel } from '@docs.plus/app-trust'
import type { CallToolResult } from '@modelcontextprotocol/server'
import { z } from 'zod'

import {
  loadCallerDocumentGrant,
  needsAgentGrantLookup,
  resolveAgentDocumentAccess
} from '../../../lib/documentAccess'
import { notFoundText } from '../domain/formatText'
import { findDocumentBySlug } from '../infra/documentStore'
import type { Caller, RefusalOutcome, ServerFactoryDeps, ToolContext, ToolOutcome } from '../types'

export { notFoundText }

// A result that carries text people wrote passes no structuredContent: some hosts then show
// the model only structuredContent, so the text and its data frame would never reach it.
export const reply = (
  text: string,
  structuredContent?: Record<string, unknown>
): CallToolResult => ({
  content: [{ type: 'text', text }],
  ...(structuredContent ? { structuredContent } : {})
})

export const toolError = (text: string): CallToolResult => ({
  content: [{ type: 'text', text }],
  isError: true
})

// A refusal the agent can act on. `run` turns it into a tool error and records `outcome`
// without writing a duplicate `error`-level log line (the underlying fault logs once).
class ToolRefusal extends Error {
  readonly outcome: RefusalOutcome

  constructor(text: string, outcome: RefusalOutcome = 'tool-error') {
    super(text)
    this.outcome = outcome
  }
}

export const refuse = (text: string, outcome: RefusalOutcome = 'tool-error'): never => {
  throw new ToolRefusal(text, outcome)
}

// Maintainer ruling 2026-09-23. Text an agent reads could steer it to leak data.
// So a connected app writes and posts only in the caller's own documents.
const notOwnerText = (slug: string) =>
  `slug: "${slug}" belongs to another person. A connected app can write and post only in documents you own. Make this change in docs.plus yourself.`

const openDocumentText = (slug: string) =>
  `slug: "${slug}" has no owner. A connected app can write and post only in documents you own. Make a copy in docs.plus, or make this change there.`

const aiDisabledText = (slug: string) =>
  `slug: "${slug}" blocks connected AI apps. The document owner disabled AI access for this document.`

const aiReadOnlyText = (slug: string) =>
  `slug: "${slug}" is read-only for connected AI apps. Make this change in docs.plus yourself.`

const notCollaboratorEditorText = (slug: string) =>
  `slug: "${slug}" allows AI edits only from the owner or collaborators with Full access or Can edit.`

export const slugField = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .describe('The document slug, as in its URL')
export const sectionIdField = z.string().trim().min(1).max(64)

export const createToolContext = (
  deps: ServerFactoryDeps,
  caller: Caller,
  requestId?: string
): ToolContext => {
  let viaAppPromise: Promise<AiAppProvenanceLabel> | null = null

  return {
    caller,
    requestId,

    resolveViaApp: () => {
      if (!viaAppPromise) {
        viaAppPromise = deps.resolveAppLabel
          ? deps.resolveAppLabel(caller.clientId).catch((err): AiAppProvenanceLabel => {
              deps.logger.warn(
                { err, clientId: caller.clientId, ...(requestId ? { requestId } : {}) },
                'Failed to resolve MCP app label; falling back to AI'
              )
              return 'AI'
            })
          : Promise.resolve('AI')
      }
      return viaAppPromise
    },

    // Never log arguments: they carry private document text.
    run: (tool, handler) => async (args) => {
      const started = performance.now()
      let outcome: ToolOutcome = 'ok'
      try {
        const budget = await deps.budget(caller.sub)
        if (!budget.ok) {
          outcome = 'rate-limited'
          return toolError(
            `Too many docs.plus tool calls. Wait ${budget.retryAfter} seconds, then retry.`
          )
        }
        const result = await handler(args)
        if (result.isError) outcome = 'tool-error'
        return result
      } catch (err) {
        if (err instanceof ToolRefusal) {
          outcome = err.outcome
          return toolError(err.message)
        }
        outcome = 'error'
        deps.logger.error({ err, tool, ...(requestId ? { requestId } : {}) }, 'MCP tool failed')
        return toolError('docs.plus failed to run this tool. Retry in a moment.')
      } finally {
        deps.logger.info(
          {
            tool,
            sub: caller.sub,
            clientId: caller.clientId,
            outcome,
            durationMs: Math.round(performance.now() - started),
            ...(requestId ? { requestId } : {})
          },
          'MCP tool call'
        )
        deps.usage({ tool, outcome, clientId: caller.clientId, sub: caller.sub })
      }
    },

    openDocument: async (slug, need) => {
      const doc = await findDocumentBySlug(deps.prisma, slug)
      if (!doc) return refuse(notFoundText(slug))
      const accessCaller = { userId: caller.sub, isAnonymous: caller.isAnonymous }
      const grantLookup = needsAgentGrantLookup(doc, accessCaller, need)
        ? await loadCallerDocumentGrant(deps.prisma, doc.documentId, accessCaller, doc.ownerId)
        : { ok: true as const, grant: null }
      const resolution = resolveAgentDocumentAccess(
        doc,
        accessCaller,
        need,
        grantLookup.ok ? grantLookup.grant : null,
        { grantLookupFailed: !grantLookup.ok }
      )
      switch (resolution.status) {
        case 'allow':
          return doc
        case 'not-found':
          return refuse(notFoundText(slug))
        case 'unavailable':
          deps.logger.error(
            {
              ...(!grantLookup.ok && grantLookup.error ? { err: grantLookup.error } : {}),
              documentId: doc.documentId,
              ...(requestId ? { requestId } : {})
            },
            'MCP document access check unavailable'
          )
          return refuse(
            'docs.plus could not check access to this document right now. Retry in a moment.',
            'error'
          )
        case 'ai-disabled':
          return refuse(aiDisabledText(slug))
        case 'ai-read-only':
          return refuse(aiReadOnlyText(slug))
        case 'open-document':
          return refuse(openDocumentText(slug))
        case 'owner-only':
          return refuse(notOwnerText(slug))
        case 'collaborator-edit-required':
          return refuse(notCollaboratorEditorText(slug))
        default: {
          const unhandled: never = resolution
          return unhandled
        }
      }
    },

    loadContent: async (doc) => {
      const read = await deps.content.read(doc.documentId, requestId)
      if (read.status === 'ok') return read.content
      if (read.status === 'not-found') return refuse(notFoundText(doc.slug))
      return refuse('docs.plus could not read the document right now. Retry in a moment.', 'error')
    }
  }
}
