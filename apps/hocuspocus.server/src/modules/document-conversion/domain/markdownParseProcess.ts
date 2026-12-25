// The child process of `markdownParser.ts`. A parse that runs too long is killed with it.
import { MarkdownTooDeepError, parseMarkdown } from './markdownImport'
import type { ParserReply } from './markdownParser'

const reply = (message: ParserReply): void => void process.send?.(message)

process.on('message', (markdown: string) => {
  try {
    reply({ doc: parseMarkdown(markdown) })
  } catch (error) {
    if (error instanceof MarkdownTooDeepError) return reply({ depth: error.depth })
    reply({ failure: error instanceof Error ? (error.stack ?? error.message) : String(error) })
  }
})
process.on('disconnect', () => process.exit(0))
reply({ ready: true })
