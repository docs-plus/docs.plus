import { Hyperlink } from '@docs.plus/extension-hyperlink'
import { useStore } from '@stores'
import { Editor } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'

import { applyCreate } from './applyCreate'
import { applyEdit } from './applyEdit'

const initialSettings = useStore.getState().settings

let editor: Editor
beforeEach(() => {
  editor = new Editor({
    element: document.body.appendChild(document.createElement('div')),
    extensions: [Document, Paragraph, Text, Hyperlink],
    content: '<p><a href="https://old.example">docs</a> plain</p>'
  })
})
afterEach(() => {
  editor.destroy()
  document.body.innerHTML = ''
  useStore.setState({ settings: initialSettings })
})

const lockPad = (padEditor: Editor | undefined) =>
  useStore.setState((state) => ({
    settings: {
      ...state.settings,
      accessRemoved: true,
      editor: { ...state.settings.editor, instance: padEditor }
    }
  }))

const create = () =>
  applyCreate(
    { editor, extensionName: 'hyperlink', attributes: {}, selection: { from: 6, to: 11 } },
    { href: 'https://new.example' }
  )
const edit = () =>
  applyEdit(
    { editor, nodePos: 1, expectedHref: 'https://old.example' },
    { href: 'https://new.example' }
  )

test('the locked pad refuses both create and edit', () => {
  lockPad(editor)
  const before = editor.getHTML()

  expect(create()).toBe(false)
  expect(edit()).toBe(false)
  expect(editor.getHTML()).toBe(before)
})

// The chat composer shares these commands, and a comment-only user may still post links.
test('another editor still takes links while the pad is locked', () => {
  lockPad(undefined)

  expect(create()).toBe(true)
  expect(edit()).toBe(true)
})
