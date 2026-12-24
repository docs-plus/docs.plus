/**
 * Cross-package zero-dependency codec for allowlisted semantic inline Markdown
 * marks (`<span data-text-color="...">`, `<mark data-color="...">` / `==text==`,
 * `<sup>`, `<sub>`), canonical mark priorities, per-parse depth tracking, and
 * safe `Marked` inline-HTML suppression.
 *
 * Kept strictly zero-dependency (besides `./semanticColors`) so any workspace
 * package — including Home `/` and headless server routes — can import it
 * without pulling Yjs, TipTap, ProseMirror, or `marked`.
 */

import { isSemanticDocColor, SEMANTIC_DOC_COLORS, type SemanticDocColor } from './semanticColors'

export const MAX_INLINE_TAG_DEPTH = 32

/**
 * Canonical TipTap Markdown nesting priorities (higher nests outside lower),
 * sitting below `Hyperlink` (1000) and `InlineMarkExit` (105), and above
 * `InlineCode` (101 client / 99 server) and `Bold`/`Italic` (100).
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
  maxDepth?: number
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

const depthByScope = new WeakMap<object, number>()
let activeImplicitScope: object | null = null

/**
 * Bounds synchronous re-entrant tokenization across all inline HTML tag extensions
 * (e.g. alternating `<sup><sub><sup><sub>...`) per parse scope via a `WeakMap` so
 * total cross-tag nesting caps at `maxDepth`, independent parse scopes stay isolated,
 * and state always resets cleanly via `try/finally` even when `fn` throws.
 *
 * When `scope` is omitted (e.g. inside `@tiptap/markdown`'s `tokenize`, which allocates a
 * fresh helper object per recursive call), a fresh per-root-parse scope token is bound for
 * the synchronous duration of the root call and deleted from the `WeakMap` on unwind.
 */
export function withInlineTagDepth<T>(
  fn: () => T,
  maxDepth: number = MAX_INLINE_TAG_DEPTH,
  scope?: object
): T | undefined {
  if (maxDepth < 1) return undefined

  const targetScope = scope ?? activeImplicitScope ?? {}
  const current = depthByScope.get(targetScope) ?? 0
  if (current >= maxDepth) return undefined

  const prevImplicit = activeImplicitScope
  depthByScope.set(targetScope, current + 1)
  if (!scope) activeImplicitScope = targetScope
  try {
    return fn()
  } finally {
    if (!scope) activeImplicitScope = prevImplicit
    if (current === 0) {
      depthByScope.delete(targetScope)
    } else {
      depthByScope.set(targetScope, current)
    }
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
 * Single-pass lazy index of every backtick run from `startOffset` up to the next blank line,
 * grouped by run length. Closing backticks inside CommonMark code spans are never backslash-
 * escaped, so indexing raw runs lets every opening backtick advance monotonically in amortized
 * O(1) — preventing O(N^(3/2)) rescans on payloads with hundreds of distinct backtick lengths.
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
 * Matches one strictly allowlisted inline HTML tag at offset `0` of `src` with:
 * - balanced same-tag nesting capped at `maxDepth` (ignoring prefix lookalikes like `<spanish>`),
 * - O(N) lazy-indexed inline backtick code-span skipping (exact backtick run length),
 * - blank-line termination (`\n\n` / `\r\n\r\n`), and
 * - empty-body rejection (`inner.length === 0`).
 *
 * Intentionally avoids an upfront full-string `indexOf(closeTag)` scan: an unclosed flood
 * like `'<sup>'.repeat(100_000)` bails as soon as `depth > maxDepth` or a blank line arrives.
 */
export function matchInlineTag(
  src: string,
  { tag, maxDepth = MAX_INLINE_TAG_DEPTH }: MatchInlineTagOptions
): InlineTagMatch | null {
  if (maxDepth < 1 || src.length === 0 || src.charCodeAt(0) !== 60 /* < */) return null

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
        if (depth > maxDepth) return null
        i += openPrefix.length
        continue
      }
    }

    i += 1
  }

  return null
}

/**
 * Builds canonical TipTap-compatible Markdown hooks (`priority`, `markdownTokenName`,
 * `markdownTokenizer`, `parseMarkdown`, `renderMarkdown`) for one of the four allowlisted
 * inline marks, shared verbatim by server `markdownExport.ts` and webapp editor extensions.
 */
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
      // `@tiptap/markdown` allocates a fresh `lexer` helper on every recursive call, so
      // omit explicit `scope` and rely on `withInlineTagDepth`'s per-root-parse scope token.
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
 * Configures a caller-supplied `Marked` instance to convert non-allowlisted inline HTML
 * tags into literal `text` tokens (preserving `<https://...>` autolinks and closing
 * `@tiptap/markdown`'s O(N^2) inline HTML lookahead on unclosed short-tag floods), with
 * explicit browser vs server block-HTML handling:
 * - `'suppress-all'` (browser): suppresses block `html` completely so `DOMParser` never runs.
 * - `'allowlisted-prefixes-only'` (server): yields block `html` only on the 4 allowlisted
 *   inline-tag prefixes while preserving CommonMark HTML blocks for nesting-guard checks.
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
