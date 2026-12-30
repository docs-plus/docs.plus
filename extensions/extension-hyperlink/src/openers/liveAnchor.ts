import { type Editor, getMarkRange } from '@tiptap/core'

import { HYPERLINK_MARK_NAME } from '../constants'

interface LinkIdentity {
  href: string | null
  text: string | null
  /** The rest of the text block. */
  around: { before: string; after: string } | null
  /** Links on the page with this `href` and text. */
  twins: number
  /** Links on the page with this `href`, whatever their text. */
  total: number
}

// An old `<a>` and its replacements share one record, so a caller can keep the element it has.
const identities = new WeakMap<HTMLAnchorElement, LinkIdentity>()

function rangeOf(editor: Editor, link: HTMLAnchorElement): { from: number; to: number } | null {
  try {
    const from = editor.view.posAtDOM(link, 0)
    return { from, to: editor.view.posAtDOM(link, link.childNodes.length) }
  } catch {
    return null
  }
}

// Text comes from the document: a co-editor's caret label sits inside the `<a>`.
function textOf(editor: Editor, link: HTMLAnchorElement): string | null {
  const range = rangeOf(editor, link)
  return range ? editor.state.doc.textBetween(range.from, range.to) : link.textContent
}

function aroundOf(editor: Editor, link: HTMLAnchorElement): LinkIdentity['around'] {
  const range = rangeOf(editor, link)
  if (!range) return null
  const { parent, parentOffset } = editor.state.doc.resolve(range.from)
  return {
    before: parent.textBetween(0, parentOffset),
    after: parent.textBetween(parentOffset + range.to - range.from, parent.content.size)
  }
}

/** Reads the links with this `href` once, so a lookup stays linear on a page full of one URL. */
function readLinks(editor: Editor, href: string | null) {
  const all = Array.from(editor.view.dom.querySelectorAll<HTMLAnchorElement>('a'))
  const links = all.filter((link) => link.getAttribute('href') === href)
  const counts = new Map<string | null, number>()
  for (const link of links) {
    const text = textOf(editor, link)
    counts.set(text, (counts.get(text) ?? 0) + 1)
  }
  const identify = (link: HTMLAnchorElement): LinkIdentity => {
    const text = textOf(editor, link)
    const twins = counts.get(text) ?? 0
    return { href, text, around: aroundOf(editor, link), twins, total: links.length }
  }
  return { links, identify }
}

/**
 * Record the link the user just pointed at. ProseMirror can later reuse or rewrite this `<a>` for
 * another link with equal attributes, so the element alone does not identify it.
 */
export function rememberAnchor(editor: Editor, link: HTMLAnchorElement): void {
  if (!link.isConnected) return
  identities.set(link, readLinks(editor, link.getAttribute('href')).identify(link))
}

// Two of text, before and after must survive: one co-editor change keeps two.
function isSameLink(known: LinkIdentity, found: LinkIdentity): boolean {
  const sameText = known.text === found.text
  // A look-alike is gone, and it can be the chosen one. For a link with other text, every link counts.
  if (sameText ? found.twins < known.twins : found.total < known.total) return false
  if (!known.around || !found.around) return sameText
  const sameBefore = known.around.before === found.around.before
  const sameAfter = known.around.after === found.around.after
  return sameText ? sameBefore || sameAfter : sameBefore && sameAfter
}

/** Best-effort recovery for anchors ProseMirror replaced during a popover transition. */
export function findLiveEquivalentAnchor(
  editor: Editor,
  link: HTMLAnchorElement,
  nodePos?: number
): HTMLAnchorElement | null {
  const known = identities.get(link)
  const href = known ? known.href : link.getAttribute('href')
  const { links, identify } = readLinks(editor, href)
  const accept = (candidate: HTMLAnchorElement): boolean => {
    if (candidate.getAttribute('href') !== href) return false
    const found = identify(candidate)
    if (known && !isSameLink(known, found)) return false
    identities.set(candidate, known ? Object.assign(known, found) : found)
    return true
  }

  if (link.isConnected && accept(link)) return link
  if (typeof nodePos === 'number') {
    try {
      // Side 1 reads inside the link: a link's start position is also the end of what precedes it.
      const { node } = editor.view.domAtPos(nodePos, 1)
      const element = 'closest' in node ? (node as Element) : node.parentElement
      const anchor = element?.closest<HTMLAnchorElement>('a')
      if (anchor && editor.view.dom.contains(anchor) && accept(anchor)) return anchor
    } catch {
      // Fall through to href+text recovery below.
    }
  }

  const text = link.textContent
  return links.find((each) => (known || each.textContent === text) && accept(each)) ?? null
}

/** The mark range of the chosen link, or `null` once it is gone. A command must not use the caret. */
export function findLiveLinkRange(
  editor: Editor,
  link: HTMLAnchorElement,
  nodePos?: number,
  markName: string = HYPERLINK_MARK_NAME
): { from: number; to: number } | null {
  const live = findLiveEquivalentAnchor(editor, link, nodePos)
  const type = editor.schema.marks[markName]
  const range = live && rangeOf(editor, live)
  if (!type || !range) return null
  return getMarkRange(editor.state.doc.resolve(range.from), type) ?? null
}
