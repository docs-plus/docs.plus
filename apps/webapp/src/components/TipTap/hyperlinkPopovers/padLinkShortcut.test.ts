import { Hyperlink } from '@docs.plus/extension-hyperlink'
import { Editor } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'

import { PadLinkShortcut } from './padLinkShortcut'

// The phone sheet adapter returns null, so the extension's own Mod+K returns false.
test('Mod+K in the pad stops the browser default when the link opens as a sheet', () => {
  const createHyperlink = jest.fn(() => null)
  const editor = new Editor({
    element: document.body.appendChild(document.createElement('div')),
    extensions: [
      Document,
      Paragraph,
      Text,
      Hyperlink.configure({ popovers: { createHyperlink } }),
      PadLinkShortcut
    ],
    content: '<p>words</p>'
  })
  const event = new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, cancelable: true })

  editor.view.dom.dispatchEvent(event)

  expect(createHyperlink).toHaveBeenCalledTimes(1)
  expect(event.defaultPrevented).toBe(true)
  editor.destroy()
})
