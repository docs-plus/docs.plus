import type { Node as PMNode, NodeType } from '@tiptap/pm/model'
import { Fragment, Slice } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import { canJoin, ReplaceAroundStep } from '@tiptap/pm/transform'

export const ITEMS = ['listItem', 'taskItem']
export const LISTS = ['bulletList', 'orderedList', 'taskList']

export const isListName = (name: string) => LISTS.includes(name)
export const isListOrItemName = (name: string) => isListName(name) || ITEMS.includes(name)

// `type="1"` and no `type` are the same numbering, as in the private areListTypesCompatible
// in @tiptap/core src/commands/toggleList.ts.
export const sameKind = (a: PMNode, b: PMNode) =>
  a.type === b.type && (a.attrs.type || '1') === (b.attrs.type || '1')

/** Splits a list between two items. The second half goes on counting. */
export const splitListAt = (tr: Transaction, pos: number) => {
  const $pos = tr.doc.resolve(pos)
  const { attrs } = $pos.parent
  const index = $pos.index()
  tr.split(pos)
  if (attrs.start != null) {
    tr.setNodeMarkup(pos + 1, null, { ...attrs, start: attrs.start + index })
  }
}

export type ListKind = {
  list: NodeType
  item: NodeType
  listAttrs?: Record<string, unknown> | null
  itemAttrs?: Record<string, unknown> | null
}

/**
 * Changes one item to another kind of list and returns the new list's position. The list splits
 * around the item. The other items keep their kind and checks, and numbers go on from before.
 */
export const retypeItem = (tr: Transaction, itemPos: number, kind: ListKind) => {
  const $item = tr.doc.resolve(itemPos)
  const list = $item.parent
  const index = $item.index()
  let listPos = $item.before()

  if (index < list.childCount - 1) {
    splitListAt(tr, itemPos + tr.doc.nodeAt(itemPos)!.nodeSize)
  }
  if (index > 0) {
    tr.split(itemPos)
    listPos = itemPos + 1
  }

  const wrapper = kind.list.create(kind.listAttrs, kind.item.create(kind.itemAttrs))
  const end = listPos + tr.doc.nodeAt(listPos)!.nodeSize
  tr.step(
    new ReplaceAroundStep(
      listPos,
      end,
      listPos + 2,
      end - 2,
      new Slice(Fragment.from(wrapper), 0, 0),
      2,
      true
    )
  )
  return listPos
}

/** Joins the two blocks at `pos` when both are lists of one kind. */
export const joinSameKind = (tr: Transaction, pos: number, list: NodeType) => {
  const { nodeBefore, nodeAfter } = tr.doc.resolve(pos)
  if (nodeBefore?.type === list && nodeAfter && sameKind(nodeBefore, nodeAfter)) {
    if (canJoin(tr.doc, pos)) tr.join(pos)
  }
}
