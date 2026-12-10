import type { Node as PMNode } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import { ReplaceStep } from '@tiptap/pm/transform'

/**
 * True only for a single-step content-only edit where `DecorationSet.map()`
 * keeps heading decoration boundaries correct.
 */
export function canMapDecorations(tr: Transaction, oldDoc: PMNode): boolean {
  if (tr.steps.length !== 1) return false

  const step = tr.steps[0]
  if (!(step instanceof ReplaceStep)) return false

  const { slice } = step
  if (slice.openStart > 0 || slice.openEnd > 0) return false

  const $from = oldDoc.resolve(step.from)
  if ($from.depth === 0 || !$from.parent.isTextblock) return false
  if (step.from !== step.to && !$from.sameParent(oldDoc.resolve(step.to))) return false

  for (let i = 0; i < slice.content.childCount; i++) {
    if (slice.content.child(i).type.name === 'heading') return false
  }
  return true
}
