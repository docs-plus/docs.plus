import { useStore } from '@stores'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { type Editor, Extension } from '@tiptap/core'

import { ClearFormatting } from '../../clearFormatting'
import {
  type Block,
  cell,
  createPeer,
  destroyPeers,
  h,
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

/** Adds `setParagraphStyle` without duplicating StarterKit's `paragraph` node in `listHarness`. */
const TestParagraphStyle = Extension.create({
  name: 'testParagraphStyle',
  addGlobalAttributes() {
    return [{ types: ['paragraph'], attributes: { paragraphStyle: { default: null } } }]
  },
  addCommands() {
    return {
      setParagraphStyle:
        (style: 'normal' | 'subtitle') =>
        ({ chain, editor }) => {
          const paragraphStyle = style === 'subtitle' ? 'subtitle' : null
          if (editor.isActive('paragraph')) {
            return chain().focus().updateAttributes('paragraph', { paragraphStyle }).run()
          }
          return chain()
            .focus()
            .setParagraph()
            .updateAttributes('paragraph', { paragraphStyle })
            .run()
        }
    }
  }
})

const originalRangeGetClientRects = Range.prototype.getClientRects
const originalRangeGetBoundingClientRect = Range.prototype.getBoundingClientRect

beforeAll(() => {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () =>
      ({ length: 0, item: () => null }) as unknown as DOMRectList
  }
  if (!Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () =>
      ({
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        width: 0,
        height: 0,
        x: 0,
        y: 0,
        toJSON: () => ({})
      }) as DOMRect
  }
})

afterAll(() => {
  Range.prototype.getClientRects = originalRangeGetClientRects
  Range.prototype.getBoundingClientRect = originalRangeGetBoundingClientRect
})

afterEach(() => {
  cleanup()
  destroyPeers()
})

/** The phone toolbar with the keyboard up and the format panel open. */
const mount = (...blocks: Block[]): Editor => {
  // The format panel also holds Clear formatting, and HeadingSelection toggles paragraph styles.
  const { editor } = createPeer(undefined, [ClearFormatting, TestParagraphStyle])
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
    expect(button('Indent')).toBeNull()
    expect(button('Outdent')).toBeNull()

    act(() => {
      let two = 0
      editor.state.doc.descendants((node, pos) => {
        if (node.isTextblock && node.textContent === 'two') two = pos + 1
      })
      editor.commands.setTextSelection(two)
    })
    // The toolbar re-renders after a short throttle.
    await waitFor(() => expect(button('Indent')).toBeEnabled())
    expect(button('Outdent')).toBeEnabled()
  })

  test.each<[string, Block[]]>([
    ['a bullet', [ul(li('one'), li('tw|o'))]],
    ['a task under a number', [ol(li('one'), li('two', tl(task('a'), task('b|c'))))]],
    ['a range of items', [ul(li('one'), li('t<wo'), li('thr>ee'))]]
  ])('Indent does what Tab does for %s', (_name, blocks) => {
    const expected = afterKey('Tab', blocks)
    const editor = mount(...blocks)

    expect(tap('Indent')).toBe(true)

    expect(show(editor)).toBe(expected)
  })

  test.each<[string, Block[], string]>([
    ['a nested bullet', [ul(li('one', ul(li('tw|o'))))], 'ul(li("one") li("tw|o"))'],
    ['a task under a number', [ol(li('one', tl(task('t|wo'))))], 'ol(li("one") li("t|wo"))'],
    ['a top item', [ul(li('on|e'))], '"on|e"']
  ])('Outdent does what Shift-Tab does for %s', (_name, blocks, expected) => {
    expect(afterKey('Shift-Tab', blocks)).toBe(expected)
    const editor = mount(...blocks)

    expect(tap('Outdent')).toBe(true)

    expect(show(editor)).toBe(expected)
  })

  test('the buttons keep their places, so the row does not move under a finger', () => {
    mount(p('te|xt'))

    expect(document.querySelector('[aria-label="Indent"]')).not.toBeNull()
    expect(document.querySelector('[aria-label="Outdent"]')).not.toBeNull()
  })

  test('no button shows in a table inside a list item, where neither can act', () => {
    mount(ul(li('a'), li('b', table(tr(cell('c|'))))))

    expect(button('Indent')).toBeNull()
    expect(button('Outdent')).toBeNull()
  })

  test('Indent is off on a first item, which has nothing to go under', () => {
    mount(ul(li('on|e'), li('two')))

    expect(button('Indent')).toBeDisabled()
  })
})

describe('phone heading stepper', () => {
  test('renders Title in one active join frame with all three buttons disabled', () => {
    // No caret mark puts the selection in the Title line.
    mount(p('body'))

    const group = screen.getByRole('group', { name: 'Heading level' })
    expect(group).toHaveClass('headingSelection', 'join', 'is-active')
    expect(group.querySelectorAll('.join-item')).toHaveLength(3)

    const labelBtn = button('Document title. First line. Cannot change.')
    expect(labelBtn).toHaveTextContent('Title')
    expect(labelBtn).toBeDisabled()
    expect(button('Decrease heading level')).toBeDisabled()
    expect(button('Increase heading level')).toBeDisabled()
  })

  test('renders N when idle, promotes to H1, steps levels, and remembers the last level', async () => {
    const editor = mount(p('te|xt'))

    const group = screen.getByRole('group', { name: 'Heading level' })
    expect(group).not.toHaveClass('is-active')
    expect(button('Block type: N. Change.')).toHaveTextContent('N')
    expect(button('Decrease heading level')).toBeDisabled()
    expect(button('Increase heading level')).toBeDisabled()

    expect(tap('Block type: N. Change.')).toBe(true)
    expect(show(editor)).toBe('h1"te|xt"')
    await waitFor(() => expect(button('Block type: H1. Change.')).toBeEnabled())
    expect(group).toHaveClass('is-active')
    expect(button('Decrease heading level')).toBeDisabled()
    expect(button('Increase heading level')).toBeEnabled()

    expect(tap('Increase heading level')).toBe(true)
    expect(show(editor)).toBe('h2"te|xt"')
    await waitFor(() => expect(button('Block type: H2. Change.')).toBeEnabled())
    expect(button('Decrease heading level')).toBeEnabled()

    // Toggling off and back on restores the remembered H2 level.
    expect(tap('Block type: H2. Change.')).toBe(true)
    expect(show(editor)).toBe('"te|xt"')
    await waitFor(() => expect(button('Block type: N. Change.')).toBeEnabled())

    expect(tap('Block type: N. Change.')).toBe(true)
    expect(show(editor)).toBe('h2"te|xt"')
  })

  test('mutes plus on H6 and steps down to H5 on minus', async () => {
    const editor = mount(h(6, 'de|ep'))

    expect(button('Block type: H6. Change.')).toHaveTextContent('H6')
    expect(button('Decrease heading level')).toBeEnabled()
    expect(button('Increase heading level')).toBeDisabled()

    expect(tap('Decrease heading level')).toBe(true)
    expect(show(editor)).toBe('h5"de|ep"')
    await waitFor(() => expect(button('Increase heading level')).toBeEnabled())
  })

  test('keeps Text formatting, Link, Comment, and Insert on the main row without Block style', () => {
    mount(p('te|xt'))

    expect(screen.queryByRole('button', { name: /Block style/i })).toBeNull()
    expect(button('Text formatting')).toBeEnabled()
    expect(button('Link')).toBeEnabled()
    expect(button('Comment')).toBeEnabled()
    expect(button('Insert')).toBeEnabled()
  })
})
