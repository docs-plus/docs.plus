import type { TokenEncoder } from '@tiptap/pm/changeset'

/**
 * Editor-regenerated attrs that are not content edits. The author walk skips them
 * too, so an identity rewrite or column drag never outranks a real editor.
 */
export const VOLATILE_BLOCK_ATTRS: ReadonlySet<string> = new Set(['toc-id', 'keyId', 'colwidth'])

/**
 * Bump when normal-form rules, SHA-256 truncation (16 bytes base64url), or
 * `PREAMBLE_SECTION_KEY` change. `VOLATILE_BLOCK_ATTRS` changes update
 * `SECTION_PRINT_VERSION` automatically.
 */
export const SECTION_PRINT_FORMAT_REV = 1

export const SECTION_PRINT_VERSION = `${SECTION_PRINT_FORMAT_REV}:${[...VOLATILE_BLOCK_ATTRS].sort().join(',')}`

/** Reserved key for pre-heading Preamble nodes; 0 chars never collides with a 1-36 char toc-id. */
export const PREAMBLE_SECTION_KEY = ''

export const MAX_TOC_ID_LENGTH = 36

export const DEFAULT_MAX_PRINT_SECTIONS = 1_000

/** 1M cells is a 4 MB Int32Array per in-flight diff and still matches 1000x1000 blocks exactly. */
export const MAX_DIFF_LCS_CELLS = 1_000_000

/** Token budget (A + B) per Myers shard, kept well below prosemirror-changeset's 5000 cap. */
export const DEFAULT_MAX_BLOCK_TOKENS = 2_500

/** Numbers for characters, strings for nodes, so the two can never compare equal. */
export type DiffToken = number | string

export interface BlockKey {
  hash: string
  nodeType: string
}

export type BlockMatch =
  | { kind: 'unchanged'; a: number; b: number }
  | { kind: 'changed'; a: number; b: number }
  | { kind: 'removed'; a: number }
  | { kind: 'added'; b: number }

export interface DocRange {
  from: number
  to: number
}

export type BlockRange = DocRange

export interface TextChangeSpan {
  fromA: number
  toA: number
  fromB: number
  toB: number
}

export interface DiffDocRangesOptions {
  /** Doc-relative slice in docA (defaults to whole docA). */
  rangeA?: DocRange
  /** Doc-relative slice in docB (defaults to whole docB). */
  rangeB?: DocRange
  /** Max combined tokens (A + B) per Myers shard before recursing or marking coarse. */
  maxBlockTokens?: number
  /** Max DP cells for block-level LCS matching. */
  maxLcsCells?: number
  /** Run ProseMirror word-boundary simplification on final spans (default true). */
  simplify?: boolean
  /** Custom token encoder (defaults to `buildDiffTokenEncoder()`). */
  encoder?: TokenEncoder<DiffToken>
}

export interface DiffDocRangesResult {
  changes: TextChangeSpan[]
  coarse: boolean
}

export interface SectionInput {
  tocId: string | null
  heading: Record<string, unknown> | null
  nodes: Record<string, unknown>[]
}

export interface SectionPrints {
  v: string
  s: Record<string, string>
  /** SHA-256 hash of ordered section keys so pure reorders differ in Postgres JSONB equality. */
  o?: string
}

export interface ComputeSectionPrintsOptions {
  maxSections?: number
}

export interface MatchDocBlocksResult {
  matches: BlockMatch[]
  startsA: number[]
  startsB: number[]
  blocksBefore: number
  blocksAfter: number
  coarse: boolean
}
