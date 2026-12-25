import type { Editor } from '@tiptap/core'

interface LinkIdentity {
  href: string | null
  text: string | null
  /** The rest of the text block. */
  around: { before: string; after: string } | null
  /** Links on the page with this `href`. */
  twins: number
}

const identities = new WeakMap<HTMLAnchorElement, LinkIdentity>()

function linksTo(editor: Editor, href: string | null): HTMLAnchorElement[] {
  const links = Array.from(editor.view.dom.querySelectorAll<HTMLAnchorElement>('a'))
  return links.filter((link) => link.getAttribute('href') === href)
}

// Text comes from the document: a co-editor's caret label sits inside the `<a>`.
function identityOf(editor: Editor, link: HTMLAnchorElement): LinkIdentity {
  const href = link.getAttribute('href')
  const twins = linksTo(editor, href).length
  try {
    const from = editor.view.posAtDOM(link, 0)
    const to = editor.view.posAtDOM(link, link.childNodes.length)
    const { parent, parentOffset } = editor.state.doc.resolve(from)
    const end = parentOffset + to - from
    return {
      href,
      twins,
      text: parent.textBetween(parentOffset, end),
      around: {
        before: parent.textBetween(0, parentOffset),
        after: parent.textBetween(end, parent.content.size)
      }
    }
  } catch {
    // No document position: the text alone identifies the link.
    return { href, twins, text: link.textContent, around: null }
  }
}

/**
 * Record the link the user just pointed at. ProseMirror can later reuse or rewrite this `<a>` for
 * another link with equal attributes, so the element alone does not identify it.
 */
export function rememberAnchor(editor: Editor, link: HTMLAnchorElement): void {
  if (link.isConnected) identities.set(link, identityOf(editor, link))
}

// Two of text, before and after must survive: one co-editor change keeps two, a neighbour link does not.
function isSameLink(known: LinkIdentity, found: LinkIdentity): boolean {
  // A link with this URL is gone, and it can be the chosen one: a twin then looks the same.
  if (known.href !== found.href || found.twins < known.twins) return false
  const sameText = known.text === found.text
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
  const accept = (candidate: HTMLAnchorElement): boolean => {
    if (known && !isSameLink(known, identityOf(editor, candidate))) return false
    rememberAnchor(editor, candidate)
    // Callers keep the element they started with, so it learns the new place too.
    const fresh = identities.get(candidate)
    if (known && fresh) identities.set(link, fresh)
    return true
  }

  if (link.isConnected && accept(link)) return link
  if (typeof nodePos === 'number') {
    try {
      const { node } = editor.view.domAtPos(nodePos)
      const element = 'closest' in node ? (node as Element) : node.parentElement
      const anchor = element?.closest<HTMLAnchorElement>('a')
      if (anchor && editor.view.dom.contains(anchor) && accept(anchor)) return anchor
    } catch {
      // Fall through to href+text recovery below.
    }
  }

  const text = link.textContent
  return (
    linksTo(editor, link.getAttribute('href')).find(
      (candidate) => (known || candidate.textContent === text) && accept(candidate)
    ) ?? null
  )
}
