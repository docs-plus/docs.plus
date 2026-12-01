import { createHmac, timingSafeEqual } from 'crypto'

const SNOWFLAKE_RE = /^\d{17,22}$/
const BLOCK_STARTER_RE = /^\s{0,3}(?:#{1,6}(?:\s|$)|>|```|~~~)/
const INDENTED_CODE_RE = /^(?: {4}|\t)/
const MAX_TABLE_HEADER_LEN = 60
const DEFAULT_MAX_TABLE_OUTPUT_CHARS = 32_000

const CTRL_OR_BIDI_INLINE = (cp: number): boolean =>
  cp < 32 || cp === 127 || (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069)

const CTRL_OR_BIDI_MULTILINE = (cp: number): boolean =>
  (cp < 32 && cp !== 10 && cp !== 9) ||
  cp === 127 ||
  (cp >= 0x202a && cp <= 0x202e) ||
  (cp >= 0x2066 && cp <= 0x2069)

function stripControlChars(input: string, predicate: (cp: number) => boolean): string {
  let out = ''
  for (const ch of input) {
    const cp = ch.codePointAt(0) ?? 32
    out += predicate(cp) ? ' ' : ch
  }
  return out
}

/** Splits Markdown into prose and fenced code segments, handling both ``` and ~~~ fences. */
export function splitMarkdownFences(markdown: string): Array<{ text: string; isCode: boolean }> {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const segments: Array<{ text: string; isCode: boolean }> = []
  let buffer: string[] = []
  let fenceChar: '`' | '~' | null = null
  let fenceLen = 0

  const flush = (isCode: boolean): void => {
    if (buffer.length === 0) return
    segments.push({ text: buffer.join('\n'), isCode })
    buffer = []
  }

  for (const line of lines) {
    if (!fenceChar) {
      const open = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
      if (open) {
        const marker = open[1]
        const char = marker[0] as '`' | '~'
        const rest = line.slice(open[0].length)
        // CommonMark forbids backticks in the info string of a backtick fence.
        if (char === '~' || !rest.includes('`')) {
          flush(false)
          fenceChar = char
          fenceLen = marker.length
          buffer.push(line)
          continue
        }
      }
      buffer.push(line)
    } else {
      buffer.push(line)
      const trimmed = line.trimEnd()
      const close = /^\s{0,3}(`{3,}|~{3,})$/.exec(trimmed)
      if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) {
        flush(true)
        fenceChar = null
        fenceLen = 0
      }
    }
  }

  flush(fenceChar !== null)
  return segments
}

function findClosingBackticks(input: string, fromIdx: number, tickLen: number): number {
  let i = fromIdx
  while (i < input.length) {
    if (input[i] === '`') {
      let run = 1
      while (input[i + run] === '`') run += 1
      if (run === tickLen) return i
      i += run
      continue
    }
    i += 1
  }
  return -1
}

function stripHtmlComments(input: string): string {
  let out = input
  let prev: string
  do {
    prev = out
    out = out.replace(/<!--[\s\S]*?-->/g, '')
  } while (out !== prev)
  return out
}

function stripTagsQuoteAware(input: string): string {
  let out = input
  let prev: string
  do {
    prev = out
    out = out.replace(/<(?:[^>"']|"[^"]*"|'[^']*')+>/g, '')
  } while (out !== prev)
  return out
}

function preserveBreaksOutsideTableRows(input: string): string {
  return input
    .split('\n')
    .map((line) => {
      const brReplacement = /^\s*\|/.test(line) ? ' · ' : '\n'
      return transformOutsideInlineCode(line, (chunk) =>
        chunk.replace(/<br\s*\/?>/gi, brReplacement).replace(/<\/p>/gi, '\n\n')
      )
    })
    .join('\n')
}

function transformOutsideInlineCode(input: string, transform: (chunk: string) => string): string {
  let out = ''
  let plainStart = 0
  let i = 0

  while (i < input.length) {
    if (input[i] === '\\' && input[i + 1] === '`') {
      i += 2
      continue
    }
    if (input[i] === '`') {
      let ticks = 1
      while (input[i + ticks] === '`') ticks += 1
      const closeIdx = findClosingBackticks(input, i + ticks, ticks)
      if (closeIdx !== -1) {
        if (i > plainStart) out += transform(input.slice(plainStart, i))
        out += input.slice(i, closeIdx + ticks)
        i = closeIdx + ticks
        plainStart = i
        continue
      }
      i += ticks
      continue
    }
    i += 1
  }

  if (plainStart < input.length) {
    out += transform(input.slice(plainStart))
  }
  return out
}

function stripHtmlCommentsAndTags(
  input: string,
  opts?: { preserveBreaks?: boolean; stripPictureBlocks?: boolean }
): string {
  let out = transformOutsideInlineCode(input, (chunk) => {
    let stripped = stripHtmlComments(chunk)
    if (opts?.stripPictureBlocks) {
      let prev: string
      do {
        prev = stripped
        stripped = stripped.replace(/<picture[\s\S]*?<\/picture>/gi, '')
      } while (stripped !== prev)
    }
    return stripped
  })
  if (opts?.preserveBreaks) {
    out = preserveBreaksOutsideTableRows(out)
  }
  return transformOutsideInlineCode(out, stripTagsQuoteAware)
}

export function isDiscordSnowflake(value: string | undefined | null): value is string {
  return typeof value === 'string' && SNOWFLAKE_RE.test(value)
}

export function verifyGitHubSignature(
  rawBody: Uint8Array,
  signatureHeader: string | null,
  secret: string
): boolean {
  if (!signatureHeader || !signatureHeader.startsWith('sha256=') || !secret) return false
  const receivedHex = signatureHeader.slice(7).trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(receivedHex)) return false

  const expected = createHmac('sha256', secret).update(rawBody).digest()
  const received = Buffer.from(receivedHex, 'hex')
  if (expected.length !== received.length) return false
  return timingSafeEqual(expected, received)
}

/** Strips control chars and bidi overrides while keeping Persian ZWNJ and emoji ZWJ intact. */
export function cleanText(input: string): string {
  return stripControlChars(input, CTRL_OR_BIDI_INLINE)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\]\(/g, '] (')
}

export function sanitizeChip(label: string): string {
  const cleaned = cleanText(label).replace(/`/g, '')
  if (!cleaned) return ''
  return cleaned.length > 30 ? `${cleaned.slice(0, 29)}…` : cleaned
}

export function isSafeHttpsUrl(url: string | undefined | null): url is string {
  if (!url) return false
  try {
    const parsed = new URL(url.trim())
    return parsed.protocol === 'https:'
  } catch {
    return false
  }
}

const TAG_ATTR_REGEXES = {
  srcset: /\bsrcset\s*=\s*(?:"([^"]*)"|'([^']*)')/i,
  media: /\bmedia\s*=\s*(?:"([^"]*)"|'([^']*)')/i,
  src: /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i
} as const

function readTagAttr(tag: string, attrName: keyof typeof TAG_ATTR_REGEXES): string | null {
  const match = TAG_ATTR_REGEXES[attrName].exec(tag)
  return match ? (match[1] ?? match[2] ?? null) : null
}

function extractBannerUrl(proseSegments: string[]): string | null {
  const tagRe = /<(source|img)(?:\s+(?:[^>"']|"[^"]*"|'[^']*')+)?\/?>/gi

  for (const prose of proseSegments) {
    const pictureMatch = /<picture[\s\S]*?<\/picture>/i.exec(prose)
    if (!pictureMatch) continue
    const block = pictureMatch[0]
    let darkCandidate: string | null = null
    let sourceCandidate: string | null = null
    let imgCandidate: string | null = null

    for (const match of block.matchAll(tagRe)) {
      const tag = match[0]
      const name = match[1].toLowerCase()
      if (name === 'source') {
        const srcset = readTagAttr(tag, 'srcset')
        const media = readTagAttr(tag, 'media') ?? ''
        if (!srcset) continue
        if (/prefers-color-scheme:\s*dark/i.test(media) && !darkCandidate) {
          darkCandidate = srcset
        } else if (!sourceCandidate) {
          sourceCandidate = srcset
        }
      } else if (name === 'img' && !imgCandidate) {
        imgCandidate = readTagAttr(tag, 'src')
      }
    }

    const chosen = darkCandidate ?? sourceCandidate ?? imgCandidate
    if (isSafeHttpsUrl(chosen)) return chosen.trim()
  }

  for (const prose of proseSegments) {
    for (const match of prose.matchAll(tagRe)) {
      if (match[1].toLowerCase() !== 'img') continue
      const src = readTagAttr(match[0], 'src')
      if (isSafeHttpsUrl(src)) return src.trim()
    }
  }

  return null
}

export function stripHtmlAndExtractBanner(markdown: string): {
  text: string
  bannerUrl: string | null
} {
  const segments = splitMarkdownFences(markdown)
  const uncommentedProse = segments
    .filter((seg) => !seg.isCode)
    .map((seg) => transformOutsideInlineCode(seg.text, stripHtmlComments))

  const bannerUrl = extractBannerUrl(uncommentedProse)

  const cleanedSegments = segments.map((seg) => {
    if (seg.isCode) {
      return stripControlChars(seg.text, CTRL_OR_BIDI_MULTILINE)
    }
    const stripped = stripHtmlCommentsAndTags(seg.text, {
      preserveBreaks: true,
      stripPictureBlocks: true
    })
    return stripControlChars(stripped, CTRL_OR_BIDI_MULTILINE).replace(/\n{3,}/g, '\n\n')
  })

  return {
    text: cleanedSegments.join('\n').trim(),
    bannerUrl
  }
}

function countTrailingBackslashes(input: string, beforeIdx: number): number {
  let count = 0
  for (let i = beforeIdx - 1; i >= 0 && input[i] === '\\'; i -= 1) {
    count += 1
  }
  return count
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim()
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
  if (trimmed.endsWith('|') && countTrailingBackslashes(trimmed, trimmed.length - 1) % 2 === 0) {
    trimmed = trimmed.slice(0, -1)
  }

  const cells: string[] = []
  let current = ''
  let codeTickLen = 0

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]

    if (ch === '\\') {
      const next = trimmed[i + 1]
      if (next === '|') {
        current += '|'
        i += 1
        continue
      }
      if (codeTickLen === 0 && (next === '\\' || next === '`')) {
        current += `\\${next}`
        i += 1
        continue
      }
      current += ch
      continue
    }

    if (ch === '`') {
      let ticks = 1
      while (trimmed[i + ticks] === '`') ticks += 1
      if (codeTickLen === 0) {
        if (findClosingBackticks(trimmed, i + ticks, ticks) !== -1) {
          codeTickLen = ticks
        }
      } else if (ticks === codeTickLen) {
        codeTickLen = 0
      }
      current += '`'.repeat(ticks)
      i += ticks - 1
      continue
    }

    if (ch === '|' && codeTickLen === 0) {
      cells.push(current.trim())
      current = ''
      continue
    }

    current += ch
  }
  cells.push(current.trim())
  return cells
}

function isTableDelimiterRow(line: string, expectedCols: number): boolean {
  if (!line.includes('|') || INDENTED_CODE_RE.test(line)) return false
  const cells = splitTableRow(line)
  if (cells.length !== expectedCols || cells.length === 0) return false
  return cells.every((cell) => /^:?-{1,}:?$/.test(cell))
}

function formatTableRowAsBullet(headers: string[], cells: string[]): string | null {
  const colCount = headers.length
  const useHeaderLabels = colCount >= 3
  const lead = cells[0] ?? ''
  const details: string[] = []

  for (let idx = 1; idx < colCount; idx += 1) {
    const val = cells[idx] ?? ''
    if (!val) continue
    const header = useHeaderLabels ? (headers[idx] ?? '').slice(0, MAX_TABLE_HEADER_LEN).trim() : ''
    details.push(header ? `${header}: ${val}` : val)
  }

  if (lead && details.length > 0) return `- ${lead} — ${details.join(' · ')}`
  if (lead) return `- ${lead}`
  if (details.length > 0) return `- ${details.join(' · ')}`
  return null
}

function convertTablesInProse(prose: string, budget: { remaining: number }): string {
  const lines = prose.split('\n')
  const out: string[] = []

  let i = 0
  while (i < lines.length) {
    if (budget.remaining <= 0) {
      out.push(lines[i])
      i += 1
      continue
    }

    const headerLine = lines[i]
    const delimLine = lines[i + 1]
    if (!INDENTED_CODE_RE.test(headerLine) && headerLine.includes('|') && delimLine !== undefined) {
      const headers = splitTableRow(headerLine)
      if (headers.length > 0 && isTableDelimiterRow(delimLine, headers.length)) {
        const bodyRows: string[][] = []
        let j = i + 2
        while (
          j < lines.length &&
          lines[j].trim() !== '' &&
          !INDENTED_CODE_RE.test(lines[j]) &&
          !BLOCK_STARTER_RE.test(lines[j]) &&
          lines[j].includes('|')
        ) {
          bodyRows.push(splitTableRow(lines[j]))
          j += 1
        }
        if (bodyRows.length > 0) {
          for (const row of bodyRows) {
            if (budget.remaining <= 0) break
            const bullet = formatTableRowAsBullet(headers, row)
            if (!bullet) continue
            out.push(bullet)
            budget.remaining -= bullet.length + 1
          }
          i = j
          continue
        }
      }
    }
    out.push(headerLine)
    budget.remaining -= headerLine.length + 1
    i += 1
  }

  return out.join('\n')
}

/** Converts GFM pipe tables outside fenced code blocks into Discord bullet lists. */
export function convertMarkdownTablesToLists(
  markdown: string,
  maxOutputChars = DEFAULT_MAX_TABLE_OUTPUT_CHARS
): string {
  const budget = { remaining: maxOutputChars }
  return splitMarkdownFences(markdown)
    .map((seg) => {
      if (seg.isCode) {
        budget.remaining -= seg.text.length + 1
        return seg.text
      }
      return convertTablesInProse(seg.text, budget)
    })
    .join('\n')
}

function findSafeCutIndex(text: string, limit: number): number {
  if (text.length <= limit) return text.length
  const window = text.slice(0, limit)

  const paraBreak = window.lastIndexOf('\n\n')
  if (paraBreak >= Math.floor(limit * 0.75)) return paraBreak

  const lineBreak = window.lastIndexOf('\n')
  if (lineBreak >= Math.floor(limit * 0.55)) return lineBreak

  if (paraBreak >= Math.floor(limit * 0.55)) return paraBreak

  const wordBreak = window.lastIndexOf(' ')
  if (wordBreak >= Math.floor(limit * 0.45)) return wordBreak

  return limit
}

function stripTrailingOrphanHeading(text: string): string {
  let out = text.trimEnd()
  while (true) {
    const lastNewline = out.lastIndexOf('\n')
    if (lastNewline === -1) break
    const tail = out.slice(lastNewline + 1).trim()
    if (!/^#{1,6}\s+/.test(tail)) break
    out = out.slice(0, lastNewline).trimEnd()
  }
  return out
}

function trimBeforeEllipsis(text: string): string {
  const cleaned = stripTrailingOrphanHeading(text)
  return cleaned.endsWith('.') && !cleaned.endsWith('..') ? cleaned.slice(0, -1) : cleaned
}

export function truncateMarkdownSafe(
  input: string,
  maxLen: number
): { text: string; truncated: boolean } {
  const normalized = input.trim()
  if (normalized.length <= maxLen) return { text: normalized, truncated: false }
  if (maxLen <= 1) return { text: '…'.slice(0, maxLen), truncated: true }

  // Reserve space for a possible closing code fence ("\n```") plus ellipsis.
  let cut = findSafeCutIndex(normalized, maxLen - 5)
  let slice = normalized.slice(0, cut).trimEnd()

  const fenceCount = (slice.match(/```/g) ?? []).length
  if (fenceCount % 2 === 1) {
    const closing = '\n```'
    if (slice.length + closing.length + 1 > maxLen) {
      cut = findSafeCutIndex(slice, maxLen - closing.length - 1)
      slice = slice.slice(0, cut).trimEnd()
    }
    const reopened = (slice.match(/```/g) ?? []).length
    return {
      text: reopened % 2 === 1 ? `${slice}${closing}…` : `${trimBeforeEllipsis(slice)}…`,
      truncated: true
    }
  }

  return { text: `${trimBeforeEllipsis(slice)}…`, truncated: true }
}

export function truncateTitle(input: string, maxLen = 100): string {
  const cleaned = cleanText(input)
  if (cleaned.length <= maxLen) return cleaned
  const cut = findSafeCutIndex(cleaned, maxLen - 1)
  return `${cleaned.slice(0, cut).trimEnd()}…`
}

export function extractCommentExcerpt(body: string | null | undefined, maxLen = 220): string {
  if (!body) return ''
  const withoutCode = stripHtmlComments(body.replace(/\r\n/g, '\n'))
    .replace(/```[\s\S]*?```/g, '[code]')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
  const withoutHtml = stripHtmlCommentsAndTags(withoutCode)

  const lines = withoutHtml
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('>'))

  if (lines.length === 0) return ''
  const joined = cleanText(lines.join(' '))
  if (!joined) return ''
  return truncateTitle(joined, maxLen)
}
