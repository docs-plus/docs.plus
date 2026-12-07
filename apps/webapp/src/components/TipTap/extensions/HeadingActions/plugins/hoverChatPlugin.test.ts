import { useChatStore, useStore } from '@stores'
import { Schema } from '@tiptap/pm/model'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { EditorView } from '@tiptap/pm/view'
import type { Channel, Editor } from '@types'
import type { DocumentMetadata } from '@utils/fetchDocument'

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

  it('reacts to live canComment changes via subscribeCanCommentChange and cleans up on view.destroy()', () => {
    const initialSettings = useStore.getState().settings
    useStore.getState().setWorkspaceSettings({
      metadata: {
        documentId: 'doc-1',
        ownerId: 'owner-1',
        generalAccess: 'edit',
        effectiveRole: 'edit',
        isPrivate: false,
        readOnly: false,
        keywords: [],
        docClientId: 'public.doc-1',
        slug: 'pad',
        title: 'Pad'
      } as DocumentMetadata,
      providerStatus: 'saved',
      authorizedScope: 'read-write',
      accessRemoved: false
    })

    const doc = schema.node('doc', null, [
      schema.node('heading', { level: 1, 'toc-id': 'h-1' }, [schema.text('Hello heading')])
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
      selection: TextSelection.create(doc, 1, 6),
      plugins: [createHoverChatPlugin(fakeEditor)]
    })
    view = new EditorView(mount, { state })
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 6)))

    const wrap = mount.querySelector<HTMLElement>('[data-heading-id="h-1"]')
    expect(wrap?.classList.contains('has-selection')).toBe(true)

    // Live downgrade to Can view detaches has-selection immediately.
    useStore.getState().setWorkspaceSetting('metadata', {
      ...useStore.getState().settings.metadata,
      generalAccess: 'view',
      effectiveRole: 'view'
    })
    expect(wrap?.classList.contains('has-selection')).toBe(false)

    // Destroying the view unsubscribes cleanly without throwing on subsequent store updates.
    view.destroy()
    expect(() => {
      useStore.getState().setWorkspaceSetting('metadata', {
        ...useStore.getState().settings.metadata,
        generalAccess: 'edit',
        effectiveRole: 'edit'
      })
    }).not.toThrow()

    mount.remove()
    useStore.setState({ settings: initialSettings })
  })
})
