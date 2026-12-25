import type { JSONContent } from '@tiptap/core'

import { resolveGeneralAccess } from '../../../lib/documentAccess'
import { AppError } from '../../../lib/errors'
import { padLink } from '../../../lib/padLink'
import {
  containsTitleHeading,
  findSection,
  headingLevel,
  type Section,
  shallowHeadingDetail
} from '../../document-content/domain/sections'
import { findUniqueText, jsonTextRuns } from '../../document-content/domain/textRuns'
import {
  type ApplyActor,
  MAX_CONTENT_DEPTH,
  MAX_CONTENT_NODES,
  type TiptapDocJson,
  type WsApplyOutcome
} from '../../document-content/types'
import { exceedsTreeCaps } from '../../document-conversion/domain/importGuards'
import { exportMarkdown } from '../../document-conversion/domain/markdownExport'
import {
  MarkdownTooDeepError,
  MAX_MARKDOWN_NESTING
} from '../../document-conversion/domain/markdownImport'
import {
  MarkdownParserBusyError,
  MarkdownTooSlowError,
  parseMarkdownIsolated
} from '../../document-conversion/domain/markdownParser'
import {
  type DocumentListing,
  type DocumentOperationResult,
  type DocumentOperations,
  type DocumentOperationsPorts,
  type DocumentRecord,
  type DowngradeOutsideMediaResult,
  MAX_FIND_LIMIT,
  MAX_READ_CHARS,
  type OutlineNode,
  type RefusalOutcome,
  VERY_LONG_SECTION_CHARS,
  type WriteDocumentOutput
} from '../types'
import { checkDiagrams, checkReplacedDiagram } from './checkDiagrams'
import { downgradeOutsideMedia } from './downgradeOutsideMedia'
import {
  capLines,
  formatChanges,
  frameDocumentText,
  frameTitleList,
  notFoundText,
  replaceLineBreaks,
  resolveChangesSince,
  sliceSafe
} from './formatText'
import { buildOutline, estimateSectionTokens } from './outline'
import { planRewrite } from './planRewrite'
import { hasMedia, redactMedia } from './redactMedia'

type FragmentProblem = 'empty' | 'missing-title' | 'extra-title' | 'title-not-allowed'

type OperationFailure = { ok: false; text: string; outcome: RefusalOutcome }

const fail = (text: string, outcome: RefusalOutcome = 'tool-error'): OperationFailure => ({
  ok: false,
  text,
  outcome
})

const CONFLICT_TEXT =
  'The section changed since you read it. Call read_document or get_outline again, then retry with the new rev.'

// A read cannot see a write the worker has not saved yet, so reading at once
// and retrying would write twice.
const NOT_CONFIRMED_TEXT =
  'docs.plus could not confirm the write. It may still be saved. Wait about a minute, then call read_document before you retry.'

const UPSTREAM_UNAUTHORIZED_TEXT =
  'docs.plus could not save this write, and nothing was saved. Do not retry now. Tell the person, and try again later.'

// A block edit renumbers the blocks after it. A fresh rev would let an agent
// reuse its old numbers and remove the wrong block, so it must read again.
const REREAD_TEXT =
  ' Block numbers after the edit changed. Call read_document with section_id before the next edit.'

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

const unescapeMarkdown = (text: string): string =>
  text.replace(/\\([\\`*_{}[\]()#+\-.!|~<>=])/g, '$1')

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

const downgradedMediaNote = (count: number): string => {
  if (count <= 0) return ''
  return count === 1
    ? ' Outside media is not embedded from AI writes, so 1 outside media item was written as a plain link.'
    : ` Outside media is not embedded from AI writes, so ${count} outside media items were written as plain links.`
}

/**
 * A fragment goes into a document that already has its title. The one
 * exception is an empty document: the applier then needs the title first.
 */
const checkFragment = (nodes: JSONContent[], intoEmpty: boolean): FragmentProblem | null => {
  if (nodes.length === 0) return 'empty'
  const [first, ...rest] = nodes
  if (intoEmpty) {
    if (headingLevel(first) !== 1) return 'missing-title'
    if (containsTitleHeading(first.content ?? []) || containsTitleHeading(rest)) {
      return 'extra-title'
    }
  } else if (containsTitleHeading(nodes)) {
    return 'title-not-allowed'
  }
  return null
}

const parseFragment = async (
  markdown: string,
  publicBaseUrl: string | null,
  intoEmpty = false
): Promise<{ ok: true; value: DowngradeOutsideMediaResult } | OperationFailure> => {
  let parsed: TiptapDocJson
  try {
    parsed = await parseMarkdownIsolated(markdown)
  } catch (error) {
    if (error instanceof MarkdownTooDeepError) {
      return fail(refusedText(`it nests deeper than ${MAX_MARKDOWN_NESTING} levels`))
    }
    if (error instanceof MarkdownTooSlowError) {
      return fail(refusedText('it takes too long to parse'))
    }
    if (error instanceof MarkdownParserBusyError) {
      return fail('markdown: the server is busy with other Markdown. Retry in a few seconds.')
    }
    throw error
  }
  const cap = exceedsTreeCaps(parsed)
  if (cap === 'TOO_MANY_NODES') {
    return fail(refusedText(`it holds more than ${MAX_CONTENT_NODES} nodes`))
  }
  if (cap === 'TOO_DEEP') {
    return fail(refusedText(`it nests deeper than ${MAX_CONTENT_DEPTH} levels`))
  }
  const safe = downgradeOutsideMedia(parsed, publicBaseUrl)
  const problem = checkFragment(safe.doc.content, intoEmpty)
  if (problem) return fail(FRAGMENT_TEXT[problem])
  const diagram = await checkDiagrams(safe.doc.content)
  if (diagram) return fail(`markdown: ${diagram} Fix it and retry.`)
  return { ok: true, value: safe }
}

const checkShallowHeading = (
  nodes: readonly JSONContent[],
  section: Section
): OperationFailure | null => {
  const hasShallow = nodes.some((node) => {
    const level = headingLevel(node)
    return level !== null && (section.minHeadingLevel > 6 || level < section.minHeadingLevel)
  })
  return hasShallow ? fail(refusedText(shallowHeadingDetail(section.minHeadingLevel))) : null
}

const mapWriteOutcome = (
  outcome: WsApplyOutcome,
  doc: DocumentRecord,
  done: string,
  {
    field = 'markdown',
    reread = false,
    downgraded = 0
  }: { field?: string; reread?: boolean; downgraded?: number } = {}
): DocumentOperationResult<WriteDocumentOutput> => {
  switch (outcome.status) {
    case 'applied': {
      const rev = outcome.rev ?? null
      const next = reread ? REREAD_TEXT : rev ? ` The section's rev is now ${rev}.` : ''
      const mediaNote = downgradedMediaNote(downgraded)
      return {
        ok: true,
        text: `${done} "${doc.slug}"${outcome.version ? ` (version ${outcome.version})` : ''}.${next}${mediaNote}`,
        structured: { slug: doc.slug, version: outcome.version ?? null, rev }
      }
    }
    case 'conflict':
      return fail(CONFLICT_TEXT)
    case 'invalid-content':
      return fail(refusedText(outcome.detail, field))
    case 'not-found':
      return fail(notFoundText(doc.slug))
    case 'busy':
      return fail('Another write to this document is running. Retry in a few seconds.')
    case 'rejected':
      return fail(
        'docs.plus refused this request, so nothing was saved. Retry in a minute.',
        'error'
      )
    case 'open-failed':
      return fail(
        'docs.plus could not open the document, so nothing was saved. Retry in a moment.',
        'error'
      )
    case 'persist-failed':
    case 'not-confirmed':
    case 'unreachable':
      return fail(NOT_CONFIRMED_TEXT, 'error')
    case 'upstream-unauthorized':
      return fail(UPSTREAM_UNAUTHORIZED_TEXT, 'error')
    default: {
      const unhandled: never = outcome
      return unhandled
    }
  }
}

/**
 * Deep MCP document-operations module behind the content and document-store ports.
 * Owns Markdown fragment parsing, outside-media downgrade, Diagram validation,
 * heading/media guards, rewrite planning, and `WsApplyOutcome` / `ComputeOutcome` mapping.
 */
export const createDocumentOperations = (ports: DocumentOperationsPorts): DocumentOperations => {
  const { caller, requestId } = ports
  const baseActor: ApplyActor = { sub: caller.sub, email: caller.email }
  const resolveActor = async (): Promise<ApplyActor> => {
    if (!ports.resolveViaApp) return baseActor
    const viaApp = await ports.resolveViaApp()
    return { ...baseActor, viaApp }
  }

  // Checked before the write too: a refusal inside the applier has already
  // loaded a cold collab room, and its unload stores an unnamed version row.
  const openWritableSection = async (
    slug: string,
    sectionId: string,
    rev: string
  ): Promise<
    { ok: true; doc: DocumentRecord; section: Section; body: JSONContent[] } | OperationFailure
  > => {
    const doc = await ports.openDocument(slug, 'write')
    const nodes = (await ports.loadContent(doc)).content ?? []
    const section = findSection({ type: 'doc', content: nodes }, sectionId)
    if (!section) return fail(noHeadingText(sectionId))
    if (section.rev !== rev) return fail(CONFLICT_TEXT)
    return { ok: true, doc, section, body: nodes.slice(section.start, section.end) }
  }

  return {
    findDocuments: async ({ query, scope, limit }) => {
      if (scope === 'public' && !query) {
        return fail('query: give a title to search public documents.')
      }
      const rows = await ports.listDocuments({
        scope,
        callerId: caller.sub,
        isAnonymous: caller.isAnonymous,
        query,
        limit: limit + 1
      })
      const hasMore = rows.length > limit
      const documents = hasMore ? rows.slice(0, limit) : rows
      if (documents.length === 0) return { ok: true, text: 'No documents matched.' }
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
      return { ok: true, text: `${frameTitleList(lines.join('\n'))}${note}` }
    },

    createDocument: async ({ title, markdown, private: isPrivate }) => {
      if (caller.isAnonymous) {
        return fail('Sign in with a docs.plus account to create a document.')
      }
      const name = replaceLineBreaks(title, ' ')
      let fragment: DowngradeOutsideMediaResult | null = null
      if (markdown) {
        const parsed = await parseFragment(markdown, ports.publicBaseUrl)
        if (!parsed.ok) return parsed
        fragment = parsed.value
      }
      let outcome: Awaited<ReturnType<DocumentOperationsPorts['createDocument']>>
      try {
        outcome = await ports.createDocument({
          title: name,
          content: {
            type: 'doc',
            content: [titleHeading(name), ...(fragment?.doc.content ?? [])]
          },
          actor: await resolveActor(),
          isPrivate
        })
      } catch (error) {
        if (isPrivate && error instanceof AppError && error.statusCode === 503) {
          return fail(
            'docs.plus could not save Invite only access, so no document was created. Retry in a moment.',
            'error'
          )
        }
        throw error
      }
      if (outcome.status === 'invalid-content') return fail(refusedText(outcome.detail))
      const { slug } = outcome.document
      const url = padLink(slug, { kind: 'document' }, ports.appUrl)
      const mediaNote = downgradedMediaNote(fragment?.downgraded ?? 0)
      return {
        ok: true,
        text: `Created "${slug}" (${isPrivate ? 'Invite only' : 'public'}): ${url}${mediaNote}`,
        structured: { slug, title: name, url, version: 1, private: isPrivate }
      }
    },

    getOutline: async ({ slug }) => {
      const doc = await ports.openDocument(slug, 'read')
      const outline = buildOutline(await ports.loadContent(doc))
      const lines = renderOutline(outline, doc.slug, ports.appUrl)
      const capped = capLines(lines, MAX_READ_CHARS)
      const text =
        capped.lines.length > 0 ? capped.lines.join('\n') : 'The document has no headings.'
      const note = capped.truncated
        ? `\n\n[Truncated: showing ${capped.kept} of ${capped.total} headings.]`
        : ''
      return {
        ok: true,
        text: `${frameDocumentText(doc.slug, doc.ownerId === caller.sub, text)}${note}`
      }
    },

    readDocument: async ({ slug, sectionId, maxChars }) => {
      const doc = await ports.openDocument(slug, 'read')
      const source = await ports.loadContent(doc)
      let rev: string | null = null
      let markdown: string
      if (sectionId) {
        const section = findSection(source, sectionId)
        if (!section) return fail(noHeadingText(sectionId))
        rev = section.rev
        markdown = numberedSection(source.content ?? [], section)
      } else {
        markdown = exportMarkdown(redactMedia(source) as TiptapDocJson)
      }
      const url = sectionId
        ? padLink(doc.slug, { kind: 'heading', headingId: sectionId }, ports.appUrl)
        : padLink(doc.slug, { kind: 'document' }, ports.appUrl)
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
      return { ok: true, text: `${header}${framed}${note}` }
    },

    getChanges: async ({ slug, since: explicitSince }) => {
      // Access check runs before Last-left lookup or compute so Private docs cannot be probed.
      const doc = await ports.openDocument(slug, 'read')
      let lastLeft: Date | null = null
      if (explicitSince === undefined) {
        if (!ports.readLastVisit) {
          return fail(
            'since: no Last left time is available on this server. Pass an ISO 8601 since timestamp, such as 2026-10-01T00:00:00Z.'
          )
        }
        lastLeft = await ports.readLastVisit(doc.documentId, caller.sub)
      }
      const now = ports.now ? ports.now() : new Date()
      const resolved = resolveChangesSince({
        explicitSince,
        lastLeft,
        now,
        retentionDays: ports.retentionDays
      })
      if (!resolved.ok) {
        return fail(
          'since: you have no Last left time for this document. Pass an ISO 8601 since timestamp, such as 2026-10-01T00:00:00Z.'
        )
      }
      const outcome = await ports.computeChanges({
        documentId: doc.documentId,
        since: resolved.since,
        until: now,
        scope: 'headings'
      })
      if (!outcome.ok) {
        switch (outcome.reason) {
          case 'not-found':
            return fail(notFoundText(doc.slug))
          case 'anchor-missing':
            return fail('A saved version disappeared while reading history. Retry in a moment.')
          case 'busy':
            return fail('docs.plus is busy decoding large documents right now. Retry in a moment.')
          case 'undecodable':
            ports.logger.error(
              {
                err: outcome.error,
                documentId: doc.documentId,
                ...(requestId ? { requestId } : {})
              },
              'MCP document changes decode failed'
            )
            return fail(
              'docs.plus could not read the saved document history right now. Retry in a moment.',
              'error'
            )
          default: {
            const unhandled: never = outcome
            return unhandled
          }
        }
      }
      return {
        ok: true,
        text: formatChanges({
          slug: doc.slug,
          owned: doc.ownerId === caller.sub,
          appUrl: ports.appUrl,
          since: resolved.since,
          fromLastLeft: resolved.fromLastLeft,
          result: outcome.result,
          callerSub: caller.sub
        })
      }
    },

    appendToDocument: async ({ slug, markdown }) => {
      const doc = await ports.openDocument(slug, 'write')
      // "Empty" as the applier counts it: no top-level node at all.
      const content = await ports.loadContent(doc)
      const parsed = await parseFragment(
        markdown,
        ports.publicBaseUrl,
        (content.content ?? []).length === 0
      )
      if (!parsed.ok) return parsed
      const outcome = await ports.applyContent({
        documentId: doc.documentId,
        mode: 'append',
        content: parsed.value.doc,
        actor: await resolveActor(),
        requestId
      })
      return mapWriteOutcome(outcome, doc, 'Appended to', { downgraded: parsed.value.downgraded })
    },

    editBlocks: async ({
      slug,
      sectionId,
      rev,
      afterBlock: from,
      removeBlocks: count,
      markdown
    }) => {
      const opened = await openWritableSection(slug, sectionId, rev)
      if (!opened.ok) return opened
      const { doc, section, body } = opened
      let fragment: DowngradeOutsideMediaResult = {
        doc: { type: 'doc', content: [] },
        downgraded: 0
      }
      if (markdown.trim()) {
        const parsed = await parseFragment(markdown, ports.publicBaseUrl)
        if (!parsed.ok) return parsed
        fragment = parsed.value
      }

      const blocks = body.length
      const to = from + count
      if (to > blocks) {
        return fail(
          `after_block: this section has ${blocks} block(s), so after_block plus remove_blocks must be at most ${blocks}.`
        )
      }
      if (count === 0 && fragment.doc.content.length === 0) {
        return fail('markdown: give text to insert, or set remove_blocks to remove blocks.')
      }
      const removed = body.slice(from, to)
      const media = removed.flatMap((node, index) => (hasMedia([node]) ? [from + index + 1] : []))
      if (media.length > 0) {
        return fail(
          `remove_blocks: block(s) ${media.join(', ')} hold a picture, video or file, and docs.plus never deletes media for an AI app. Choose a range that skips them, or ask the person to change them in docs.plus.`
        )
      }
      const shallow = checkShallowHeading(fragment.doc.content, section)
      if (shallow) return shallow
      if (to !== blocks && fragment.doc.content.some((node) => node.type === 'heading')) {
        return fail(
          refusedText(
            `a new heading can go only at the end of the section, so after_block plus remove_blocks must be ${blocks}`
          )
        )
      }

      const outcome = await ports.applyContent({
        documentId: doc.documentId,
        mode: 'blocks',
        sectionId,
        rev,
        from,
        to,
        content: fragment.doc,
        actor: await resolveActor(),
        requestId
      })
      return mapWriteOutcome(outcome, doc, 'Edited blocks in', {
        reread: true,
        downgraded: fragment.downgraded
      })
    },

    replaceText: async ({ slug, sectionId, rev, oldText: quotedOld, newText }) => {
      let oldText = quotedOld
      const opened = await openWritableSection(slug, sectionId, rev)
      if (!opened.ok) return opened
      const { doc, body } = opened
      const runs = jsonTextRuns(body)
      let match = findUniqueText(runs, oldText)
      // read_document is Markdown, so copied text can carry escapes such as \_ or \[.
      if (!match.ok && match.count === 0 && unescapeMarkdown(oldText) !== oldText) {
        oldText = unescapeMarkdown(oldText)
        match = findUniqueText(runs, oldText)
      }
      if (!match.ok) {
        return fail(
          match.count === 0
            ? 'old_text: it is not in this section as one stretch of text. Copy it exactly from read_document, without Markdown symbols such as ** or [ ].'
            : `old_text: it appears ${match.count} times in this section. Add nearby words so it appears once.`
        )
      }
      if (oldText === newText) {
        return fail('new_text: it is the same as old_text, so nothing would change.')
      }
      const diagram = await checkReplacedDiagram(body, oldText, newText)
      if (diagram) return fail(`new_text: ${diagram} Fix it and retry.`)

      const outcome = await ports.applyContent({
        documentId: doc.documentId,
        mode: 'text',
        sectionId,
        rev,
        oldText,
        newText,
        actor: await resolveActor(),
        requestId
      })
      return mapWriteOutcome(outcome, doc, 'Replaced text in', { field: 'old_text' })
    },

    moveBlock: async ({ slug, sectionId, rev, from, afterBlock: after }) => {
      const opened = await openWritableSection(slug, sectionId, rev)
      if (!opened.ok) return opened
      const { doc, body } = opened
      if (from > body.length || after > body.length) {
        return fail(
          `from: this section has ${body.length} block(s), so from and after_block must be at most ${body.length}.`
        )
      }
      if (after === from || after === from - 1) {
        return fail('after_block: the block is already there, so nothing would change.')
      }
      const outcome = await ports.applyContent({
        documentId: doc.documentId,
        mode: 'move',
        sectionId,
        rev,
        from: from - 1,
        to: after,
        actor: await resolveActor(),
        requestId
      })
      return mapWriteOutcome(outcome, doc, 'Moved a block in', { field: 'from', reread: true })
    },

    rewriteSection: async ({ slug, sectionId, rev, markdown }) => {
      const opened = await openWritableSection(slug, sectionId, rev)
      if (!opened.ok) return opened
      const { doc, section, body } = opened
      const parsed = await parseFragment(markdown, ports.publicBaseUrl)
      if (!parsed.ok) return parsed
      const plan = planRewrite(body, parsed.value.doc.content)
      if (!plan.ok) return fail(plan.problem)
      const shallow = checkShallowHeading(plan.content, section)
      if (shallow) return shallow

      const outcome = await ports.applyContent({
        documentId: doc.documentId,
        mode: 'rewrite',
        sectionId,
        rev,
        keep: plan.keep,
        content: { type: 'doc', content: plan.content },
        actor: await resolveActor(),
        requestId
      })
      return mapWriteOutcome(outcome, doc, 'Rewrote a section in', {
        reread: true,
        downgraded: parsed.value.downgraded
      })
    }
  }
}
