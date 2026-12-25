/// <reference types="bun-types" />

import { describe, expect, it } from 'bun:test'
import type { Editor } from '@tiptap/core'

import { findLiveEquivalentAnchor, rememberAnchor } from '../liveAnchor'

const HREF = 'https://example.test/same'

type Link = { textContent: string; isConnected: boolean; at: number }

const link = (textContent: string, at: number): Link & HTMLAnchorElement =>
  ({
    textContent,
    at,
    isConnected: true,
    childNodes: [null],
    getAttribute: () => HREF
  }) as unknown as Link & HTMLAnchorElement

/** One paragraph; `at` is a link's offset in it. */
function editorWith(text: () => string, links: () => HTMLAnchorElement[]): Editor {
  const resolve = (pos: number) => ({
    parentOffset: pos,
    parent: {
      content: { size: text().length },
      textBetween: (from: number, to: number) => text().slice(from, to)
    }
  })
  return {
    state: { doc: { resolve } },
    view: {
      dom: { querySelectorAll: links },
      posAtDOM: (node: unknown, offset: number) => {
        const { at, textContent } = node as Link
        return offset ? at + textContent.length : at
      }
    }
  } as unknown as Editor
}

describe('findLiveEquivalentAnchor after a co-editor removes the link', () => {
  for (const [name, second] of [
    ['other text', 'there'],
    ['the same text', 'here']
  ]) {
    it(`refuses a neighbour with ${name} and the same URL`, () => {
      const text = `start here mid ${second} mid `
      const removed = link('here', 6)
      const neighbour = link(second, 15)
      let links = [removed, neighbour]
      const editor = editorWith(
        () => text,
        () => links
      )
      rememberAnchor(editor, removed)

      // ProseMirror drops the old node and writes the neighbour's text into it.
      Object.assign(removed, { isConnected: false, textContent: second })
      links = [neighbour]

      expect(findLiveEquivalentAnchor(editor, removed)).toBeNull()
    })

    it(`refuses its own element reused for a neighbour with ${name}`, () => {
      const removed = link('here', 6)
      const editor = editorWith(
        () => `start here mid ${second} mid `,
        () => [removed]
      )
      rememberAnchor(editor, removed)

      Object.assign(removed, { textContent: second, at: 15 })

      expect(findLiveEquivalentAnchor(editor, removed)).toBeNull()
    })
  }

  it('follows a redrawn link after a co-editor types before it', () => {
    let text = 'start here mid '
    const old = link('here', 6)
    let links = [old]
    const editor = editorWith(
      () => text,
      () => links
    )
    rememberAnchor(editor, old)

    text = 'new start here mid '
    const redrawn = link('here', 10)
    Object.assign(old, { isConnected: false })
    links = [redrawn]

    expect(findLiveEquivalentAnchor(editor, old)).toBe(redrawn)
  })

  it('refuses a twin that slid into the place of the removed link', () => {
    const removed = link('here', 0)
    const twin = link('here', 5)
    let links = [removed, twin]
    const editor = editorWith(
      () => 'here ',
      () => links
    )
    rememberAnchor(editor, removed)

    Object.assign(removed, { isConnected: false })
    Object.assign(twin, { at: 0 })
    links = [twin]

    expect(findLiveEquivalentAnchor(editor, removed)).toBeNull()
  })

  it('keeps following a redrawn link that the caller still holds by its old element', () => {
    let text = 'start here mid '
    const old = link('here', 6)
    let links = [old]
    const editor = editorWith(
      () => text,
      () => links
    )
    rememberAnchor(editor, old)

    text = 'new start here mid '
    const redrawn = link('here', 10)
    Object.assign(old, { isConnected: false })
    links = [redrawn]
    findLiveEquivalentAnchor(editor, old)
    text = 'new start here end '

    expect(findLiveEquivalentAnchor(editor, old)).toBe(redrawn)
  })
})
