import { SEMANTIC_DOC_COLORS } from '@docs.plus/doc-diff/semanticColors'
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'

import { REV_PATTERN } from '../../document-content/domain/sections'
import { MAX_MARKDOWN_CHARS } from '../../document-conversion/types'
import { DIAGRAM_KEYWORDS } from '../domain/checkDiagrams'
import { createDocumentOperations } from '../domain/documentOperations'
import { createOwnedDocument, listDocuments } from '../infra/documentStore'
import {
  type DocumentOperationResult,
  type DocumentToolOptions,
  MAX_FIND_LIMIT,
  MAX_READ_CHARS,
  type ServerFactoryDeps,
  type ToolContext
} from '../types'
import { refuse, reply, sectionIdField, slugField, toolError } from './toolContext'

// Hosts read input schemas more reliably than server instructions, so the hint lives here too.
const FORMATTING_HINT = `Inline formatting: ==text== for default highlight; <mark data-color="<hue>">text</mark> for colored highlight; <span data-text-color="<hue>">text</span> for colored text (hue is one of: ${SEMANTIC_DOC_COLORS.join(', ')}); <sup>text</sup> and <sub>text</sub> for superscript and subscript. Use colors sparingly for emphasis or status, not whole paragraphs.`

const DIAGRAM_HINT = `A \`\`\`mermaid fenced code block becomes a diagram in the pad. Start it with one of: ${DIAGRAM_KEYWORDS.join(', ')}. Every type but mindmap and kanban accepts accTitle: and accDescr: lines for screen readers.`

const PICTURE_HINT =
  'Only docs.plus upload URLs embed as a picture, video or audio; outside media URLs are written as plain links. A docs.plus picture keeps its size only when the line carries one: ![alt](url){width=830 height=467}. Without it the pad draws 320×240.'

const MARKDOWN_HINTS = `${FORMATTING_HINT} ${DIAGRAM_HINT} ${PICTURE_HINT}`

const markdownField = z
  .string()
  .min(1)
  .max(MAX_MARKDOWN_CHARS)
  .describe(
    `Markdown to write. Use ## or deeper headings; # is the document title. ${MARKDOWN_HINTS}`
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

const toToolResult = (result: DocumentOperationResult<Record<string, unknown>>): CallToolResult => {
  if (result.ok) return reply(result.text, result.structured)
  if (result.outcome === 'error') return refuse(result.text, 'error')
  return toolError(result.text)
}

export const registerDocumentTools = (
  server: McpServer,
  deps: ServerFactoryDeps,
  { caller, requestId, resolveViaApp, run, openDocument, loadContent }: ToolContext,
  options?: DocumentToolOptions
): void => {
  const ops = createDocumentOperations({
    caller,
    requestId,
    appUrl: deps.appUrl,
    publicBaseUrl: deps.publicBaseUrl,
    retentionDays: deps.retentionDays,
    logger: deps.logger,
    openDocument,
    loadContent,
    resolveViaApp,
    listDocuments: (args) => listDocuments(deps.prisma, args),
    createDocument: (args) =>
      createOwnedDocument(deps.prisma, { ...args, writeAccessMirror: options?.writeAccessMirror }),
    applyContent: (request) => deps.content.apply(request),
    readLastVisit: deps.chat
      ? (documentId, memberId) => deps.chat!.readLastVisit(documentId, memberId)
      : null,
    computeChanges: deps.computeChanges
  })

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
    run('find_documents', async (args) => toToolResult(await ops.findDocuments(args)))
  )

  server.registerTool(
    'create_document',
    {
      title: 'Create document',
      description:
        'Create a new docs.plus document that you own. Returns its slug for the other tools, and its link. The title becomes its # heading, and markdown, if given, follows it. In markdown, a line with only a known embed URL (YouTube, Vimeo, Loom, X, Spotify, SoundCloud) or a docs.plus upload URL becomes a player, and a docs.plus upload in image syntax becomes a picture. Outside image, video and audio URLs are written as plain links. A new document is public by default: other people can find it, open it and edit it. Set private to true to make it Invite only, so only you can open it. Each call makes a new document, so after an unclear failure call find_documents before you retry.',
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
    run('create_document', async (args) => toToolResult(await ops.createDocument(args)))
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
    run('get_outline', async (args) => toToolResult(await ops.getOutline(args)))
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
    run('read_document', async ({ slug, section_id: sectionId, max_chars: maxChars }) =>
      toToolResult(await ops.readDocument({ slug, sectionId, maxChars }))
    )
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
    run('get_changes', async (args) => toToolResult(await ops.getChanges(args)))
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
    run('append_to_document', async (args) => toToolResult(await ops.appendToDocument(args)))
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
            `Markdown to insert at the caret; empty only removes. A heading in it must be deeper than the section heading, no shallower than the next heading, and can go only at the end of the section. ${MARKDOWN_HINTS}`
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
        after_block: afterBlock,
        remove_blocks: removeBlocks,
        markdown
      }) =>
        toToolResult(
          await ops.editBlocks({ slug, sectionId, rev, afterBlock, removeBlocks, markdown })
        )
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
            'The exact text to change, copied from read_document, without Markdown symbols or inline tags'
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
      async ({ slug, section_id: sectionId, rev, old_text: oldText, new_text: newText }) =>
        toToolResult(await ops.replaceText({ slug, sectionId, rev, oldText, newText }))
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
    run('move_block', async ({ slug, section_id: sectionId, rev, from, after_block: afterBlock }) =>
      toToolResult(await ops.moveBlock({ slug, sectionId, rev, from, afterBlock }))
    )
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
          `The new section body. Name each media block by its number alone on a line, such as [3], with a blank line before and after. A heading in it must be deeper than the section heading, no shallower than the next heading, and come after every media block. ${MARKDOWN_HINTS}`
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
    run('rewrite_section', async ({ slug, section_id: sectionId, rev, markdown }) =>
      toToolResult(await ops.rewriteSection({ slug, sectionId, rev, markdown }))
    )
  )
}
