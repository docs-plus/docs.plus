import '../../link-icons/__tests__/setupDom'

import { Editor } from '@tiptap/core'
import { afterEach, describe, expect, it } from 'bun:test'

import { resetDefaultController } from '../../floating-popover'
import { Hyperlink } from '../../hyperlink'
import { Doc, Paragraph, Text } from '../../link-icons/__tests__/minimalSchema'
import previewHyperlinkPopover from '../../popovers/previewHyperlinkPopover'
import { findLiveEquivalentAnchor, rememberAnchor } from '../liveAnchor'

const HREF = 'https://example.test/same'
const a = (text: string) => `<a href="${HREF}">${text}</a>`

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy()
  document.body.replaceChildren()
  resetDefaultController()
})

function makeEditor(content: string): Editor {
  const element = document.createElement('div')
  document.body.append(element)
  const editor = new Editor({ element, content, extensions: [Doc, Paragraph, Text, Hyperlink] })
  editors.push(editor)
  return editor
}

const links = (editor: Editor) => Array.from(editor.view.dom.querySelectorAll('a'))

/** The start of the `nth` text node that holds `text`. */
function posOf(editor: Editor, text: string, nth = 0): number {
  const found: number[] = []
  editor.state.doc.descendants((node, pos) => {
    if (node.isText && node.text === text) found.push(pos)
  })
  return found[nth]
}

const remove = (editor: Editor, from: number, length: number) =>
  editor.view.dispatch(editor.state.tr.delete(from, from + length))

const type = (editor: Editor, pos: number, text: string) =>
  editor.view.dispatch(editor.state.tr.insertText(text, pos))

describe('findLiveEquivalentAnchor', () => {
  for (const [name, second] of [
    ['other text', 'there'],
    ['the same text', 'here']
  ]) {
    it(`refuses a neighbour with ${name} once the chosen link is gone`, () => {
      const editor = makeEditor(`<p>start ${a('here')} mid ${a(second)} end</p>`)
      const chosen = links(editor)[0]
      rememberAnchor(editor, chosen)

      remove(editor, posOf(editor, 'here'), 'here'.length)

      expect(findLiveEquivalentAnchor(editor, chosen)).toBeNull()
    })
  }

  it('refuses a link that stands alone in its line once the chosen line is gone', () => {
    const editor = makeEditor(`<p>${a('alpha')}</p><p>${a('beta')}</p>`)
    const chosen = links(editor)[0]
    rememberAnchor(editor, chosen)

    remove(editor, posOf(editor, 'alpha') - 1, 'alpha'.length + 2)

    expect(links(editor).map((link) => link.textContent)).toEqual(['beta'])
    expect(findLiveEquivalentAnchor(editor, chosen)).toBeNull()
  })

  it('keeps the chosen link when a co-editor renames it beside a link with the old text', () => {
    const editor = makeEditor(`<p>one ${a('here')}</p><p>two ${a('here')}</p>`)
    const chosen = links(editor)[0]
    rememberAnchor(editor, chosen)

    type(editor, posOf(editor, 'here') + 1, 'x')

    expect(findLiveEquivalentAnchor(editor, chosen)?.textContent).toBe('hxere')
  })

  it('keeps the chosen link when a link with other text and the same URL goes', () => {
    const editor = makeEditor(`<p>${a('alpha')} one</p><p>${a('beta')} two</p>`)
    const chosen = links(editor)[0]
    rememberAnchor(editor, chosen)

    remove(editor, posOf(editor, 'beta'), 'beta'.length)

    expect(findLiveEquivalentAnchor(editor, chosen)?.textContent).toBe('alpha')
  })

  it('follows the link through co-editor changes that it sees one at a time', () => {
    const editor = makeEditor(`<p>start ${a('here')} end</p>`)
    const chosen = links(editor)[0]
    rememberAnchor(editor, chosen)

    type(editor, 1, 'new ')
    expect(findLiveEquivalentAnchor(editor, chosen)?.textContent).toBe('here')
    type(editor, editor.state.doc.content.size - 1, ' more')
    expect(findLiveEquivalentAnchor(editor, chosen)?.textContent).toBe('here')
  })

  it('uses the position to tell two equal lines apart', () => {
    const editor = makeEditor(`<p>see ${a('here')}</p><p>see ${a('here')}</p>`)
    const stale = document.createElement('a')
    stale.setAttribute('href', HREF)
    stale.textContent = 'here'

    expect(findLiveEquivalentAnchor(editor, stale, posOf(editor, 'here', 1))).toBe(links(editor)[1])
  })
})

describe('previewHyperlinkPopover Remove', () => {
  it('leaves the other link alone when the caret is on it', () => {
    const editor = makeEditor(`<p>${a('one')} ${a('two')}</p>`)
    const chosen = links(editor)[0]
    rememberAnchor(editor, chosen)
    const popover = previewHyperlinkPopover({
      editor,
      link: chosen,
      nodePos: posOf(editor, 'one'),
      attrs: { href: HREF } as never
    })
    editor.commands.setTextSelection(posOf(editor, 'two') + 1)

    popover.querySelector<HTMLButtonElement>('button.remove')!.click()

    expect(links(editor).map((link) => link.textContent)).toEqual(['two'])
  })
})
