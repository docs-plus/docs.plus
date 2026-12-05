import { useChatStore } from '@stores'
import { Schema } from '@tiptap/pm/model'
import { EditorState } from '@tiptap/pm/state'
import { EditorView } from '@tiptap/pm/view'
import type { Channel, Editor } from '@types'

import { createHoverChatPlugin } from './hoverChatPlugin'

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    heading: {
      content: 'inline*',
      group: 'block',
      attrs: { level: { default: 1 }, 'toc-id': { default: null } },
      toDOM: (node) => [`h${node.attrs.level}`, { 'data-toc-id': node.attrs['toc-id'] }, 0]
    },
    paragraph: {
      content: 'inline*',
      group: 'block',
      toDOM: () => ['p', 0]
    },
    text: { group: 'inline' }
  }
})

describe('createHoverChatPlugin', () => {
  beforeEach(() => {
    useChatStore.getState().resetPadChatState()
  })

  it('prunes widgetRegistry immediately via Decoration.widget destroy when a heading is deleted', () => {
    const doc = schema.node('doc', null, [
      schema.node('heading', { level: 1, 'toc-id': 'h-keep' }, [schema.text('Keep')]),
      schema.node('heading', { level: 2, 'toc-id': 'h-drop' }, [schema.text('Drop')])
    ])

    const mount = document.createElement('div')
    document.body.appendChild(mount)

    let view!: EditorView
    const fakeEditor = {
      get state() {
        return view.state
      },
      commands: { setTextSelection: jest.fn() }
    } as unknown as Editor

    const state = EditorState.create({
      doc,
      plugins: [createHoverChatPlugin(fakeEditor)]
    })
    view = new EditorView(mount, { state })

    const keepBtn = mount.querySelector<HTMLButtonElement>('[data-heading-id="h-keep"] button')
    const droppedBtn = mount.querySelector<HTMLButtonElement>('[data-heading-id="h-drop"] button')
    expect(keepBtn).not.toBeNull()
    expect(droppedBtn).not.toBeNull()
    expect(keepBtn?.classList.contains('select-none')).toBe(true)
    expect(keepBtn?.style.userSelect).toBe('')

    // Delete the second heading from the document.
    const dropStart = view.state.doc.child(0).nodeSize
    const dropEnd = dropStart + view.state.doc.child(1).nodeSize
    view.dispatch(view.state.tr.delete(dropStart, dropEnd))
    expect(droppedBtn?.isConnected).toBe(false)

    // Hydrate unread counts for both headings — only the live heading button should update.
    useChatStore.getState().hydrateChannels(
      [
        {
          id: 'ch-keep',
          heading_id: 'h-keep',
          unread_message_count: 3
        } as Channel,
        {
          id: 'ch-drop',
          heading_id: 'h-drop',
          unread_message_count: 7
        } as Channel
      ],
      true
    )

    expect(keepBtn?.dataset.unreadCount).toBe('3')
    expect(droppedBtn?.dataset.unreadCount).toBeUndefined()

    view.destroy()
    mount.remove()
  })
})
