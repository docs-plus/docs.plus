import { createLargeDecodeGate } from '../../../lib/largeDecodeGate'
import { MARKDOWN_PARSE_LIMIT_MS, type TiptapDocJson } from '../types'
import { MarkdownTooDeepError } from './markdownImport'

// Longer than the limit, so a caller behind one slow file still gets its turn.
export const MARKDOWN_PARSE_WAIT_MS = 15_000
const PARSER_START_LIMIT_MS = 30_000

export class MarkdownTooSlowError extends Error {
  constructor() {
    super('Markdown takes too long to parse')
    this.name = 'MarkdownTooSlowError'
  }
}

export class MarkdownParserBusyError extends Error {
  constructor() {
    super('The Markdown parser is busy')
    this.name = 'MarkdownParserBusyError'
  }
}

export type ParserReply =
  { ready: true } | { doc: TiptapDocJson } | { depth: number } | { failure: string }

interface Parser {
  ask: (markdown?: string) => Promise<ParserReply>
  stop: () => void
  ready: Promise<ParserReply>
}

// A child process, not a worker: the kill always works, and a crash stays inside it.
const startParser = (): Parser => {
  let waiting: { resolve: (reply: ParserReply) => void; reject: (error: Error) => void } | null =
    null
  const entry = new URL('./markdownParseProcess.ts', import.meta.url).pathname
  const child = Bun.spawn([process.execPath, '--no-env-file', entry], {
    stdio: ['ignore', 'inherit', 'inherit'],
    // It reads hostile input, so it gets no secrets.
    env: { NODE_ENV: process.env.NODE_ENV },
    ipc: (reply: ParserReply) => waiting?.resolve(reply),
    onExit: () => {
      if (parser === self) parser = null
      waiting?.reject(new Error('The Markdown parser stopped'))
    }
  })
  child.unref()

  const ask = (markdown?: string) =>
    new Promise<ParserReply>((resolve, reject) => {
      waiting = { resolve, reject }
      if (markdown !== undefined) child.send(markdown)
    })
  const stop = () => {
    if (parser === self) parser = null
    child.kill('SIGKILL')
  }
  const self: Parser = { ask, stop, ready: ask() }
  return self
}

let parser: Parser | null = null

const within = async <T>(active: Parser, ms: number, reply: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      active.stop()
      reject(new MarkdownTooSlowError())
    }, ms)
  })
  try {
    return await Promise.race([reply, expired])
  } finally {
    clearTimeout(timer)
  }
}

const parseInChild = async (markdown: string, limitMs: number): Promise<TiptapDocJson> => {
  const active = (parser ??= startParser())
  await within(active, PARSER_START_LIMIT_MS, active.ready)
  const reply = await within(active, limitMs, active.ask(markdown))
  if ('doc' in reply) return reply.doc
  if ('depth' in reply) throw new MarkdownTooDeepError(reply.depth)
  throw new Error('failure' in reply ? reply.failure : 'The Markdown parser sent no document')
}

// One parse at a time, so slow files cannot start more processes.
const parserSlot = createLargeDecodeGate({ thresholdBytes: 0 })

/** `parseMarkdown` off the event loop, stopped after `limitMs`. */
export const parseMarkdownIsolated = async (
  markdown: string,
  { limitMs = MARKDOWN_PARSE_LIMIT_MS, waitMs = MARKDOWN_PARSE_WAIT_MS } = {}
): Promise<TiptapDocJson> => {
  const result = await parserSlot.runAsync(
    { bytes: markdown.length, route: 'markdown-parse', waitMs },
    () => parseInChild(markdown, limitMs)
  )
  if (!result.ok) throw new MarkdownParserBusyError()
  return result.value
}
