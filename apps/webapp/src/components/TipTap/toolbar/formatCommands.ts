import { Icons } from '@icons'
import type { Editor } from '@tiptap/core'
import { SHORTCUTS } from '@utils/shortcuts'

/** The marks of the desktop toolbar and the phone format drawer. */
export const MARK_BUTTONS = [
  {
    type: 'bold',
    label: 'Bold',
    shortcut: SHORTCUTS.bold,
    icon: Icons.bold,
    run: (editor: Editor) => editor.chain().focus().toggleBold().run()
  },
  {
    type: 'italic',
    label: 'Italic',
    shortcut: SHORTCUTS.italic,
    icon: Icons.italic,
    run: (editor: Editor) => editor.chain().focus().toggleItalic().run()
  },
  {
    type: 'underline',
    label: 'Underline',
    shortcut: SHORTCUTS.underline,
    icon: Icons.underline,
    run: (editor: Editor) => editor.chain().focus().toggleUnderline().run()
  },
  {
    type: 'strike',
    label: 'Strikethrough',
    shortcut: SHORTCUTS.strike,
    icon: Icons.strikethrough,
    run: (editor: Editor) => editor.chain().focus().toggleStrike().run()
  },
  {
    type: 'highlight',
    label: 'Highlight',
    shortcut: SHORTCUTS.highlight,
    icon: Icons.highlight,
    run: (editor: Editor) => editor.chain().focus().toggleHighlight().run()
  }
] as const

export const isCodeBlockActive = (editor: Editor) =>
  editor.isActive('codeBlock', { language: /^(?!mermaid$)/ })

// toggleCodeBlock on a diagram would make a paragraph.
export const toggleCodeBlock = (editor: Editor) =>
  editor.isActive('codeBlock', { language: 'mermaid' })
    ? editor.chain().focus().updateAttributes('codeBlock', { language: null }).run()
    : editor.chain().focus().toggleCodeBlock().run()
