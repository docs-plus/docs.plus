import type { TokenEncoder } from '@tiptap/pm/changeset'
import type { Mark, Node as PMNode } from '@tiptap/pm/model'

import { canonicalizeAttrs } from './canonical'
import type { DiffToken } from './types'

/** Above every Unicode code point, so `markSetId * MARK_STRIDE + char` stays injective. */
const MARK_STRIDE = 0x200000

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** Sorted, null-free, volatile-free attrs string matching `canonicalizeNode`. */
const stableAttrs = (attrs: Record<string, unknown> | null | undefined): string => {
  const canonical = canonicalizeAttrs(attrs)
  return canonical === undefined ? '' : JSON.stringify(canonical)
}

const builtInEncoders = new WeakSet<TokenEncoder<DiffToken>>()

/** Internal check so passing `buildDiffTokenEncoder()` explicitly keeps the fast block-key path. */
export const isBuiltInDiffTokenEncoder = (encoder: TokenEncoder<DiffToken>): boolean =>
  builtInEncoders.has(encoder)

/**
 * Token encoder that sees marks and attrs, which the library default ignores.
 * Interning mark sets to integers keeps the library's cheap prefix/suffix trim
 * alive; a fresh object per character destroys it.
 */
export const buildDiffTokenEncoder = (): TokenEncoder<DiffToken> => {
  const markSetIds = new Map<string, number>()

  const markSetId = (marks: readonly Mark[]): number => {
    if (marks.length === 0) return 0
    const key = marks
      .map((mark) => `${mark.type.name}(${stableAttrs(mark.attrs)})`)
      .sort(compareStrings)
      .join('|')
    let id = markSetIds.get(key)
    if (id === undefined) {
      id = markSetIds.size + 1
      markSetIds.set(key, id)
    }
    return id
  }

  const encoder: TokenEncoder<DiffToken> = {
    encodeCharacter: (char: number, marks: readonly Mark[]): DiffToken =>
      markSetId(marks) * MARK_STRIDE + char,
    encodeNodeStart: (node: PMNode): DiffToken => `<${node.type.name}|${stableAttrs(node.attrs)}`,
    encodeNodeEnd: (node: PMNode): DiffToken => `>${node.type.name}`,
    compareTokens: (a: DiffToken, b: DiffToken): boolean => a === b
  }
  builtInEncoders.add(encoder)
  return encoder
}
