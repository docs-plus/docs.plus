import type { ResolvedPos } from '@tiptap/pm/model'

/** True when `$pos` sits inside any ProseMirror code node (`type.spec.code`). */
export function isInsideCodeBlock($pos: ResolvedPos): boolean {
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if ($pos.node(depth).type.spec.code) return true
  }
  return false
}
