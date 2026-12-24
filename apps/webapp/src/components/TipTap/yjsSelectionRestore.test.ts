import { Schema } from '@tiptap/pm/model'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { EditorView } from '@tiptap/pm/view'
import { prosemirrorJSONToYDoc, ySyncPlugin } from '@tiptap/y-tiptap'
import * as Y from 'yjs'

import { PadUniqueID } from './extensions/pad-unique-id'
import * as H from './testUtils/listHarness'

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: {
      group: 'block',
      content: 'text*',
      attrs: { paragraphStyle: { default: null } },
      toDOM: () => ['p', 0]
    },
    heading: {
      group: 'block',
      content: 'text*',
      attrs: { level: { default: 1 }, 'toc-id': { default: null } },
      toDOM: (node) => [`h${node.attrs.level}`, { 'data-toc-id': node.attrs['toc-id'] }, 0]
    },
    codeBlock: {
      group: 'block',
      content: 'text*',
      code: true,
      attrs: { language: { default: null } },
      toDOM: () => ['pre', ['code', 0]]
    },
    text: { group: 'inline' }
  }
})

type PeerPair = {
  docA: Y.Doc
  docB: Y.Doc
  viewA: EditorView
  viewB: EditorView
  syncAtoB: () => void
  destroy: () => void
}

function createSyncedPeers(initialDocJson: Record<string, unknown>): PeerPair {
  const docA = prosemirrorJSONToYDoc(schema, initialDocJson, 'default')
  const docB = new Y.Doc()
  Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA))

  const containerA = document.createElement('div')
  const containerB = document.createElement('div')
  document.body.append(containerA, containerB)

  const createView = (container: HTMLElement, ydoc: Y.Doc) =>
    new EditorView(container, {
      state: EditorState.create({
        schema,
        plugins: [ySyncPlugin(ydoc.getXmlFragment('default'))]
      })
    })

  const viewA = createView(containerA, docA)
  const viewB = createView(containerB, docB)

  const syncAtoB = () => {
    const svB = Y.encodeStateVector(docB)
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA, svB))
  }

  const destroy = () => {
    viewA.destroy()
    viewB.destroy()
    containerA.remove()
    containerB.remove()
    docA.destroy()
    docB.destroy()
  }

  return { docA, docB, viewA, viewB, syncAtoB, destroy }
}

function setCaret(view: EditorView, pos: number): void {
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)))
}

describe('y-tiptap selection restore (#532, #510)', () => {
  it('preserves shifted caret offset on remote insert inside heading, codeBlock, and paragraph with unique attrs', () => {
    const peers = createSyncedPeers({
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 1, 'toc-id': 'title-1' },
          content: [{ type: 'text', text: 'Hello world' }]
        },
        {
          type: 'paragraph',
          attrs: { paragraphStyle: 'subtitle' },
          content: [{ type: 'text', text: 'Subtitle body' }]
        },
        {
          type: 'codeBlock',
          attrs: { language: 'javascript' },
          content: [{ type: 'text', text: 'const answer = 42\nconsole.log(answer)' }]
        },
        {
          type: 'codeBlock',
          attrs: { language: 'mermaid' },
          content: [{ type: 'text', text: 'graph TD\n  A --> B' }]
        }
      ]
    })

    try {
      const checkInsertBeforeCaret = (
        blockIndex: number,
        caretOffsetInBlock: number,
        insertOffsetInBlock: number,
        insertedText: string
      ) => {
        let blockStart = 0
        for (let i = 0; i < blockIndex; i++) {
          blockStart += peers.viewB.state.doc.child(i).nodeSize
        }
        const initialPos = blockStart + 1 + caretOffsetInBlock
        const insertPos = blockStart + 1 + insertOffsetInBlock

        setCaret(peers.viewB, initialPos)
        peers.viewA.dispatch(peers.viewA.state.tr.insertText(insertedText, insertPos))
        peers.syncAtoB()

        const expectedPos = initialPos + insertedText.length
        expect(peers.viewB.state.selection.anchor).toBe(expectedPos)
        expect(peers.viewB.state.selection.head).toBe(expectedPos)
      }

      // Heading with unique toc-id: mid-text and end-of-block caret.
      checkInsertBeforeCaret(0, 5, 0, 'PREFIX ')
      checkInsertBeforeCaret(0, 18, 0, 'NEW ')

      // Paragraph with unique paragraphStyle: end-of-block caret.
      checkInsertBeforeCaret(1, 13, 0, 'Intro: ')

      // CodeBlock (javascript): mid-line and end-of-block caret.
      checkInsertBeforeCaret(2, 30, 18, '// aaaa\n')
      checkInsertBeforeCaret(2, 45, 0, '// top\n')

      // CodeBlock (mermaid): end-of-block caret.
      checkInsertBeforeCaret(3, 18, 9, '  X --> Y\n')
    } finally {
      peers.destroy()
    }
  })

  it('keeps caret at offset 0 when a remote delete clears text before the caret in the first block', () => {
    const peers = createSyncedPeers({
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 1, 'toc-id': 'first-heading' },
          content: [{ type: 'text', text: 'Hello world' }]
        }
      ]
    })

    try {
      // Caret sits between "Hello" and " world" (pos 6 > 1).
      setCaret(peers.viewB, 6)
      // Remote peer deletes "Hello" (1..6), shifting caret to pos 1 (offset 0 of the same heading).
      peers.viewA.dispatch(peers.viewA.state.tr.delete(1, 6))
      peers.syncAtoB()

      expect(peers.viewB.state.selection.anchor).toBe(1)
      expect(peers.viewB.state.selection.head).toBe(1)
    } finally {
      peers.destroy()
    }
  })

  it('still follows a moved heading across blocks on a TOC structural move (#510)', () => {
    const peers = createSyncedPeers({
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 1, 'toc-id': 'title' },
          content: [{ type: 'text', text: 'Title' }]
        },
        {
          type: 'heading',
          attrs: { level: 2, 'toc-id': 'sec-a' },
          content: [{ type: 'text', text: 'Alpha' }]
        },
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Body A' }]
        },
        {
          type: 'heading',
          attrs: { level: 2, 'toc-id': 'sec-b' },
          content: [{ type: 'text', text: 'Beta' }]
        },
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Body B' }]
        }
      ]
    })

    try {
      const docBefore = peers.viewB.state.doc
      const headingBStart =
        docBefore.child(0).nodeSize + docBefore.child(1).nodeSize + docBefore.child(2).nodeSize
      // Caret inside Heading B ("Be|ta", offset 2).
      setCaret(peers.viewB, headingBStart + 1 + 2)

      // Simulate #510 TOC move on Peer A: delete old Y.XmlElements for section B and insert new ones before section A.
      const fragA = peers.docA.getXmlFragment('default')
      peers.docA.transact(() => {
        fragA.delete(3, 2)

        const movedHeading = new Y.XmlElement('heading')
        movedHeading.setAttribute('level', 2 as unknown as string)
        movedHeading.setAttribute('toc-id', 'sec-b')
        const headingText = new Y.XmlText()
        headingText.insert(0, 'Beta')
        movedHeading.insert(0, [headingText])

        const movedBody = new Y.XmlElement('paragraph')
        const bodyText = new Y.XmlText()
        bodyText.insert(0, 'Body B')
        movedBody.insert(0, [bodyText])

        fragA.insert(1, [movedHeading, movedBody])
      })
      peers.syncAtoB()

      const docAfter = peers.viewB.state.doc
      expect(docAfter.child(1).attrs['toc-id']).toBe('sec-b')

      // Caret must follow the moved heading to child(1), offset 2 ("Be|ta").
      const movedHeadingStart = docAfter.child(0).nodeSize
      expect(peers.viewB.state.selection.anchor).toBe(movedHeadingStart + 1 + 2)
      expect(peers.viewB.state.selection.head).toBe(movedHeadingStart + 1 + 2)
    } finally {
      peers.destroy()
    }
  })
})

describe('y-undo selection after an appended transaction', () => {
  afterEach(H.destroyPeers)

  it('puts the caret back at the split of a heading that gets a new id', () => {
    let id = 0
    const ids = PadUniqueID.configure({
      attributeName: 'toc-id',
      types: ['heading'],
      generateID: () => `id-${id++}`,
      padId: 'undo-caret',
      updateDocument: true
    })
    const { editor } = H.createPeer(undefined, [ids])
    H.load(editor, H.h(2, 'He|ad'), H.p('x'))

    H.press(editor, 'Enter')
    expect(H.show(editor)).toBe('h2"He" h2"|ad" "x"')

    H.expectUndoRedo(editor, 'h2"He|ad" "x"', 'h2"He" h2"|ad" "x"')
  })
})
