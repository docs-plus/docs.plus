import type { JSONContent, MarkdownRendererHelpers } from '@tiptap/core'
import { DEFAULT_CELL_LINE_SEPARATOR } from '@tiptap/extension-table'

// One long cell pads its whole column, and one wide row adds cells to every short row. A table that
// would pass this size gets no such filler. Readers accept it, and no document is refused.
const MAX_ALIGNED_CHARS = 128 * 1024

const MIN_COLUMN_WIDTH = 3

// Tabs and spaces shrink first, because the line break pattern is slow on a long run of them.
const cellText = ({ content = [] }: JSONContent, h: MarkdownRendererHelpers): string =>
  (content.length > 1
    ? content.map((child) => h.renderChildren(child)).join('\n')
    : h.renderChildren(content)
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\r?\n ?/g, '<br>')
    .replaceAll(DEFAULT_CELL_LINE_SEPARATOR, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\\.|\|/g, (match) => (match === '|' ? '\\|' : match))

type Delimiter = (dashes: string) => string

const DELIMITERS = new Map<unknown, Delimiter>([
  ['left', (dashes) => `:${dashes}`],
  ['right', (dashes) => `${dashes}:`],
  ['center', (dashes) => `:${dashes}:`]
])

/** Writes the same bytes as `@tiptap/extension-table`, except for a table over the limit above. */
export const renderMarkdownTable = (table: JSONContent, h: MarkdownRendererHelpers): string => {
  const widths: number[] = []
  const delimiters: (Delimiter | undefined)[] = []
  const rows = (table.content ?? []).map((row) =>
    (row.content ?? []).map((cell, column) => {
      const text = cellText(cell, h)
      widths[column] = Math.max(widths[column] ?? MIN_COLUMN_WIDTH, text.length)
      delimiters[column] ??= DELIMITERS.get(cell.attrs?.align)
      return text
    })
  )
  if (widths.length === 0) return ''

  const rowLength = widths.reduce((sum, width) => sum + width + 3, 0)
  const isAligned = rows.length * rowLength <= MAX_ALIGNED_CHARS

  const line = (cells: string[]): string => `| ${cells.join(' | ')} |\n`
  const rowLine = (row: string[], columns = widths.length): string =>
    line(
      Array.from({ length: columns }, (_, column) =>
        (row[column] ?? '').padEnd(isAligned ? widths[column] : 0)
      )
    )

  const hasHeader = table.content?.[0].content?.some((cell) => cell.type === 'tableHeader')
  const delimiterLine = line(
    widths.map((width, column) => {
      const dashes = '-'.repeat(isAligned ? width : MIN_COLUMN_WIDTH)
      return delimiters[column]?.(dashes) ?? dashes
    })
  )
  const body = (hasHeader ? rows.slice(1) : rows).map((row) =>
    rowLine(row, isAligned ? widths.length : Math.max(row.length, 1))
  )
  return `\n${rowLine(hasHeader ? rows[0] : [])}${delimiterLine}${body.join('')}`
}
