// Keep this file free of dependencies besides `./semanticColors`. Home `/` and the headless server
// routes import it, and they must not load Yjs, TipTap, ProseMirror or `marked`.

import { isSemanticDocColor, SEMANTIC_DOC_COLORS, type SemanticDocColor } from './semanticColors'

export const MAX_INLINE_TAG_DEPTH = 32

/**
 * Higher nests outside lower. These sit below `Hyperlink` (1000) and `InlineMarkExit` (105), and
 * above `InlineCode` (101 client, 99 server) and bold and italic (100).
 */
export const INLINE_MARKDOWN_PRIORITIES = {
  textStyle: 104,
  highlight: 103,
  superscript: 102,
  subscript: 102
} as const

export type SemanticMarkdownMarkName = keyof typeof INLINE_MARKDOWN_PRIORITIES
export type InlineMarkdownTagName = 'mark' | 'span' | 'sup' | 'sub'
export type SafeMarkedBlockHtmlMode = 'suppress-all' | 'allowlisted-prefixes-only'

export interface MatchInlineTagOptions {
  tag: InlineMarkdownTagName
}

export interface InlineTagMatch {
  raw: string
  inner: string
  color?: SemanticDocColor
}

type MarkdownTokenLike = {
  type?: string
  raw?: string
  text?: string
  tokens?: MarkdownTokenLike[]
  [key: string]: unknown
}

type MarkdownJsonNodeLike = {
  type?: string
  attrs?: Record<string, unknown>
  content?: MarkdownJsonNodeLike[]
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>
  text?: string
}

type MarkdownParseHelpersLike = {
  parseInline: (tokens: MarkdownTokenLike[]) => MarkdownJsonNodeLike[]
  applyMark: (
    markType: string,
    content: MarkdownJsonNodeLike[],
    attrs?: Record<string, unknown>
  ) => {
    mark: string
    content: MarkdownJsonNodeLike[]
    attrs?: Record<string, unknown>
  }
}

type MarkdownRendererHelpersLike = {
  renderChildren: (
    nodes: MarkdownJsonNodeLike | MarkdownJsonNodeLike[],
    separator?: string
  ) => string
}

type MarkedTagContextLike = {
  rules: { inline: { tag: RegExp } }
}

type MarkedFencesToken = { codeBlockStyle?: string } | undefined

type MarkedListContextLike = {
  lexer: {
    options: {
      extensions?: {
        block?: ((this: { lexer: unknown }, src: string, tokens: unknown[]) => unknown)[]
      } | null
    }
  }
}

const NUMBER_OR_LETTER_MARKER_RE = /^[ \t]*(?:\d+|[a-z]+)[.)][ \t\n]/i

type SafeMarkedExtensionLike = {
  tokenizer?: {
    fences?(this: object, src: string): MarkedFencesToken | false
    list?(this: object, src: string): unknown
    html?(src: string): unknown
    tag?(this: MarkedTagContextLike, src: string): unknown
  } | null
}

type MarkedLike = {
  use(extension: SafeMarkedExtensionLike): unknown
}

interface InlineMarkSpec {
  readonly tag: InlineMarkdownTagName
  readonly startPrefix: string
  readonly openRe: RegExp
  readonly colorAttr?: 'data-color' | 'data-text-color'
  readonly plainHighlight?: boolean
}

const HIGHLIGHT_MARKDOWN_RE = /^(==)(?!\s)([^=]*[^=\s])(==)/

const INLINE_MARK_SPECS: Record<SemanticMarkdownMarkName, InlineMarkSpec> = {
  textStyle: {
    tag: 'span',
    startPrefix: '<span data-text-color=',
    openRe: /^<span data-text-color=(["'])([a-z]+)\1>/,
    colorAttr: 'data-text-color'
  },
  highlight: {
    tag: 'mark',
    startPrefix: '<mark data-color=',
    openRe: /^<mark data-color=(["'])([a-z]+)\1>/,
    colorAttr: 'data-color',
    plainHighlight: true
  },
  superscript: {
    tag: 'sup',
    startPrefix: '<sup>',
    openRe: /^<sup>/
  },
  subscript: {
    tag: 'sub',
    startPrefix: '<sub>',
    openRe: /^<sub>/
  }
}

const SPEC_BY_TAG: Record<InlineMarkdownTagName, InlineMarkSpec> = {
  span: INLINE_MARK_SPECS.textStyle,
  mark: INLINE_MARK_SPECS.highlight,
  sup: INLINE_MARK_SPECS.superscript,
  sub: INLINE_MARK_SPECS.subscript
}

// CommonMark 0–3 leading spaces (tabs start an indented code block). Derived from
// `INLINE_MARK_SPECS` so server `'allowlisted-prefixes-only'` mode stays in lockstep.
const ALLOWLISTED_INLINE_TAG_START_RE = new RegExp(
  `^ {0,3}(?:${Object.values(INLINE_MARK_SPECS)
    .map((spec) => spec.startPrefix)
    .join('|')})`
)

const COLOR_TAG_OPEN_PREFIXES = Object.values(INLINE_MARK_SPECS)
  .filter((spec): spec is InlineMarkSpec & { colorAttr: string } => Boolean(spec.colorAttr))
  .map((spec) => `${spec.tag} ${spec.colorAttr}`)
  .join('|')

/**
 * Matches any allowlisted colored open tag (`<mark data-color="<hue>">` or
 * `<span data-text-color="<hue>">`) with a valid semantic hue and matching quotes.
 */
export const SEMANTIC_COLOR_OPEN_TAG_RE = new RegExp(
  `<(?:${COLOR_TAG_OPEN_PREFIXES})=(["'])(?:${SEMANTIC_DOC_COLORS.join('|')})\\1>`
)

/**
 * Returns true when `line` begins (within CommonMark's 0–3 leading spaces) with one
 * of the four allowlisted inline-mark tag prefixes.
 */
export function isAllowlistedInlineTagLine(line: string): boolean {
  return ALLOWLISTED_INLINE_TAG_START_RE.test(line)
}

const earliestIndex = (a: number, b: number): number =>
  a === -1 ? b : b === -1 ? a : Math.min(a, b)

let inlineTagDepth = 0

/** Stops alternating tags such as `<sup><sub>…` from recursing without a limit. */
export function withInlineTagDepth<T>(fn: () => T): T | undefined {
  if (inlineTagDepth >= MAX_INLINE_TAG_DEPTH) return undefined
  inlineTagDepth += 1
  try {
    return fn()
  } finally {
    inlineTagDepth -= 1
  }
}

const isTagOpenDelimiter = (code: number): boolean =>
  code === 62 /* > */ ||
  code === 32 /* space */ ||
  code === 9 /* \t */ ||
  code === 10 /* \n */ ||
  code === 13 /* \r */

/**
 * Returns true when `src[pos]` starts a line break (`\n` or `\r\n`) immediately
 * followed by an optional horizontal-whitespace-only line and another line break.
 */
function isBlankLineBreak(src: string, pos: number): boolean {
  const len = src.length
  let next = pos
  if (src.charCodeAt(next) === 13 /* \r */) {
    if (next + 1 < len && src.charCodeAt(next + 1) === 10 /* \n */) {
      next += 2
    } else {
      return false
    }
  } else if (src.charCodeAt(next) === 10 /* \n */) {
    next += 1
  } else {
    return false
  }

  while (next < len) {
    const ch = src.charCodeAt(next)
    if (ch === 32 /* space */ || ch === 9 /* \t */) {
      next += 1
      continue
    }
    return ch === 10 /* \n */ || (ch === 13 /* \r */ && src.charCodeAt(next + 1) === 10)
  }
  return false
}

type BacktickRunIndex = Map<number, { ends: number[]; cursor: number }>

/**
 * Ends of the backtick runs up to the next blank line, by run length. Each opening run then moves
 * forward only, so many different run lengths cannot cause repeated scans.
 */
function indexBacktickRunEnds(src: string, startOffset: number): BacktickRunIndex {
  const runs: BacktickRunIndex = new Map()
  const len = src.length
  for (let j = startOffset; j < len;) {
    const ch = src.charCodeAt(j)
    if ((ch === 10 || ch === 13) && isBlankLineBreak(src, j)) break
    if (ch === 96 /* ` */) {
      let runEnd = j + 1
      while (runEnd < len && src.charCodeAt(runEnd) === 96) runEnd += 1
      const tickLen = runEnd - j
      const entry = runs.get(tickLen)
      if (entry) entry.ends.push(runEnd)
      else runs.set(tickLen, { ends: [runEnd], cursor: 0 })
      j = runEnd
      continue
    }
    j += 1
  }
  return runs
}

function matchAllowlistedOpen(
  src: string,
  tag: InlineMarkdownTagName
): { openEnd: number; color?: SemanticDocColor } | null {
  const spec = SPEC_BY_TAG[tag]
  const match = spec.openRe.exec(src)
  if (!match) return null
  if (!spec.colorAttr) return { openEnd: match[0].length }
  const hue = match[2]
  return isSemanticDocColor(hue) ? { openEnd: match[0].length, color: hue } : null
}

/**
 * Matches one allowlisted tag at the start of `src`. A closing tag inside a code span does not
 * count, and a blank line ends the search. It does not look for the closing tag first, because
 * that makes a long run of unclosed tags quadratic.
 */
export function matchInlineTag(src: string, { tag }: MatchInlineTagOptions): InlineTagMatch | null {
  if (src.length === 0 || src.charCodeAt(0) !== 60 /* < */) return null

  const open = matchAllowlistedOpen(src, tag)
  if (!open) return null

  const { openEnd, color } = open
  const closeTag = `</${tag}>`
  const openPrefix = `<${tag}`
  const len = src.length
  let depth = 1
  let backtickRuns: BacktickRunIndex | null = null

  for (let i = openEnd; i < len;) {
    const ch = src.charCodeAt(i)

    if ((ch === 10 || ch === 13) && isBlankLineBreak(src, i)) {
      return null
    }

    // CommonMark backslash escape outside code spans (`\`` or `\<`).
    if (ch === 92 /* \ */) {
      if (i + 1 < len) {
        const next = src.charCodeAt(i + 1)
        if (next !== 10 && next !== 13) {
          i += 2
          continue
        }
      }
      i += 1
      continue
    }

    // Inline code span: skip matching backtick runs so `</mark>` inside code does not close.
    if (ch === 96 /* ` */) {
      backtickRuns ??= indexBacktickRunEnds(src, i)
      let tickEnd = i + 1
      while (tickEnd < len && src.charCodeAt(tickEnd) === 96) tickEnd += 1
      const entry = backtickRuns.get(tickEnd - i)
      if (entry) {
        while (entry.cursor < entry.ends.length && entry.ends[entry.cursor] <= tickEnd) {
          entry.cursor += 1
        }
        if (entry.cursor < entry.ends.length) {
          i = entry.ends[entry.cursor]
          entry.cursor += 1
          continue
        }
      }
      i = tickEnd
      continue
    }

    if (ch === 60 /* < */) {
      if (src.startsWith(closeTag, i)) {
        depth -= 1
        if (depth === 0) {
          const inner = src.slice(openEnd, i)
          if (inner.length === 0) return null
          const raw = src.slice(0, i + closeTag.length)
          return color ? { raw, inner, color } : { raw, inner }
        }
        i += closeTag.length
        continue
      }

      if (
        src.startsWith(openPrefix, i) &&
        i + openPrefix.length < len &&
        isTagOpenDelimiter(src.charCodeAt(i + openPrefix.length))
      ) {
        depth += 1
        if (depth > MAX_INLINE_TAG_DEPTH) return null
        i += openPrefix.length
        continue
      }
    }

    i += 1
  }

  return null
}

/** One set of Markdown hooks for the server export and the editor, so the two cannot drift. */
export function createSemanticMarkdownHooks<Name extends SemanticMarkdownMarkName>(name: Name) {
  const spec = INLINE_MARK_SPECS[name]

  return {
    priority: INLINE_MARKDOWN_PRIORITIES[name],
    markdownTokenName: name,
    markdownTokenizer: {
      name,
      level: 'inline' as const,
      start: (src: string) =>
        spec.plainHighlight
          ? earliestIndex(src.indexOf('=='), src.indexOf(spec.startPrefix))
          : src.indexOf(spec.startPrefix),
      tokenize: (
        src: string,
        _tokens: MarkdownTokenLike[],
        lexer: { inlineTokens: (src: string) => MarkdownTokenLike[] }
      ): MarkdownTokenLike | undefined => {
        if (src.startsWith(spec.startPrefix)) {
          return withInlineTagDepth(() => {
            const match = matchInlineTag(src, { tag: spec.tag })
            if (!match || (spec.colorAttr && !match.color)) return undefined
            return {
              type: name,
              raw: match.raw,
              text: match.inner,
              ...(match.color ? { color: match.color } : {}),
              tokens: lexer.inlineTokens(match.inner)
            }
          })
        }
        if (!spec.plainHighlight) return undefined
        const match = HIGHLIGHT_MARKDOWN_RE.exec(src)
        if (!match) return undefined
        const innerContent = match[2].trim()
        return {
          type: name,
          raw: match[0],
          text: innerContent,
          tokens: lexer.inlineTokens(innerContent)
        }
      }
    },
    parseMarkdown: (token: MarkdownTokenLike, helpers: MarkdownParseHelpersLike) => {
      const children = helpers.parseInline(token.tokens ?? [])
      if (!spec.colorAttr) return helpers.applyMark(name, children)
      if (isSemanticDocColor(token.color)) {
        return helpers.applyMark(name, children, { color: token.color })
      }
      return spec.plainHighlight ? helpers.applyMark(name, children) : children
    },
    renderMarkdown: (node: MarkdownJsonNodeLike, helpers: MarkdownRendererHelpersLike): string => {
      const inner = helpers.renderChildren(node)
      if (!spec.colorAttr) return `<${spec.tag}>${inner}</${spec.tag}>`
      const color = node.attrs?.color
      if (isSemanticDocColor(color)) {
        return `<${spec.tag} ${spec.colorAttr}="${color}">${inner}</${spec.tag}>`
      }
      return spec.plainHighlight ? `==${inner}==` : inner
    }
  }
}

/**
 * Turns other inline HTML into text, and keeps `<https://…>` autolinks. The browser drops block
 * HTML too, so `DOMParser` never runs. The server keeps it, because the nesting check reads it.
 */
export function applySafeMarked<T extends MarkedLike>(
  instance: T,
  { blockHtmlMode }: { blockHtmlMode: SafeMarkedBlockHtmlMode }
): T {
  const extension: SafeMarkedExtensionLike = {
    tokenizer: {
      // Tiptap's code block drops a token whose raw does not start with the fence, so a fence
      // indented by 1 to 3 spaces would vanish. The indented style is its other way in.
      fences(this: object, src: string) {
        if (src[0] !== ' ') return false
        const { fences } = Object.getPrototypeOf(this) as { fences(src: string): MarkedFencesToken }
        const token = fences.call(this, src)
        if (token) token.codeBlockStyle = 'indented'
        return token
      },
      // A quote lexes the list before it again with `list`, and throws on undefined. The built-in
      // one does not know lettered or far indented markers, so ask the extension tokenizers too.
      list(this: object, src: string) {
        const { list } = Object.getPrototypeOf(this) as { list(src: string): unknown }
        const token = list.call(this, src)
        if (token || !NUMBER_OR_LETTER_MARKER_RE.test(src)) return token
        const { lexer } = this as MarkedListContextLike
        for (const tokenize of lexer.options.extensions?.block ?? []) {
          const found = tokenize.call({ lexer }, src, [])
          if (found) return found
        }
        return undefined
      },
      html:
        blockHtmlMode === 'suppress-all'
          ? () => undefined
          : (src: string) => (isAllowlistedInlineTagLine(src) ? undefined : false),
      tag(this: MarkedTagContextLike, src: string) {
        const cap = this.rules.inline.tag.exec(src)
        if (!cap) return undefined
        return {
          type: 'text',
          raw: cap[0],
          text: cap[0]
        }
      }
    }
  }
  instance.use(extension)
  return instance
}
