import type { CallToolResult, McpServer } from '@modelcontextprotocol/server'
import type { JSONContent } from '@tiptap/core'
import { z } from 'zod'

import { resolveGeneralAccess } from '../../../lib/documentAccess'
import { AppError } from '../../../lib/errors'
import { padLink } from '../../../lib/padLink'
import {
  findSection,
  headingLevel,
  REV_PATTERN,
  type Section,
  shallowHeadingDetail
} from '../../document-content/domain/sections'
import { findUniqueText, jsonTextRuns } from '../../document-content/domain/textRuns'
import type { WriteAccessMirror } from '../../document-content/infra/contentStore'
import {
  type CreateOutcome,
  MAX_CONTENT_DEPTH,
  MAX_CONTENT_NODES,
  type TiptapDocJson,
  type WsApplyOutcome
} from '../../document-content/types'
import { exceedsTreeCaps } from '../../document-conversion/domain/importGuards'
import { exportMarkdown } from '../../document-conversion/domain/markdownExport'
import {
  MarkdownTooDeepError,
  MAX_MARKDOWN_NESTING,
  parseMarkdown
} from '../../document-conversion/domain/markdownImport'
import { MAX_MARKDOWN_CHARS } from '../../document-conversion/types'
import { checkDiagrams, checkReplacedDiagram, DIAGRAM_KEYWORDS } from '../domain/checkDiagrams'
import { checkFragment } from '../domain/checkFragment'
import {
  capLines,
  formatChanges,
  frameDocumentText,
  frameTitleList,
  replaceLineBreaks,
  resolveChangesSince,
  sliceSafe
} from '../domain/formatText'
import { buildOutline, estimateSectionTokens } from '../domain/outline'
import { planRewrite } from '../domain/planRewrite'
import { hasMedia, redactMedia } from '../domain/redactMedia'
import { createOwnedDocument, listDocuments } from '../infra/documentStore'
import {
  type DocumentListing,
  type DocumentRecord,
  type FragmentProblem,
  MAX_READ_CHARS,
  type OutlineNode,
  type ServerFactoryDeps,
  type ToolContext,
  VERY_LONG_SECTION_CHARS
} from '../types'
import { notFoundText, refuse, reply, sectionIdField, slugField, toolError } from './toolContext'

const CONFLICT_TEXT =
  'The section changed since you read it. Call read_document or get_outline again, then retry with the new rev.'

// A read cannot see a write the worker has not saved yet, so reading at once
// and retrying would write twice.
const NOT_CONFIRMED_TEXT =
  'docs.plus could not confirm the write. It may still be saved. Wait about a minute, then call read_document before you retry.'

const UPSTREAM_UNAUTHORIZED_TEXT =
  'docs.plus could not save this write, and nothing was saved. Do not retry now. Tell the person, and try again later.'

const FRAGMENT_TEXT: Record<FragmentProblem, string> = {
  empty: 'markdown: it has no content. Give the text to write.',
  'missing-title':
    'markdown: this document is empty, so it must start with its title as one level-1 heading, like "# My title". Add it and retry.',
  'extra-title':
    'markdown: only the first heading may be level 1 (#), the title. Use ## or deeper after it.',
  'title-not-allowed': 'markdown: a level-1 heading (#) is the document title. Use ## or deeper.'
}

const refusedText = (detail: string, field = 'markdown'): string =>
  `${field}: docs.plus refused it (${detail}). Fix it and retry.`

const noHeadingText = (sectionId: string): string =>
  `section_id: no heading "${sectionId}". Call get_outline to list the ids.`

const formatAccessTag = (doc: DocumentListing): string => {
  const access = resolveGeneralAccess(doc)
  if (access === 'invite') return ', Invite only'
  if (access === 'comment') return ', Can comment'
  if (access === 'view') return ', Can view'
  return ''
}

const titleHeading = (title: string): Record<string, unknown> => ({
  type: 'heading',
  attrs: { level: 1 },
  content: [{ type: 'text', text: title }]
})

// Hosts read input schemas more reliably than server instructions, so the hint lives here too.
const DIAGRAM_HINT = `A \`\`\`mermaid fenced code block becomes a diagram in the pad. Start it with one of: ${DIAGRAM_KEYWORDS.join(', ')}. Every type but mindmap and kanban accepts accTitle: and accDescr: lines for screen readers.`

const PICTURE_HINT =
  'A picture keeps its size only when the line carries one: ![alt](url){width=830 height=467}. Without it the pad draws 320×240.'

const markdownField = z
  .string()
  .min(1)
  .max(MAX_MARKDOWN_CHARS)
  .describe(
    `Markdown to write. Use ## or deeper headings; # is the document title. ${DIAGRAM_HINT} ${PICTURE_HINT}`
  )

// The internal hop 400s any other shape, which would read as "unreachable".
const revField = z.string().trim().regex(REV_PATTERN).describe('From get_outline or read_document')

const createOutputSchema = z.object({
  slug: z.string(),
  title: z.string(),
  url: z.string(),
  version: z.number().int(),
  private: z.boolean()
})

const writeOutputSchema = z.object({
  slug: z.string(),
  version: z.number().int().nullable(),
  rev: z.string().nullable()
})

export interface DocumentToolOptions {
  writeAccessMirror?: WriteAccessMirror
}

const unescapeMarkdown = (text: string): string =>
  text.replace(/\\([\\`*_{}[\]()#+\-.!|~<>])/g, '$1')

const redactedMarkdown = (nodes: JSONContent[]): string =>
  exportMarkdown(redactMedia({ type: 'doc', content: nodes }) as TiptapDocJson)

/** The heading, then each body block as `[n]`, so an edit can name its position. */
const numberedSection = (nodes: JSONContent[], section: Section): string =>
  [
    redactedMarkdown([nodes[section.headingIndex]]),
    ...nodes
      .slice(section.start, section.end)
      .map((node, index) => `[${index + 1}] ${redactedMarkdown([node])}`)
  ].join('\n\n')

const MAX_FIND_LIMIT = 50

const renderOutline = (nodes: OutlineNode[], slug: string, appUrl: string, depth = 0): string[] =>
  nodes.flatMap((node) => {
    const urlPart = node.id
      ? `, url: ${padLink(slug, { kind: 'heading', headingId: node.id }, appUrl)}`
      : ''
    const longPart =
      node.bodyChars > VERY_LONG_SECTION_CHARS
        ? ` (very long: about ${estimateSectionTokens(node.bodyChars).toLocaleString('en-US')} tokens)`
        : ''
    return [
      `${'  '.repeat(depth)}- ${node.title || '(untitled)'} [section_id: ${node.id ?? 'none'}, level ${node.level}, rev: ${node.rev ?? 'none'}${urlPart}]${longPart}`,
      ...renderOutline(node.children, slug, appUrl, depth + 1)
    ]
  })

const parseFragment = async (markdown: string, intoEmpty = false): Promise<TiptapDocJson> => {
  let parsed: TiptapDocJson
  try {
    parsed = parseMarkdown(markdown)
  } catch (error) {
    if (error instanceof MarkdownTooDeepError) {
      return refuse(refusedText(`it nests deeper than ${MAX_MARKDOWN_NESTING} levels`))
    }
    throw error
  }
  const cap = exceedsTreeCaps(parsed)
  if (cap === 'TOO_MANY_NODES') {
    return refuse(refusedText(`it holds more than ${MAX_CONTENT_NODES} nodes`))
  }
  if (cap === 'TOO_DEEP') {
    return refuse(refusedText(`it nests deeper than ${MAX_CONTENT_DEPTH} levels`))
  }
  const problem = checkFragment(parsed.content, intoEmpty)
  if (problem) return refuse(FRAGMENT_TEXT[problem])
  const diagram = await checkDiagrams(parsed.content)
  return diagram ? refuse(`markdown: ${diagram} Fix it and retry.`) : parsed
}

// A block edit renumbers the blocks after it. A fresh rev would let an agent
// reuse its old numbers and remove the wrong block, so it must read again.
const REREAD_TEXT =
  ' Block numbers after the edit changed. Call read_document with section_id before the next edit.'

const refuseShallowHeading = (nodes: readonly JSONContent[], section: Section): void => {
  if (
    nodes.some((node) => {
      const level = headingLevel(node)
      return level !== null && (section.minHeadingLevel > 6 || level < section.minHeadingLevel)
    })
  ) {
    refuse(refusedText(shallowHeadingDetail(section.minHeadingLevel)))
  }
}

const writeResult = (
  outcome: WsApplyOutcome,
  doc: DocumentRecord,
  done: string,
  { field = 'markdown', reread = false }: { field?: string; reread?: boolean } = {}
): CallToolResult => {
  switch (outcome.status) {
    case 'applied': {
      const rev = outcome.rev ?? null
      const next = reread ? REREAD_TEXT : rev ? ` The section's rev is now ${rev}.` : ''
      return reply(
        `${done} "${doc.slug}"${outcome.version ? ` (version ${outcome.version})` : ''}.${next}`,
        { slug: doc.slug, version: outcome.version ?? null, rev }
      )
    }
    case 'conflict':
      return toolError(CONFLICT_TEXT)
    case 'invalid-content':
      return toolError(refusedText(outcome.detail, field))
    case 'not-found':
      return toolError(notFoundText(doc.slug))
    case 'busy':
      return toolError('Another write to this document is running. Retry in a few seconds.')
    case 'rejected':
      return refuse(
        'docs.plus refused this request, so nothing was saved. Retry in a minute.',
        'error'
      )
    case 'open-failed':
      return refuse(
        'docs.plus could not open the document, so nothing was saved. Retry in a moment.',
        'error'
      )
    case 'persist-failed':
    case 'not-confirmed':
    case 'unreachable':
      return refuse(NOT_CONFIRMED_TEXT, 'error')
    case 'upstream-unauthorized':
      return refuse(UPSTREAM_UNAUTHORIZED_TEXT, 'error')
    default: {
      const unhandled: never = outcome
      return unhandled
    }
  }
}

export const registerDocumentTools = (
  server: McpServer,
  deps: ServerFactoryDeps,
  { caller, requestId, run, openDocument, loadContent }: ToolContext,
  options?: DocumentToolOptions
): void => {
  // Checked before the write too: a refusal inside the applier has already
  // loaded a cold collab room, and its unload stores an unnamed version row.
  const openWritableSection = async (slug: string, sectionId: string, rev: string) => {
    const doc = await openDocument(slug, 'write')
    const nodes = (await loadContent(doc)).content ?? []
    const section = findSection({ type: 'doc', content: nodes }, sectionId)
    if (!section) return refuse(noHeadingText(sectionId))
    if (section.rev !== rev) return refuse(CONFLICT_TEXT)
    return { doc, section, body: nodes.slice(section.start, section.end) }
  }

  const actor = { sub: caller.sub, email: caller.email }

  server.registerTool(
    'find_documents',
    {
      title: 'Find documents',
      description:
        'List documents you own or that were shared with you, or search public documents by title. Returns each slug for the other tools.',
      inputSchema: z.object({
        query: z.string().trim().max(200).optional().describe('Text to match in the title'),
        scope: z
          .enum(['mine', 'public'])
          .default('mine')
          .describe(
            'mine: documents you own or that were shared with you. public: anyone’s public documents; needs a query.'
          ),
        limit: z.number().int().min(1).max(MAX_FIND_LIMIT).default(20)
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    },
    run('find_documents', async ({ query, scope, limit }) => {
      if (scope === 'public' && !query)
        return toolError('query: give a title to search public documents.')
      const rows = await listDocuments(deps.prisma, {
        scope,
        callerId: caller.sub,
        isAnonymous: caller.isAnonymous,
        query,
        limit: limit + 1
      })
      const hasMore = rows.length > limit
      const documents = hasMore ? rows.slice(0, limit) : rows
      if (documents.length === 0) return reply('No documents matched.')
      const lines = documents.map((doc) => {
        const ownerLabel =
          doc.ownerId === caller.sub
            ? 'yours'
            : scope === 'mine'
              ? 'shared with you'
              : 'another person’s'
        return `- ${doc.slug}: ${(doc.title && replaceLineBreaks(doc.title, ' ')) || '(untitled)'} (${ownerLabel}, updated ${doc.updatedAt.toISOString()}${formatAccessTag(doc)})`
      })
      const note = hasMore
        ? limit >= MAX_FIND_LIMIT
          ? '\n\n[More documents exist. Narrow with query.]'
          : `\n\n[More documents exist. Narrow with query, or raise limit up to ${MAX_FIND_LIMIT}.]`
        : ''
      return reply(`${frameTitleList(lines.join('\n'))}${note}`)
    })
  )

  server.registerTool(
    'create_document',
    {
      title: 'Create document',
      description:
        'Create a new docs.plus document that you own. Returns its slug for the other tools, and its link. The title becomes its # heading, and markdown, if given, follows it. In markdown, a line with only a video, audio or embed URL becomes a player. Markdown image syntax becomes a picture. A new document is public by default: other people can find it, open it and edit it. Set private to true to make it Invite only, so only you can open it. Each call makes a new document, so after an unclear failure call find_documents before you retry.',
      inputSchema: z.object({
        title: z.string().trim().min(1).max(200).describe('The document title'),
        markdown: markdownField.optional(),
        private: z
          .boolean()
          .default(false)
          .describe(
            'When true, the document starts Invite only so only you can open it. Default false makes it public.'
          )
      }),
      outputSchema: createOutputSchema,
      // Documents are public by default, so a write publishes: openWorldHint in OpenAI's sense.
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true
      }
    },
    run('create_document', async ({ title, markdown, private: isPrivate }) => {
      if (caller.isAnonymous)
        return toolError('Sign in with a docs.plus account to create a document.')
      const name = replaceLineBreaks(title, ' ')
      const fragment = markdown ? await parseFragment(markdown) : null
      let outcome: CreateOutcome
      try {
        outcome = await createOwnedDocument(deps.prisma, {
          title: name,
          content: { type: 'doc', content: [titleHeading(name), ...(fragment?.content ?? [])] },
          actor,
          isPrivate,
          writeAccessMirror: options?.writeAccessMirror
        })
      } catch (error) {
        if (isPrivate && error instanceof AppError && error.statusCode === 503) {
          return refuse(
            'docs.plus could not save Invite only access, so no document was created. Retry in a moment.',
            'error'
          )
        }
        throw error
      }
      if (outcome.status === 'invalid-content') return toolError(refusedText(outcome.detail))
      const { slug } = outcome.document
      const url = padLink(slug, { kind: 'document' }, deps.appUrl)
      return reply(`Created "${slug}" (${isPrivate ? 'Invite only' : 'public'}): ${url}`, {
        slug,
        title: name,
        url,
        version: 1,
        private: isPrivate
      })
    })
  )

  server.registerTool(
    'get_outline',
    {
      title: 'Get TOC',
      description:
        'The TOC (heading tree) of a document. Each heading has a section_id, rev, and url for read_document, the edit tools, and links.',
      inputSchema: z.object({ slug: slugField }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    },
    run('get_outline', async ({ slug }) => {
      const doc = await openDocument(slug, 'read')
      const outline = buildOutline(await loadContent(doc))
      const lines = renderOutline(outline, doc.slug, deps.appUrl)
      const capped = capLines(lines, MAX_READ_CHARS)
      const text =
        capped.lines.length > 0 ? capped.lines.join('\n') : 'The document has no headings.'
      const note = capped.truncated
        ? `\n\n[Truncated: showing ${capped.kept} of ${capped.total} headings.]`
        : ''
      return reply(`${frameDocumentText(doc.slug, doc.ownerId === caller.sub, text)}${note}`)
    })
  )

  server.registerTool(
    'read_document',
    {
      title: 'Read document',
      description:
        'A document as Markdown with its url, or one section: its heading and blocks up to the next heading, with its rev and url. In a section read, each block is numbered [1], [2] and so on, for edit_blocks, move_block and rewrite_section. Images show as [image] or [image: <alt>], uploads as [upload in progress], and embeds as [<type>]. A file link keeps its name followed by [file]. That [file] marker is only in read output, not in the stored text for replace_text.',
      inputSchema: z.object({
        slug: slugField,
        section_id: sectionIdField.optional().describe('From get_outline'),
        max_chars: z.number().int().min(1).max(MAX_READ_CHARS).optional()
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    },
    run('read_document', async ({ slug, section_id: sectionId, max_chars: maxChars }) => {
      const doc = await openDocument(slug, 'read')
      const source = await loadContent(doc)
      let rev: string | null = null
      let markdown: string
      if (sectionId) {
        const section = findSection(source, sectionId)
        if (!section) return toolError(noHeadingText(sectionId))
        rev = section.rev
        markdown = numberedSection(source.content ?? [], section)
      } else {
        markdown = exportMarkdown(redactMedia(source) as TiptapDocJson)
      }
      const url = sectionId
        ? padLink(doc.slug, { kind: 'heading', headingId: sectionId }, deps.appUrl)
        : padLink(doc.slug, { kind: 'document' }, deps.appUrl)
      const cap = maxChars ?? MAX_READ_CHARS
      const truncated = markdown.length > cap
      // The note is docs.plus's own guidance, so it sits outside the data frame.
      let note = ''
      if (truncated) {
        if (sectionId) {
          const veryLong =
            markdown.length > VERY_LONG_SECTION_CHARS
              ? ' This section is very long. Tell the person that only the first part was read.'
              : ''
          note =
            cap < MAX_READ_CHARS
              ? `\n\n[Truncated: showing ${cap} of ${markdown.length} characters. Call again with a larger max_chars, up to ${MAX_READ_CHARS}.${veryLong}]`
              : `\n\n[Truncated: showing ${MAX_READ_CHARS} of ${markdown.length} characters. This section alone is longer than ${MAX_READ_CHARS}.${veryLong}]`
        } else {
          note = `\n\n[Truncated: showing ${cap} of ${markdown.length} characters. Call get_outline, then read one section at a time with section_id.]`
        }
      }
      const header = sectionId
        ? `section_id: ${sectionId}\nrev: ${rev}\nurl: ${url}\n\n`
        : `url: ${url}\n\n`
      const owned = doc.ownerId === caller.sub
      const framed = frameDocumentText(doc.slug, owned, sliceSafe(markdown, cap))
      return reply(`${header}${framed}${note}`)
    })
  )

  server.registerTool(
    'get_changes',
    {
      title: 'Get changes',
      description:
        'What changed in a document since you last left it, or since an ISO 8601 time, up to the last save. Lists each changed section with its status, word counts, a short excerpt, and a link. Never moves your Last left time.',
      inputSchema: z.object({
        slug: slugField,
        since: z.iso
          .datetime({ offset: true })
          .optional()
          .describe(
            'ISO 8601 timestamp with offset, such as 2026-10-01T00:00:00Z. Omit to use your Last left time.'
          )
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    },
    run('get_changes', async ({ slug, since: explicitSince }) => {
      // Access check runs before Last-left lookup or compute so Private docs cannot be probed.
      const doc = await openDocument(slug, 'read')
      let lastLeft: Date | null = null
      if (explicitSince === undefined) {
        if (!deps.chat) {
          return toolError(
            'since: no Last left time is available on this server. Pass an ISO 8601 since timestamp, such as 2026-10-01T00:00:00Z.'
          )
        }
        lastLeft = await deps.chat.readLastVisit(doc.documentId, caller.sub)
      }
      const now = new Date()
      const resolved = resolveChangesSince({
        explicitSince,
        lastLeft,
        now,
        retentionDays: deps.retentionDays
      })
      if (!resolved.ok) {
        return toolError(
          'since: you have no Last left time for this document. Pass an ISO 8601 since timestamp, such as 2026-10-01T00:00:00Z.'
        )
      }
      const outcome = await deps.computeChanges({
        documentId: doc.documentId,
        since: resolved.since,
        until: now,
        scope: 'headings'
      })
      if (!outcome.ok) {
        switch (outcome.reason) {
          case 'not-found':
            return toolError(notFoundText(doc.slug))
          case 'anchor-missing':
            return toolError(
              'A saved version disappeared while reading history. Retry in a moment.'
            )
          case 'busy':
            return toolError(
              'docs.plus is busy decoding large documents right now. Retry in a moment.'
            )
          case 'undecodable':
            deps.logger.error(
              {
                err: outcome.error,
                documentId: doc.documentId,
                ...(requestId ? { requestId } : {})
              },
              'MCP document changes decode failed'
            )
            return refuse(
              'docs.plus could not read the saved document history right now. Retry in a moment.',
              'error'
            )
          default: {
            const unhandled: never = outcome
            return unhandled
          }
        }
      }
      return reply(
        formatChanges({
          slug: doc.slug,
          owned: doc.ownerId === caller.sub,
          appUrl: deps.appUrl,
          since: resolved.since,
          fromLastLeft: resolved.fromLastLeft,
          result: outcome.result,
          callerSub: caller.sub
        })
      )
    })
  )

  server.registerTool(
    'append_to_document',
    {
      title: 'Append to document',
      description:
        'Add Markdown at the end of a document you own, or a shared document whose owner enabled collaborator AI edits. An empty document must start with its title as one # heading. A retry after an unclear failure can add it twice, so read the document first.',
      inputSchema: z.object({ slug: slugField, markdown: markdownField }),
      outputSchema: writeOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true
      }
    },
    run('append_to_document', async ({ slug, markdown }) => {
      const doc = await openDocument(slug, 'write')
      // "Empty" as the applier counts it: no top-level node at all.
      const content = await loadContent(doc)
      const fragment = await parseFragment(markdown, (content.content ?? []).length === 0)
      const outcome = await deps.content.apply({
        documentId: doc.documentId,
        mode: 'append',
        content: fragment,
        actor,
        requestId
      })
      return writeResult(outcome, doc, 'Appended to')
    })
  )

  server.registerTool(
    'edit_blocks',
    {
      title: 'Edit blocks',
      description:
        'Insert, replace or remove whole blocks in one section of a document you can edit with AI, and leave every other block alone. Call read_document with section_id first: it numbers the blocks. Put the caret after block after_block (0 is right after the heading), remove the next remove_blocks blocks, then insert the Markdown there. A block with a picture, video or file cannot be removed. The heading never changes. Block numbers change after an edit, so read the section again before the next one. For words inside one paragraph, use replace_text.',
      inputSchema: z.object({
        slug: slugField,
        section_id: sectionIdField.describe('From get_outline'),
        rev: revField,
        after_block: z
          .number()
          .int()
          .min(0)
          .describe(
            'The block number from read_document to insert after; 0 is right after the heading'
          ),
        remove_blocks: z
          .number()
          .int()
          .min(0)
          .default(0)
          .describe('How many blocks after the caret to remove; 0 only inserts'),
        markdown: z
          .string()
          .max(MAX_MARKDOWN_CHARS)
          .default('')
          .describe(
            `Markdown to insert at the caret; empty only removes. A heading in it must be deeper than the section heading, no shallower than the next heading, and can go only at the end of the section. ${DIAGRAM_HINT} ${PICTURE_HINT}`
          )
      }),
      outputSchema: writeOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true
      }
    },
    run(
      'edit_blocks',
      async ({
        slug,
        section_id: sectionId,
        rev,
        after_block: from,
        remove_blocks: count,
        markdown
      }) => {
        const { doc, section, body } = await openWritableSection(slug, sectionId, rev)
        const fragment: TiptapDocJson = markdown.trim()
          ? await parseFragment(markdown)
          : { type: 'doc', content: [] }

        const blocks = body.length
        const to = from + count
        if (to > blocks) {
          return toolError(
            `after_block: this section has ${blocks} block(s), so after_block plus remove_blocks must be at most ${blocks}.`
          )
        }
        if (count === 0 && fragment.content.length === 0) {
          return toolError('markdown: give text to insert, or set remove_blocks to remove blocks.')
        }
        const removed = body.slice(from, to)
        const media = removed.flatMap((node, index) => (hasMedia([node]) ? [from + index + 1] : []))
        if (media.length > 0) {
          return toolError(
            `remove_blocks: block(s) ${media.join(', ')} hold a picture, video or file, and docs.plus never deletes media for an AI app. Choose a range that skips them, or ask the person to change them in docs.plus.`
          )
        }
        refuseShallowHeading(fragment.content, section)
        if (to !== blocks && fragment.content.some((node) => node.type === 'heading')) {
          return toolError(
            refusedText(
              `a new heading can go only at the end of the section, so after_block plus remove_blocks must be ${blocks}`
            )
          )
        }

        const outcome = await deps.content.apply({
          documentId: doc.documentId,
          mode: 'blocks',
          sectionId,
          rev,
          from,
          to,
          content: fragment,
          actor,
          requestId
        })
        return writeResult(outcome, doc, 'Edited blocks in', { reread: true })
      }
    )
  )

  server.registerTool(
    'replace_text',
    {
      title: 'Replace text',
      description:
        'Change words inside a paragraph, list item, table cell or diagram in one section of a document you can edit with AI, and leave everything else as it is. old_text must appear exactly once in the section body, inside one stretch of text: not across two paragraphs, a picture or a line break. Include a few words around the spot to make it unique. To insert, repeat the nearby words in old_text and add yours in new_text. To delete, leave new_text empty. new_text is plain text and keeps the formatting of the text it replaces. For new paragraphs, lists or formatting, use edit_blocks. The reply gives the new rev of the section for the next replace_text.',
      inputSchema: z.object({
        slug: slugField,
        section_id: sectionIdField.describe('From get_outline'),
        rev: revField,
        old_text: z
          .string()
          .min(1)
          .max(MAX_MARKDOWN_CHARS)
          .describe(
            'The exact text to change, copied from read_document, without Markdown symbols'
          ),
        new_text: z
          .string()
          .max(MAX_MARKDOWN_CHARS)
          .describe('The text to put in its place; empty deletes it')
      }),
      outputSchema: writeOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true
      }
    },
    run(
      'replace_text',
      async ({ slug, section_id: sectionId, rev, old_text: quotedOld, new_text: newText }) => {
        let oldText = quotedOld
        const { doc, body } = await openWritableSection(slug, sectionId, rev)
        const runs = jsonTextRuns(body)
        let match = findUniqueText(runs, oldText)
        // read_document is Markdown, so copied text can carry escapes such as \_ or \[.
        if (!match.ok && match.count === 0 && unescapeMarkdown(oldText) !== oldText) {
          oldText = unescapeMarkdown(oldText)
          match = findUniqueText(runs, oldText)
        }
        if (!match.ok) {
          return toolError(
            match.count === 0
              ? 'old_text: it is not in this section as one stretch of text. Copy it exactly from read_document, without Markdown symbols such as ** or [ ].'
              : `old_text: it appears ${match.count} times in this section. Add nearby words so it appears once.`
          )
        }
        if (oldText === newText) {
          return toolError('new_text: it is the same as old_text, so nothing would change.')
        }
        const diagram = await checkReplacedDiagram(body, oldText, newText)
        if (diagram) return toolError(`new_text: ${diagram} Fix it and retry.`)

        const outcome = await deps.content.apply({
          documentId: doc.documentId,
          mode: 'text',
          sectionId,
          rev,
          oldText,
          newText,
          actor,
          requestId
        })
        return writeResult(outcome, doc, 'Replaced text in', { field: 'old_text' })
      }
    )
  )

  server.registerTool(
    'move_block',
    {
      title: 'Move block',
      description:
        'Move one whole block to another place in the same section of a document you can edit with AI. The block moves whole, with its caption and settings, so this is how to move a picture, video or file. Call read_document with section_id first: it numbers the blocks. Take both numbers from that one read. The block never leaves its section. Block numbers change after a move, so read the section again before the next edit.',
      inputSchema: z.object({
        slug: slugField,
        section_id: sectionIdField.describe('From get_outline'),
        rev: revField,
        from: z
          .number()
          .int()
          .min(1)
          .describe('The number of the block to move, from read_document'),
        after_block: z
          .number()
          .int()
          .min(0)
          .describe(
            'The block number to put it after, from the same read; 0 is right after the heading'
          )
      }),
      outputSchema: writeOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true
      }
    },
    run('move_block', async ({ slug, section_id: sectionId, rev, from, after_block: after }) => {
      const { doc, body } = await openWritableSection(slug, sectionId, rev)
      if (from > body.length || after > body.length) {
        return toolError(
          `from: this section has ${body.length} block(s), so from and after_block must be at most ${body.length}.`
        )
      }
      if (after === from || after === from - 1) {
        return toolError('after_block: the block is already there, so nothing would change.')
      }
      const outcome = await deps.content.apply({
        documentId: doc.documentId,
        mode: 'move',
        sectionId,
        rev,
        from: from - 1,
        to: after,
        actor,
        requestId
      })
      return writeResult(outcome, doc, 'Moved a block in', { field: 'from', reread: true })
    })
  )

  server.registerTool(
    'rewrite_section',
    {
      title: 'Rewrite section',
      description:
        'Replace the whole body of one section of a document you can edit with AI with new Markdown, and keep every picture, video and file in it. Call read_document with section_id first: it numbers the blocks. In the Markdown, name each block that holds media by its number alone on a line, such as [3], at the place it should stand. That block stays exactly as it is, caption and all. docs.plus refuses the write if a media block is missing or named twice, or if a number names a block without media. The heading never changes. Every other block is written again from your Markdown, so formatting that Markdown cannot express is lost: for a small change, use replace_text or edit_blocks. Block numbers change after a rewrite, so read the section again before the next edit.',
      inputSchema: z.object({
        slug: slugField,
        section_id: sectionIdField.describe('From get_outline'),
        rev: revField,
        markdown: markdownField.describe(
          `The new section body. Name each media block by its number alone on a line, such as [3], with a blank line before and after. A heading in it must be deeper than the section heading, no shallower than the next heading, and come after every media block. ${DIAGRAM_HINT} ${PICTURE_HINT}`
        )
      }),
      outputSchema: writeOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true
      }
    },
    run('rewrite_section', async ({ slug, section_id: sectionId, rev, markdown }) => {
      const { doc, section, body } = await openWritableSection(slug, sectionId, rev)
      const plan = planRewrite(body, (await parseFragment(markdown)).content)
      if (!plan.ok) return toolError(plan.problem)
      refuseShallowHeading(plan.content, section)

      const outcome = await deps.content.apply({
        documentId: doc.documentId,
        mode: 'rewrite',
        sectionId,
        rev,
        keep: plan.keep,
        content: { type: 'doc', content: plan.content },
        actor,
        requestId
      })
      return writeResult(outcome, doc, 'Rewrote a section in', { reread: true })
    })
  )
}
