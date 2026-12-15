import { Icons } from '@icons'
import { useStore } from '@stores'
import type { Editor } from '@tiptap/core'
import { Schema } from '@tiptap/pm/model'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { EditorView } from '@tiptap/pm/view'
import { prosemirrorJSONToYDoc, undo, ySyncPlugin, yUndoPlugin } from '@tiptap/y-tiptap'

import {
  clearSlashSession,
  executeSlashItem,
  getSlashSession,
  isTopLevelParagraph,
  moveSlashSelection,
  nearestListType,
  pickSlashSelection,
  type SlashItem,
  syncSlashSession
} from './slashMenuCore'

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: {
      group: 'block',
      content: 'text*',
      toDOM: () => ['p', 0]
    },
    heading: {
      group: 'block',
      content: 'text*',
      attrs: { level: { default: 1 } },
      toDOM: (node) => [`h${node.attrs.level}`, 0]
    },
    blockquote: {
      group: 'block',
      content: 'block+',
      toDOM: () => ['blockquote', 0]
    },
    bulletList: {
      group: 'block',
      content: 'listItem+',
      toDOM: () => ['ul', 0]
    },
    orderedList: {
      group: 'block',
      content: 'listItem+',
      toDOM: () => ['ol', 0]
    },
    listItem: {
      content: 'paragraph block*',
      toDOM: () => ['li', 0]
    },
    taskList: {
      group: 'block',
      content: 'taskItem+',
      toDOM: () => ['ul', { 'data-type': 'taskList' }, 0]
    },
    taskItem: {
      content: 'paragraph block*',
      toDOM: () => ['li', { 'data-type': 'taskItem' }, 0]
    },
    text: { group: 'inline' }
  }
})

function stateAtText(docJson: Record<string, unknown>, needle: string): EditorState {
  const doc = schema.nodeFromJSON(docJson)
  let pos = -1
  doc.descendants((node, nodePos) => {
    if (pos >= 0) return false
    if (node.isTextblock && node.textContent === needle) {
      pos = nodePos + 1
    }
  })
  if (pos < 0) throw new Error(`Block "${needle}" not found`)
  return EditorState.create({ doc, selection: TextSelection.create(doc, pos) })
}

function makeTestSlashItem(id: string, run: (editor: Editor) => void = () => {}): SlashItem {
  return {
    id,
    label: id,
    icon: Icons.heading,
    aliases: [],
    can: () => true,
    run
  }
}

describe('slashMenuCore context (#332, #346)', () => {
  it('nearestListType returns the innermost list ancestor, not an outer list', () => {
    const docJson = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'top' }] },
        {
          type: 'blockquote',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'quoted' }] }]
        },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'outer-bullet' }] },
                {
                  type: 'orderedList',
                  content: [
                    {
                      type: 'listItem',
                      content: [
                        { type: 'paragraph', content: [{ type: 'text', text: 'inner-ordered' }] }
                      ]
                    }
                  ]
                }
              ]
            }
          ]
        },
        {
          type: 'blockquote',
          content: [
            {
              type: 'taskList',
              content: [
                {
                  type: 'taskItem',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'quoted-task' }] }]
                }
              ]
            }
          ]
        }
      ]
    }

    expect(nearestListType({ state: stateAtText(docJson, 'top') })).toBeNull()
    expect(nearestListType({ state: stateAtText(docJson, 'quoted') })).toBeNull()
    expect(nearestListType({ state: stateAtText(docJson, 'outer-bullet') })).toBe('bulletList')
    expect(nearestListType({ state: stateAtText(docJson, 'inner-ordered') })).toBe('orderedList')
    expect(nearestListType({ state: stateAtText(docJson, 'quoted-task') })).toBe('taskList')
  })

  it('isTopLevelParagraph is true only on depth-1 paragraphs', () => {
    const docJson = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'h2' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'top-p' }] },
        {
          type: 'blockquote',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'quote-p' }] }]
        },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'list-p' }] }]
            }
          ]
        }
      ]
    }

    expect(isTopLevelParagraph({ state: stateAtText(docJson, 'top-p') })).toBe(true)
    expect(isTopLevelParagraph({ state: stateAtText(docJson, 'h2') })).toBe(false)
    expect(isTopLevelParagraph({ state: stateAtText(docJson, 'quote-p') })).toBe(false)
    expect(isTopLevelParagraph({ state: stateAtText(docJson, 'list-p') })).toBe(false)
  })
})

describe('slashMenuCore executeSlashItem undo boundary (#332)', () => {
  beforeEach(() => {
    useStore.getState().setWorkspaceSettings({
      padMode: 'editing',
      fullRead: false,
      authorizedScope: null,
      contentForkError: false
    })
  })

  it('isolates a two-transaction Slash pick into one Yjs undo step within captureTimeout', () => {
    const ydoc = prosemirrorJSONToYDoc(
      schema,
      {
        type: 'doc',
        content: [
          { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
          { type: 'paragraph' }
        ]
      },
      'default'
    )
    const container = document.createElement('div')
    document.body.append(container)
    const view = new EditorView(container, {
      state: EditorState.create({
        schema,
        plugins: [ySyncPlugin(ydoc.getXmlFragment('default')), yUndoPlugin()]
      })
    })

    const editorLike = {
      get state() {
        return view.state
      },
      isDestroyed: false,
      isEditable: true,
      chain() {
        return {
          focus() {
            return this
          },
          deleteRange(range: { from: number; to: number }) {
            return {
              run: () => {
                view.dispatch(view.state.tr.delete(range.from, range.to))
                return true
              }
            }
          }
        }
      }
    } as unknown as Editor

    try {
      const paraPos = view.state.doc.child(0).nodeSize
      // 1. User types "/h2" in the empty paragraph.
      view.dispatch(view.state.tr.insertText('/h2', paraPos + 1))
      expect(view.state.doc.child(1).textContent).toBe('/h2')

      // 2. Slash pick runs deleteRange + setHeading as two separate PM transactions immediately (< 500ms).
      const heading2Item = makeTestSlashItem('heading2', () => {
        view.dispatch(
          view.state.tr.setBlockType(paraPos + 1, paraPos + 1, schema.nodes.heading, { level: 2 })
        )
      })
      const executed = executeSlashItem(
        editorLike,
        { from: paraPos + 1, to: paraPos + 4 },
        heading2Item
      )
      expect(executed).toBe(true)
      expect(view.state.doc.child(1).type.name).toBe('heading')
      expect(view.state.doc.child(1).attrs.level).toBe(2)

      // 3. User immediately types heading text (< 500ms).
      view.dispatch(view.state.tr.insertText('Section', paraPos + 1))
      expect(view.state.doc.child(1).textContent).toBe('Section')

      // Undo #1 removes only the typed heading text.
      undo(view.state)
      expect(view.state.doc.child(1).type.name).toBe('heading')
      expect(view.state.doc.child(1).textContent).toBe('')

      // Undo #2 reverses the entire Slash pick in ONE step, restoring "/h2" in a paragraph.
      undo(view.state)
      expect(view.state.doc.child(1).type.name).toBe('paragraph')
      expect(view.state.doc.child(1).textContent).toBe('/h2')

      // Undo #3 removes "/h2".
      undo(view.state)
      expect(view.state.doc.child(1).type.name).toBe('paragraph')
      expect(view.state.doc.child(1).textContent).toBe('')
    } finally {
      view.destroy()
      container.remove()
      ydoc.destroy()
    }
  })

  it('is a safe no-op when yUndoPlugin is absent or the editor is destroyed', () => {
    const state = stateAtText(
      { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }] }] },
      'a'
    )
    let ran = 0
    const makeEditor = (destroyed: boolean) =>
      ({
        state,
        isDestroyed: destroyed,
        isEditable: true,
        chain() {
          return {
            focus() {
              return this
            },
            deleteRange() {
              return { run: () => true }
            }
          }
        }
      }) as unknown as Editor

    const liveEditor = makeEditor(false)
    const destroyedEditor = makeEditor(true)
    const destroyingEditor = makeEditor(false)
    const range = { from: 1, to: 2 }

    expect(
      executeSlashItem(
        liveEditor,
        range,
        makeTestSlashItem('non-yjs', () => {
          ran += 1
        })
      )
    ).toBe(true)
    expect(
      executeSlashItem(
        destroyedEditor,
        range,
        makeTestSlashItem('already-destroyed', () => {
          ran += 1
        })
      )
    ).toBe(false)
    expect(
      executeSlashItem(
        destroyingEditor,
        range,
        makeTestSlashItem('destroys-mid-run', () => {
          ran += 1
          ;(destroyingEditor as { isDestroyed: boolean }).isDestroyed = true
        })
      )
    ).toBe(true)
    expect(ran).toBe(2)
  })
})

describe('slashMenuCore session', () => {
  afterEach(() => {
    clearSlashSession()
  })

  it('preserves highlight when query is unchanged and resets when query changes', () => {
    const items = [
      makeTestSlashItem('heading1'),
      makeTestSlashItem('heading2'),
      makeTestSlashItem('heading3')
    ]
    const pick = () => {}

    syncSlashSession({ query: 'h', items, pick })
    expect(getSlashSession()?.selectedIndex).toBe(0)

    expect(moveSlashSelection(2)).toBe(true)
    expect(getSlashSession()?.selectedIndex).toBe(2)

    // Loading pass before items resolve must not drop the highlight.
    syncSlashSession({ query: 'h', items: [], pick, loading: true })
    expect(getSlashSession()?.selectedIndex).toBe(2)

    // Same query after a remote range shift preserves the active row (and clamps if shorter).
    syncSlashSession({ query: 'h', items, pick })
    expect(getSlashSession()?.selectedIndex).toBe(2)

    syncSlashSession({ query: 'h', items: items.slice(0, 2), pick })
    expect(getSlashSession()?.selectedIndex).toBe(1)

    // New query resets highlight to row 0.
    syncSlashSession({ query: 'he', items, pick })
    expect(getSlashSession()?.selectedIndex).toBe(0)
  })

  it('returns false on Enter when matches are empty and picks the selected item otherwise', () => {
    const picked: string[] = []
    const items = [makeTestSlashItem('heading1'), makeTestSlashItem('heading2')]

    syncSlashSession({ query: 'zzz', items: [], pick: (item) => picked.push(item.id) })
    expect(moveSlashSelection(1)).toBe(false)
    expect(pickSlashSelection()).toBe(false)
    expect(picked).toEqual([])

    syncSlashSession({ query: 'h', items, pick: (item) => picked.push(item.id) })
    moveSlashSelection(1)
    expect(pickSlashSelection()).toBe(true)
    expect(picked).toEqual(['heading2'])
  })
})
