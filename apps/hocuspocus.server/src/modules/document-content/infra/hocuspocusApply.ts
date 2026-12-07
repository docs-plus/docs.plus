import * as Y from 'yjs'

import { documentContentApplyTotal } from '../../../lib/metrics'
import { applyContentToDoc } from '../domain/applyContentToDoc'
import { carryReplaceHeadingIds } from '../domain/carryReplaceHeadingIds'
import {
  encodeContent,
  startsWithTitleHeading,
  TITLE_HEADING_DETAIL
} from '../domain/encodeContent'
import { containsTitleHeading } from '../domain/sections'
import type {
  ApplyContentRequest,
  ApplyOutcome,
  InitWsApplyDeps,
  ReplaceHeadingCarry
} from '../types'
import { createLiveWrite } from './liveWrite'

const METRIC_OUTCOME: Record<ApplyOutcome['status'], string> = {
  applied: 'applied',
  'not-found': 'not_found',
  'invalid-content': 'invalid_content',
  conflict: 'conflict',
  'open-failed': 'error',
  'persist-failed': 'error',
  busy: 'busy',
  'not-confirmed': 'not_confirmed'
}

const EXTRA_TITLE_DETAIL = 'only the start of an empty document may hold a level-1 heading'

type InvalidContent = Extract<ApplyOutcome, { status: 'invalid-content' }>

export type ApplyContent = (request: ApplyContentRequest) => Promise<ApplyOutcome>

/** WS-process applier: the one path where injected content reaches a live Y.Doc. */
export const createApplyContent = (
  deps: Omit<InitWsApplyDeps, 'verifyServiceRole'>
): ApplyContent => {
  const { logger } = deps
  const liveWrite = createLiveWrite(deps)

  const apply = async (request: ApplyContentRequest): Promise<ApplyOutcome> => {
    const { documentId, mode } = request
    // A text edit, a move and a block delete bring no nodes, so there is nothing to encode.
    const content =
      'content' in request && request.content.content.length > 0 ? request.content : null
    let scratch: Y.Doc | null = null
    let headingCarry: ReplaceHeadingCarry | undefined
    const releaseScratch = () => {
      scratch?.destroy()
      scratch = null
    }

    let written: Awaited<
      ReturnType<typeof liveWrite.write<InvalidContent, ReturnType<typeof applyContentToDoc>>>
    >
    try {
      written = await liveWrite.write(documentId, {
        stamp: request.version,
        actor: request.actor,
        prepare: (): InvalidContent | undefined => {
          if (!content) {
            scratch = new Y.Doc()
            return undefined
          }
          const encoded = encodeContent(content, {
            requireTitleHeading: mode === 'replace',
            documentId,
            trackHeadingCarry: mode === 'replace'
          })
          if (!encoded.ok) return { status: 'invalid-content', detail: encoded.detail }
          scratch = encoded.scratch
          headingCarry = encoded.headingCarry
          return undefined
        },
        // Appending into an empty fragment IS the document's first node, so the
        // title-first contract applies there too; non-empty appends cannot add a second title.
        check: (room): InvalidContent | undefined => {
          if (mode !== 'append') return undefined
          const nodes = content?.content ?? []
          if (room.getXmlFragment('default').length === 0) {
            if (!startsWithTitleHeading(nodes)) {
              return { status: 'invalid-content', detail: TITLE_HEADING_DETAIL }
            }
            if (containsTitleHeading(nodes.slice(1))) {
              return { status: 'invalid-content', detail: EXTRA_TITLE_DETAIL }
            }
            return undefined
          }
          return containsTitleHeading(nodes)
            ? { status: 'invalid-content', detail: EXTRA_TITLE_DETAIL }
            : undefined
        },
        // Release scratch immediately after mutate so it never sits alive across
        // disconnect() or up to 20 s of waitForCommit().
        mutate: (doc) => {
          try {
            if (mode === 'replace' && content && headingCarry) {
              carryReplaceHeadingIds(doc, scratch!, content, headingCarry)
            }
            return applyContentToDoc(doc, scratch!, request)
          } finally {
            releaseScratch()
          }
        }
      })
    } finally {
      releaseScratch()
    }

    if (written.status !== 'done') return written
    const { result } = written
    if (!result.ok) return { status: result.status, detail: result.detail }
    if (written.unconfirmed) return { status: 'not-confirmed' }
    return {
      status: 'applied',
      ...(result.rev ? { rev: result.rev } : {}),
      ...(written.version !== undefined ? { version: written.version } : {})
    }
  }

  return async (request) => {
    const startedAt = Date.now()
    const { documentId, mode, requestId, payloadBytes } = request

    const outcome = await apply(request)

    documentContentApplyTotal.inc({ mode, outcome: METRIC_OUTCOME[outcome.status] })
    const line = {
      documentId,
      mode,
      outcome: outcome.status,
      durationMs: Date.now() - startedAt,
      payloadBytes,
      requestId
    }
    if (
      outcome.status === 'persist-failed' ||
      outcome.status === 'open-failed' ||
      outcome.status === 'not-confirmed'
    )
      logger.error(line, 'Content apply failed')
    else logger.info(line, 'Content apply')
    return outcome
  }
}
