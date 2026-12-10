import { transactionAffectsNodeType } from '@components/TipTap/extensions/shared/transaction-affects-node-type'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import { ReplaceAroundStep, ReplaceStep } from '@tiptap/pm/transform'
import { TIPTAP_EVENTS, TIPTAP_NODES, TRANSACTION_META } from '@types'

function isPosInsideHeading(doc: PMNode, pos: number): boolean {
  if (pos < 0 || pos > doc.content.size) return false
  const $pos = doc.resolve(pos)
  for (let depth = $pos.depth; depth > 0; depth--) {
    if ($pos.node(depth).type.name === TIPTAP_NODES.HEADING_TYPE) return true
  }
  return false
}

/** True when the transaction should rebuild the flat TOC list (text, structure, or explicit meta). */
export function transactionRequiresTocRebuild(tr: Transaction): boolean {
  if (tr.getMeta(TRANSACTION_META.RENDER_TOC) || tr.getMeta(TIPTAP_EVENTS.NEW_HEADING_CREATED)) {
    return true
  }

  if (!tr.docChanged) return false
  if (transactionAffectsNodeType(tr, TIPTAP_NODES.HEADING_TYPE)) return true

  // `transactionAffectsNodeType` ignores zero-width text insertions inside an existing heading
  // (`from === to`, text-only slice). Check each step against its own `tr.docs[i]`.
  for (let i = 0; i < tr.steps.length; i++) {
    const step = tr.steps[i]
    if (
      (step instanceof ReplaceStep || step instanceof ReplaceAroundStep) &&
      step.from === step.to &&
      isPosInsideHeading(tr.docs[i], step.from)
    ) {
      return true
    }
  }

  return false
}
