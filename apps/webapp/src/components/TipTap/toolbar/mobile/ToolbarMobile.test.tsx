import { useStore } from '@stores'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/core'

import { ClearFormatting } from '../../clearFormatting'
import {
  type Block,
  cell,
  createPeer,
  destroyPeers,
  li,
  load,
  ol,
  open,
  p,
  press,
  show,
  table,
  task,
  tl,
  tr,
  ul
} from '../../testUtils/listHarness'
import ToolbarMobile from './ToolbarMobile'

jest.mock('@utils/supabase', () => ({ supabaseClient: {} }))

afterEach(() => {
  cleanup()
  destroyPeers()
})

/** The phone toolbar with the keyboard up and the format panel open. */
const mount = (...blocks: Block[]): Editor => {
  // The format panel also holds Clear formatting.
  const { editor } = createPeer(undefined, [ClearFormatting])
  load(editor, ...blocks)
  useStore.setState((state) => ({
    isKeyboardOpen: true,
    settings: { ...state.settings, editor: { instance: editor, isEditable: true } as never }
  }))
  render(<ToolbarMobile />)
  fireEvent.click(screen.getByRole('button', { name: 'Text formatting' }))
  return editor
}

const button = (name: string) => screen.queryByRole<HTMLButtonElement>('button', { name })

/** A phone tap. False means the default was prevented, so the keyboard stays up. */
const tap = (name: string) => {
  let kept = true
  act(() => {
    kept = !fireEvent.touchEnd(button(name)!)
  })
  return kept
}

const afterKey = (chord: string, blocks: Block[]) => {
  const twin = open(...blocks)
  press(twin, chord)
  return show(twin)
}

describe('phone indent and outdent', () => {
  test('the buttons show only when the caret is in a list', async () => {
    const editor = mount(p('te|xt'), ul(li('one'), li('two')))
    expect(button('Indent list item')).toBeNull()
    expect(button('Outdent list item')).toBeNull()

    act(() => {
      let two = 0
      editor.state.doc.descendants((node, pos) => {
        if (node.isTextblock && node.textContent === 'two') two = pos + 1
      })
      editor.commands.setTextSelection(two)
    })
    // The toolbar re-renders after a short throttle.
    await waitFor(() => expect(button('Indent list item')).toBeEnabled())
    expect(button('Outdent list item')).toBeEnabled()
  })

  test.each<[string, Block[]]>([
    ['a bullet', [ul(li('one'), li('tw|o'))]],
    ['a task under a number', [ol(li('one'), li('two', tl(task('a'), task('b|c'))))]],
    ['a range of items', [ul(li('one'), li('t<wo'), li('thr>ee'))]]
  ])('Indent does what Tab does for %s', (_name, blocks) => {
    const expected = afterKey('Tab', blocks)
    const editor = mount(...blocks)

    expect(tap('Indent list item')).toBe(true)

    expect(show(editor)).toBe(expected)
  })

  test.each<[string, Block[], string]>([
    ['a nested bullet', [ul(li('one', ul(li('tw|o'))))], 'ul(li("one") li("tw|o"))'],
    ['a task under a number', [ol(li('one', tl(task('t|wo'))))], 'ol(li("one") li("t|wo"))'],
    ['a top item', [ul(li('on|e'))], '"on|e"']
  ])('Outdent does what Shift-Tab does for %s', (_name, blocks, expected) => {
    expect(afterKey('Shift-Tab', blocks)).toBe(expected)
    const editor = mount(...blocks)

    expect(tap('Outdent list item')).toBe(true)

    expect(show(editor)).toBe(expected)
  })

  test('the buttons keep their places, so the row does not move under a finger', () => {
    mount(p('te|xt'))

    expect(document.querySelector('[aria-label="Indent list item"]')).not.toBeNull()
    expect(document.querySelector('[aria-label="Outdent list item"]')).not.toBeNull()
  })

  test('no button shows in a table inside a list item, where neither can act', () => {
    mount(ul(li('a'), li('b', table(tr(cell('c|'))))))

    expect(button('Indent list item')).toBeNull()
    expect(button('Outdent list item')).toBeNull()
  })

  test('Indent is off on a first item, which has nothing to go under', () => {
    mount(ul(li('on|e'), li('two')))

    expect(button('Indent list item')).toBeDisabled()
  })
})
