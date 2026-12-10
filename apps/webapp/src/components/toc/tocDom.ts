/**
 * Shared TOC DOM selector contract and scoped lookup seam.
 * Single-file visual classes live at their call sites; only cross-module selectors live here.
 */
export const TOC_DOM = {
  header: 'toc__header',
  list: 'toc__list',
  item: 'toc__item',
  row: 'toc__row',
  rowLink: 'toc__row-link',
  link: 'toc__link',
  children: 'toc__children',
  dropParent: 'is-drop-parent',
  dropTarget: 'is-drop-target',
  foldBtn: 'toc__fold-btn',
  chatTrigger: 'toc__chat-trigger',
  chatIconActive: 'toc__chat-icon--active',
  dragHandle: 'toc-drag-handle',
  contextMenuActive: 'context-menu-active'
} as const

const rowSelector = `li.${TOC_DOM.item} > .${TOC_DOM.row}`

/** Escapes a dynamic value for use inside a double-quoted CSS attribute selector. */
export function escapeAttrValue(value: string): string {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/** The heading's `li` for `id`, scoped to `root` so editor headings and rail ticks cannot collide. */
export function tocItemElement(id: string, root: ParentNode): HTMLLIElement | null {
  return root.querySelector<HTMLLIElement>(`li.${TOC_DOM.item}[data-id="${escapeAttrValue(id)}"]`)
}

/** The heading row for `id`, under its `li`. */
export function tocRowElement(id: string, root: ParentNode): HTMLElement | null {
  return tocItemElement(id, root)?.querySelector<HTMLElement>(`:scope > .${TOC_DOM.row}`) ?? null
}

/** Every heading row under `root`, keyed by heading id. */
export function tocRowMap(root: ParentNode): Map<string, HTMLElement> {
  const map = new Map<string, HTMLElement>()
  root.querySelectorAll<HTMLElement>(rowSelector).forEach((el) => {
    const id = el.dataset.id
    if (id) map.set(id, el)
  })
  return map
}

/** Scroll target for a TOC heading row or the sticky document header. */
export function tocScrollTarget(id: string, root: ParentNode): HTMLElement | null {
  const row = tocRowElement(id, root)
  if (row) return row
  const headerMatch = root.querySelector<HTMLElement>(
    `.${TOC_DOM.header} [data-id="${escapeAttrValue(id)}"]`
  )
  return headerMatch?.closest<HTMLElement>(`.${TOC_DOM.header}`) ?? null
}

/** Focusable row link or header control for a heading/workspace id. */
export function tocFocusTarget(
  id: string,
  { isHeader = false, root = document }: { isHeader?: boolean; root?: ParentNode } = {}
): HTMLElement | null {
  if (isHeader) {
    return root.querySelector<HTMLElement>(`.${TOC_DOM.header} a, .${TOC_DOM.header} button`)
  }
  return tocRowLinkElement(id, root)
}

export function tocRowLinkElement(id: string, root: ParentNode = document): HTMLElement | null {
  return root.querySelector<HTMLElement>(`.${TOC_DOM.rowLink}[data-id="${escapeAttrValue(id)}"]`)
}

export function tocChatTriggerElement(id: string, root: ParentNode = document): HTMLElement | null {
  return root.querySelector<HTMLElement>(
    `.${TOC_DOM.chatTrigger}[data-heading-id="${escapeAttrValue(id)}"]`
  )
}

export function isWithinTocRowOrHeader(target: EventTarget | null): boolean {
  return (
    target instanceof Element && Boolean(target.closest(`.${TOC_DOM.rowLink}, .${TOC_DOM.header}`))
  )
}
