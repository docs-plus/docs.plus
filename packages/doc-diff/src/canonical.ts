import { compareStrings, isRecord } from './internal'
import { sha256Base64Url } from './sha256'
import {
  type ComputeSectionPrintsOptions,
  DEFAULT_MAX_PRINT_SECTIONS,
  MAX_TOC_ID_LENGTH,
  PREAMBLE_SECTION_KEY,
  SECTION_PRINT_VERSION,
  type SectionInput,
  type SectionPrints,
  VOLATILE_BLOCK_ATTRS
} from './types'

/** Recursively sorts plain JSON keys inside attrs without applying node content rules. */
const canonicalizePlain = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalizePlain)
  if (!isRecord(value)) return value

  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value).sort(compareStrings)) {
    const entry = value[key]
    if (entry === undefined) continue
    out[key] = canonicalizePlain(entry)
  }
  return out
}

/**
 * Sorted, null-free, volatile-free attrs map. Returns undefined when empty so
 * callers drop the key and `{}` hashes the same as absent.
 */
export const canonicalizeAttrs = (
  attrs: Record<string, unknown> | null | undefined
): Record<string, unknown> | undefined => {
  if (!attrs) return undefined
  const keys = Object.keys(attrs)
    .filter(
      (key) => !VOLATILE_BLOCK_ATTRS.has(key) && attrs[key] !== null && attrs[key] !== undefined
    )
    .sort(compareStrings)
  if (keys.length === 0) return undefined

  const out: Record<string, unknown> = {}
  for (const key of keys) out[key] = canonicalizePlain(attrs[key])
  return out
}

const canonicalizeMarks = (marks: unknown[]): unknown[] | undefined => {
  if (marks.length === 0) return undefined
  return marks
    .map((mark) => {
      const normalized = canonicalizeNode(mark)
      return { normalized, key: JSON.stringify(normalized) }
    })
    .sort((a, b) => compareStrings(a.key, b.key))
    .map((entry) => entry.normalized)
}

const isCanonicalTextNode = (node: unknown): node is Record<string, unknown> & { text: string } =>
  isRecord(node) && node.type === 'text' && typeof node.text === 'string'

const sameTextShape = (a: Record<string, unknown>, b: Record<string, unknown>): boolean => {
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  for (let i = 0; i < keysA.length; i += 1) {
    const key = keysA[i]
    if (key !== keysB[i]) return false
    if (key === 'text') continue
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) return false
  }
  return true
}

/**
 * Drops empty text nodes and merges adjacent text nodes with equal marks so
 * raw Yjs edit history hashes the same as `nodeFromJSON` output.
 */
const canonicalizeContent = (children: unknown[]): unknown[] | undefined => {
  const out: unknown[] = []
  for (const rawChild of children) {
    const child = canonicalizeNode(rawChild)
    if (isRecord(child) && child.type === 'text') {
      if (typeof child.text !== 'string' || child.text.length === 0) continue
      const prev = out[out.length - 1]
      if (isCanonicalTextNode(prev) && sameTextShape(prev, child)) {
        prev.text = `${prev.text}${child.text}`
        continue
      }
    }
    out.push(child)
  }
  return out.length === 0 ? undefined : out
}

/**
 * Normal-form JSON for a ProseMirror node or node list. Strips volatile and null
 * attrs, sorts marks, drops empty text or `content: []`, and merges adjacent equal-mark text.
 */
export const canonicalizeNode = (node: unknown): unknown => {
  if (Array.isArray(node)) return node.map(canonicalizeNode)
  if (!isRecord(node)) return node

  const out: Record<string, unknown> = {}
  for (const key of Object.keys(node).sort(compareStrings)) {
    const value = node[key]
    if (value === undefined) continue
    if (key === 'attrs' && isRecord(value)) {
      const attrs = canonicalizeAttrs(value)
      if (attrs !== undefined) out.attrs = attrs
      continue
    }
    if (key === 'marks' && Array.isArray(value)) {
      const marks = canonicalizeMarks(value)
      if (marks !== undefined) out.marks = marks
      continue
    }
    if (key === 'content' && Array.isArray(value)) {
      const content = canonicalizeContent(value)
      if (content !== undefined) out.content = content
      continue
    }
    out[key] = canonicalizeNode(value)
  }
  return out
}

/** Canonical JSON equality string for one ProseMirror JSON node or list. */
export const canonicalHash = (node: unknown): string => JSON.stringify(canonicalizeNode(node))

/** Heading first, then body nodes, so hash and changeset read one list. */
export const sectionNodes = (section: SectionInput): Record<string, unknown>[] =>
  section.heading === null ? section.nodes : [section.heading, ...section.nodes]

/** Synchronous normal-form JSON key for one Section, including its heading. */
export const canonicalSection = (section: SectionInput): string =>
  canonicalHash(sectionNodes(section))

/**
 * True for a well-formed UTF-16 `toc-id` of 1 to 36 chars with no C0/C1 control
 * characters. Matches `channels.id` (`varchar(36)`) so prints never fail INSERT.
 */
export const isUsableTocId = (value: unknown): value is string => {
  if (typeof value !== 'string') return false
  if (value.length < 1 || value.length > MAX_TOC_ID_LENGTH) return false
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return false
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0
      if (next < 0xdc00 || next > 0xdfff) return false
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false
    }
  }
  return true
}

/** Synchronous 16-byte base64url SHA-256 print of one Section's normal form. */
export const hashSectionPrint = (section: SectionInput): string =>
  sha256Base64Url(canonicalSection(section), 16)

const rawSectionTocId = (section: SectionInput): unknown => {
  if (section.heading !== null && isRecord(section.heading.attrs)) {
    if ('toc-id' in section.heading.attrs) return section.heading.attrs['toc-id']
  }
  return section.tocId
}

const hasNonEmptyContent = (node: Record<string, unknown>): boolean => {
  const content = node.content
  if (!Array.isArray(content) || content.length === 0) return false
  for (const child of content) {
    if (!isRecord(child)) return true
    if (child.type !== 'text') return true
    if (typeof child.text === 'string' && child.text.length > 0) return true
  }
  return false
}

const isEmptySection = (section: SectionInput): boolean => {
  if (section.nodes.length > 0) return false
  if (section.heading === null) return true
  return !hasNonEmptyContent(section.heading)
}

/**
 * Computes versioned Section prints (`{ v, s, o }`), including non-empty Preamble
 * under `PREAMBLE_SECTION_KEY`. Returns null when the Section cap is exceeded.
 */
export const computeSectionPrints = (
  sections: readonly SectionInput[],
  options?: ComputeSectionPrintsOptions
): SectionPrints | null => {
  const maxSections = options?.maxSections ?? DEFAULT_MAX_PRINT_SECTIONS
  if (sections.length > maxSections) return null

  const tocIdCounts = new Map<string, number>()
  for (const section of sections) {
    if (section.heading === null) continue
    const rawId = rawSectionTocId(section)
    if (isUsableTocId(rawId)) {
      tocIdCounts.set(rawId, (tocIdCounts.get(rawId) ?? 0) + 1)
    }
  }

  const s: Record<string, string> = {}
  const orderedKeys: string[] = []
  for (const section of sections) {
    if (isEmptySection(section)) continue

    if (section.heading === null) {
      s[PREAMBLE_SECTION_KEY] = hashSectionPrint(section)
      orderedKeys.push(PREAMBLE_SECTION_KEY)
      continue
    }

    const rawId = rawSectionTocId(section)
    if (!isUsableTocId(rawId)) continue
    if (tocIdCounts.get(rawId) !== 1) continue

    Object.defineProperty(s, rawId, {
      value: hashSectionPrint(section),
      enumerable: true,
      writable: true,
      configurable: true
    })
    orderedKeys.push(rawId)
  }

  return {
    v: SECTION_PRINT_VERSION,
    s,
    o: sha256Base64Url(JSON.stringify(orderedKeys), 16)
  }
}

/** Runtime guard for stored `Documents.sectionPrints` JSONB. */
export const parseSectionPrints = (raw: unknown): SectionPrints | null => {
  if (!isRecord(raw)) return null
  if (typeof raw.v !== 'string' || raw.v.length === 0) return null
  if (!isRecord(raw.s)) return null
  if (raw.o !== undefined && (typeof raw.o !== 'string' || raw.o.length === 0)) return null

  const s: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw.s)) {
    if (typeof value !== 'string' || value.length === 0) return null
    Object.defineProperty(s, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true
    })
  }
  return raw.o !== undefined ? { v: raw.v, s, o: raw.o } : { v: raw.v, s }
}

const collectUnmatchedAnchorHashes = (
  anchorPrints: SectionPrints,
  headPrints: SectionPrints
): Set<string> => {
  const hashes = new Set<string>()
  for (const [key, hash] of Object.entries(anchorPrints.s)) {
    if (key === PREAMBLE_SECTION_KEY) continue
    if (!Object.hasOwn(headPrints.s, key)) {
      hashes.add(hash)
    }
  }
  return hashes
}

/**
 * Re-key check: an identical hash dropped from another Anchor key means only the
 * heading's `toc-id` changed, not its content. Accepts a precomputed hash set for O(N) diffs.
 */
export const isRekeyedSectionPrint = (
  headHash: string,
  anchorPrints: SectionPrints,
  headPrints: SectionPrints,
  unmatchedAnchorHashes?: ReadonlySet<string>
): boolean => {
  if (unmatchedAnchorHashes) return unmatchedAnchorHashes.has(headHash)
  for (const [key, hash] of Object.entries(anchorPrints.s)) {
    if (key === PREAMBLE_SECTION_KEY) continue
    if (hash === headHash && !Object.hasOwn(headPrints.s, key)) return true
  }
  return false
}

/**
 * Computes changed heading `toc-id`s between Anchor and Head prints.
 * Returns null on form-version mismatch. Excludes Preamble (`PREAMBLE_SECTION_KEY`)
 * and suppresses pure re-keys whose content hash matches an unmatched Anchor entry.
 */
export const diffSectionPrints = (
  anchorPrints: SectionPrints,
  headPrints: SectionPrints
): string[] | null => {
  if (anchorPrints.v !== headPrints.v) return null

  const unmatchedAnchorHashes = collectUnmatchedAnchorHashes(anchorPrints, headPrints)
  const changedTocIds: string[] = []

  for (const [tocId, headHash] of Object.entries(headPrints.s)) {
    if (tocId === PREAMBLE_SECTION_KEY || !isUsableTocId(tocId)) continue

    if (Object.hasOwn(anchorPrints.s, tocId)) {
      if (anchorPrints.s[tocId] !== headHash) {
        changedTocIds.push(tocId)
      }
      continue
    }

    if (!isRekeyedSectionPrint(headHash, anchorPrints, headPrints, unmatchedAnchorHashes)) {
      changedTocIds.push(tocId)
    }
  }

  return changedTocIds
}
