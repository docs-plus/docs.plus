import { ClearFormatting } from '@components/TipTap/clearFormatting'
import {
  clearActiveBoundedMarks,
  isBoundedInlineMarkName,
  isLinkMarkName,
  readActiveBoundedMarks,
  readActiveBoundedMarkSummary,
  readActiveMarksAt
} from '@components/TipTap/extensions/boundedInlineMarks'
import { Highlight } from '@components/TipTap/extensions/highlight'
import { InlineMarkExit } from '@components/TipTap/extensions/inline-mark-exit'
import { ParagraphStyle } from '@components/TipTap/extensions/paragraph-style'
import { TextColor } from '@components/TipTap/extensions/text-color'
import { TitleDocument } from '@components/TipTap/extensions/title-document'
import { InlineCode } from '@docs.plus/extension-inline-code'
import { Icons } from '@icons'
import { overlayRegistry } from '@services/overlayRegistry'
import { registerPadSurfaceHost } from '@services/padSurfaceOpener'
import { useStore } from '@stores'
import { fireEvent, render } from '@testing-library/react'
import { type AnyExtension, Editor, Extension, Mark } from '@tiptap/core'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { Subscript } from '@tiptap/extension-subscript'
import { Superscript } from '@tiptap/extension-superscript'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import { DOMParser, DOMSerializer, Schema } from '@tiptap/pm/model'
import { EditorState, Plugin, TextSelection } from '@tiptap/pm/state'
import { EditorView } from '@tiptap/pm/view'
import StarterKit from '@tiptap/starter-kit'
import {
  prosemirrorJSONToYDoc,
  undo,
  ySyncPlugin,
  ySyncPluginKey,
  yUndoPlugin
} from '@tiptap/y-tiptap'
import { createElement } from 'react'

import { SlashMenu } from '../extensions/slash-menu/slash-menu'
import { addLineBelowHeading } from '../mediaPopovers/mediaInsert'

import {
  canInsertBlock,
  canOpenSlashMenu,
  clearSlashSession,
  evaluateSlashQuery,
  executeSlashItem,
  filterSlashItems,
  getSlashSession,
  handleSlashKey,
  insertBlock,
  moveSlashSelection,
  pickSlashIndex,
  pickSlashSelection,
  readSlashContext,
  resetRecentSlashItems,
  shouldAutoDismissSlashQuery,
  type SlashItem,
  syncSlashSession
} from './slashMenuCore'
import SlashMenuList from './SlashMenuList'

// Minimal hyperlink mark matching TipTap's `hyperlink` mark name so tests verify
// link preservation & active-link guards without loading popovers/DOM deps.
const TestHyperlink = Mark.create({
  name: 'hyperlink',
  addAttributes() {
    return { href: { default: null } }
  },
  parseHTML() {
    return [{ tag: 'a[href]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['a', HTMLAttributes, 0]
  }
})

// Minimal inline image atom to verify cross-mark boundary guard rejects `<img>/`.
const TestInlineImage = {
  group: 'inline',
  inline: true,
  atom: true
}

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: {
      group: 'block',
      content: 'inline*',
      toDOM: () => ['p', 0]
    },
    heading: {
      group: 'block',
      content: 'inline*',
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
    codeBlock: {
      group: 'block',
      content: 'text*',
      code: true,
      toDOM: () => ['pre', ['code', 0]]
    },
    image: {
      ...TestInlineImage,
      toDOM: () => ['img']
    },
    text: { group: 'inline' }
  },
  marks: {
    bold: {
      toDOM: () => ['strong', 0]
    },
    hyperlink: {
      attrs: { href: { default: 'https://docs.plus' } },
      toDOM: (mark) => ['a', { href: mark.attrs.href }, 0]
    }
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
    group: 'blocks',
    icon: Icons.heading,
    aliases: [],
    can: () => true,
    run
  }
}

function createPadTestEditor(content: Record<string, unknown>, extra: AnyExtension[] = []): Editor {
  const host = document.createElement('div')
  document.body.append(host)
  return new Editor({
    element: host,
    extensions: [
      StarterKit.configure({
        document: false,
        paragraph: false,
        link: false,
        heading: { levels: [1, 2, 3, 4, 5, 6] }
      }),
      TitleDocument.configure({ editable: true }),
      ParagraphStyle,
      ClearFormatting,
      TaskList,
      TaskItem.configure({ nested: true }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      InlineCode.extend({ excludes: 'inlineCode code' }),
      Superscript,
      Subscript,
      TestHyperlink,
      TextColor,
      Highlight,
      InlineMarkExit,
      ...extra
    ],
    content
  })
}

function destroyPadTestEditor(editor: Editor): void {
  const el = editor.options.element
  editor.destroy()
  if (el instanceof HTMLElement) el.remove()
}

function setEditableWorkspace(): void {
  useStore.getState().setWorkspaceSettings({
    padMode: 'editing',
    fullRead: false,
    authorizedScope: null,
    contentForkError: false
  })
}

function posOfText(editor: Editor, needle: string, at: 'start' | 'end' = 'end'): number {
  let found = -1
  editor.state.doc.descendants((node, pos) => {
    if (found >= 0) return false
    if (node.isTextblock && node.textContent.includes(needle)) {
      const idx = node.textContent.indexOf(needle)
      found = pos + 1 + idx + (at === 'end' ? needle.length : 0)
      return false
    }
  })
  if (found < 0) throw new Error(`Text "${needle}" not found`)
  return found
}

describe('slashMenuCore context (#332, #346)', () => {
  it('readSlashContext reports the innermost list ancestor, not an outer list', () => {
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

    expect(readSlashContext({ state: stateAtText(docJson, 'top') }).nearestListType).toBeNull()
    expect(readSlashContext({ state: stateAtText(docJson, 'quoted') }).nearestListType).toBeNull()
    expect(readSlashContext({ state: stateAtText(docJson, 'outer-bullet') }).nearestListType).toBe(
      'bulletList'
    )
    expect(readSlashContext({ state: stateAtText(docJson, 'inner-ordered') }).nearestListType).toBe(
      'orderedList'
    )
    expect(readSlashContext({ state: stateAtText(docJson, 'quoted-task') }).nearestListType).toBe(
      'taskList'
    )
  })

  it('readSlashContext sets isTopLevelParagraph true only on depth-1 paragraphs', () => {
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

    expect(readSlashContext({ state: stateAtText(docJson, 'top-p') }).isTopLevelParagraph).toBe(
      true
    )
    expect(readSlashContext({ state: stateAtText(docJson, 'h2') }).isTopLevelParagraph).toBe(false)
    expect(readSlashContext({ state: stateAtText(docJson, 'quote-p') }).isTopLevelParagraph).toBe(
      false
    )
    expect(readSlashContext({ state: stateAtText(docJson, 'list-p') }).isTopLevelParagraph).toBe(
      false
    )
  })
})

describe('boundedInlineMarks position-safe policy', () => {
  it('isolates caret storedMarks from reads at other positions and clears bounded mark kinds selectively', () => {
    expect(isLinkMarkName('hyperlink')).toBe(true)
    expect(isLinkMarkName('link')).toBe(true)
    expect(isLinkMarkName('highlight')).toBe(false)
    expect(isBoundedInlineMarkName('highlight')).toBe(true)
    expect(isBoundedInlineMarkName('textStyle')).toBe(true)
    expect(isBoundedInlineMarkName('inlineCode')).toBe(true)
    expect(isBoundedInlineMarkName('code')).toBe(true)
    expect(isBoundedInlineMarkName('superscript')).toBe(true)
    expect(isBoundedInlineMarkName('subscript')).toBe(true)
    expect(isBoundedInlineMarkName('bold')).toBe(false)

    const editor = createPadTestEditor({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'combo',
              marks: [
                { type: 'bold' },
                { type: 'highlight', attrs: { color: 'red' } },
                { type: 'textStyle', attrs: { color: 'blue' } }
              ]
            }
          ]
        },
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'linked',
              marks: [{ type: 'hyperlink', attrs: { href: 'https://docs.plus' } }]
            }
          ]
        }
      ]
    })

    try {
      const comboEnd = posOfText(editor, 'combo', 'end')
      const linkedEnd = posOfText(editor, 'linked', 'end')
      editor.commands.setTextSelection(comboEnd)

      // Clear only highlight at caret: leaves bold + textStyle:blue in storedMarks.
      expect(clearActiveBoundedMarks(editor, { kind: 'highlight' })).toBe(true)
      expect(
        readActiveMarksAt(editor.state)
          .map((m) => m.type.name)
          .sort()
      ).toEqual(['bold', 'textStyle'])
      expect(readActiveBoundedMarks(editor.state).map((m) => m.type.name)).toEqual(['textStyle'])

      // Reading at another paragraph must NOT inherit caret storedMarks.
      const linkedSummary = readActiveBoundedMarkSummary(editor.state, linkedEnd)
      expect(linkedSummary).toEqual({
        highlight: null,
        textColor: null,
        inlineCode: false,
        superscript: false,
        subscript: false,
        inLink: true
      })

      // Empty-string highlight color normalizes to `'default'` instead of `''`.
      const emptyColorMark = editor.schema.marks.highlight.create({ color: '' })
      editor.view.dispatch(editor.state.tr.setStoredMarks([emptyColorMark]))
      expect(readActiveBoundedMarkSummary(editor.state).highlight).toBe('default')

      // evaluateSlashQuery returns matching context + items in one pass.
      editor.view.dispatch(
        editor.state.tr.setStoredMarks([editor.schema.marks.textStyle.create({ color: 'blue' })])
      )
      const evalResult = evaluateSlashQuery(editor, '')
      expect(evalResult.context.isTopLevelParagraph).toBe(true)
      expect(evalResult.context.activeMarks.textColor).toBe('blue')
      expect(evalResult.context.activeMarks.highlight).toBeNull()
      expect(evalResult.items[0]?.id).toBe('active-textColor-default')
    } finally {
      destroyPadTestEditor(editor)
    }
  })
})

describe('cross-mark slash trigger guards', () => {
  beforeEach(() => {
    setEditableWorkspace()
  })

  function fakeEditor(state: EditorState) {
    return { isDestroyed: false, isEditable: true, state }
  }

  it('allows block start and after ASCII space or NBSP, and blocks URLs, dates, fractions, bold/, img/, Title, code, and active links', () => {
    const doc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '/' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '/' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'hello /red' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'hello\u00A0/red' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'https://docs.plus' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '12/21' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '1/2' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
            { type: 'text', text: '/' }
          ]
        },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
            { type: 'text', text: ' /' }
          ]
        },
        {
          type: 'paragraph',
          content: [{ type: 'image' }, { type: 'text', text: '/' }]
        },
        { type: 'codeBlock', content: [{ type: 'text', text: '/code' }] },
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'click /here',
              marks: [{ type: 'hyperlink', attrs: { href: 'https://docs.plus' } }]
            }
          ]
        }
      ]
    })

    const state = EditorState.create({ doc })
    const ed = fakeEditor(state)

    const childStart = (idx: number) => {
      let pos = 0
      for (let i = 0; i < idx; i += 1) pos += doc.child(i).nodeSize
      return pos + 1
    }

    // 0: Title line 1 — always blocked
    expect(canOpenSlashMenu(ed, { from: childStart(0), to: childStart(0) + 1 }, state)).toBe(false)
    // 1: Empty body paragraph `/` — allowed
    expect(canOpenSlashMenu(ed, { from: childStart(1), to: childStart(1) + 1 }, state)).toBe(true)
    // 2: Mid-line after ASCII space `hello /red` — allowed
    expect(canOpenSlashMenu(ed, { from: childStart(2) + 6, to: childStart(2) + 10 }, state)).toBe(
      true
    )
    // 3: Mid-line after NBSP — allowed
    expect(canOpenSlashMenu(ed, { from: childStart(3) + 6, to: childStart(3) + 10 }, state)).toBe(
      true
    )
    // 4: URL `https://docs.plus` — blocked at both slashes
    expect(canOpenSlashMenu(ed, { from: childStart(4) + 6, to: childStart(4) + 7 }, state)).toBe(
      false
    )
    expect(canOpenSlashMenu(ed, { from: childStart(4) + 7, to: childStart(4) + 8 }, state)).toBe(
      false
    )
    // 5: Date `12/21` — blocked
    expect(canOpenSlashMenu(ed, { from: childStart(5) + 2, to: childStart(5) + 5 }, state)).toBe(
      false
    )
    // 6: Fraction `1/2` — blocked
    expect(canOpenSlashMenu(ed, { from: childStart(6) + 1, to: childStart(6) + 3 }, state)).toBe(
      false
    )
    // 7: Cross-mark `**bold**/` — blocked (no space between bold mark and `/`)
    expect(canOpenSlashMenu(ed, { from: childStart(7) + 4, to: childStart(7) + 5 }, state)).toBe(
      false
    )
    // 8: Cross-mark `**bold** /` — allowed (preceded by space)
    expect(canOpenSlashMenu(ed, { from: childStart(8) + 5, to: childStart(8) + 6 }, state)).toBe(
      true
    )
    // 9: Inline atom `<img>/` — blocked (`\ufffc` before `/`)
    expect(canOpenSlashMenu(ed, { from: childStart(9) + 1, to: childStart(9) + 2 }, state)).toBe(
      false
    )
    // 10: Code block `/code` — blocked
    expect(canOpenSlashMenu(ed, { from: childStart(10), to: childStart(10) + 5 }, state)).toBe(
      false
    )
    // 11: Inside active hyperlink `click /here` — blocked
    expect(canOpenSlashMenu(ed, { from: childStart(11) + 6, to: childStart(11) + 11 }, state)).toBe(
      false
    )
  })

  it('auto-dismisses on second slash and after >3 unmatched chars past last match', () => {
    expect(shouldAutoDismissSlashQuery('usr/bin', 0, 0)).toBe(true)
    expect(shouldAutoDismissSlashQuery('hz', 0, 1)).toBe(false)
    expect(shouldAutoDismissSlashQuery('hzxy', 0, 1)).toBe(false)
    expect(shouldAutoDismissSlashQuery('hzxyz', 0, 1)).toBe(true)
    expect(shouldAutoDismissSlashQuery('config', 0, 2)).toBe(true)
    expect(shouldAutoDismissSlashQuery('h2', 1, 0)).toBe(false)
  })
})

describe('6-context Smart Slash ranking, execution, and forward-only colors + exit', () => {
  beforeEach(() => {
    setEditableWorkspace()
    resetRecentSlashItems()
    clearSlashSession()
  })

  it('adapts all 6 contexts: empty paragraph, mid-sentence, heading, list, table cell, and blockquote', () => {
    const editor = createPadTestEditor({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Doc Title' }] },
        { type: 'paragraph' },
        { type: 'paragraph', content: [{ type: 'text', text: 'Mid sentence ' }] },
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Section' }] },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Item' }] }]
            }
          ]
        },
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableHeader',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Col A' }] }]
                },
                {
                  type: 'tableHeader',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Col B' }] }]
                }
              ]
            },
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableCell',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Cell 1' }] }]
                },
                {
                  type: 'tableCell',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Cell 2' }] }]
                }
              ]
            }
          ]
        },
        {
          type: 'blockquote',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Quoted text' }] }]
        }
      ]
    })

    try {
      // 1. Empty paragraph
      const emptyPos = editor.state.doc.child(0).nodeSize + 1
      editor.commands.setTextSelection(emptyPos)
      const emptyCtx = readSlashContext(editor)
      expect(emptyCtx.isTopLevelParagraph).toBe(true)
      expect(emptyCtx.isEmptyBlock).toBe(true)
      const emptyItems = filterSlashItems(editor, '')
      expect(emptyItems[0]?.group).toBe('blocks')
      // Blocks, Insert, At cursor. Media and Link need a host that this editor lacks.
      expect(emptyItems.map((i) => i.id)).toEqual([
        'heading1',
        'heading2',
        'heading3',
        'bulletList',
        'orderedList',
        'taskList',
        'blockquote',
        'subtitle',
        'table',
        'divider',
        'codeBlock',
        'comment',
        'today',
        'textColorMenu',
        'highlightMenu'
      ])
      expect(emptyItems.some((i) => i.id === 'normal')).toBe(false)
      expect(emptyItems.some((i) => i.id === 'clearFormatting')).toBe(false)
      expect(emptyItems.some((i) => i.id === 'tableAddRowAfter')).toBe(false)
      expect(emptyItems.some((i) => i.id === 'heading4')).toBe(false)
      // H4-H6 surface on search
      expect(filterSlashItems(editor, 'h4')[0]?.id).toBe('heading4')
      // Empty block tie-breakers: `/sub` -> Subtitle, `/code` -> Code block
      expect(filterSlashItems(editor, 'sub')[0]?.id).toBe('subtitle')
      expect(filterSlashItems(editor, 'code')[0]?.id).toBe('codeBlock')

      // 2. Mid-sentence non-empty paragraph
      editor.commands.setTextSelection(posOfText(editor, 'Mid sentence '))
      const midCtx = readSlashContext(editor)
      expect(midCtx.isTopLevelParagraph).toBe(true)
      expect(midCtx.isEmptyBlock).toBe(false)
      const midItems = filterSlashItems(editor, '')
      expect(midItems[0]?.group).toBe('atCursor')
      // Mid-sentence tie-breakers flip: `/sub` -> Subscript, `/code` -> Inline code
      expect(filterSlashItems(editor, 'sub')[0]?.id).toBe('subscript')
      expect(filterSlashItems(editor, 'code')[0]?.id).toBe('inlineCode')

      // 3. Inside Heading 2: hides Heading 2, keeps Heading 1 / Heading 3 / Normal
      editor.commands.setTextSelection(posOfText(editor, 'Section'))
      const headingItems = filterSlashItems(editor, '')
      expect(headingItems.some((i) => i.id === 'heading2')).toBe(false)
      expect(headingItems.some((i) => i.id === 'heading3')).toBe(true)
      expect(headingItems.some((i) => i.id === 'bulletList')).toBe(false)
      expect(headingItems.some((i) => i.id === 'normal')).toBe(true)
      expect(headingItems.some((i) => i.id === 'blockquote')).toBe(false)
      expect(headingItems.slice(0, 4).map((i) => i.id)).toEqual([
        'normal',
        'subtitle',
        'heading1',
        'heading3'
      ])

      // 4. Inside Bullet list: hides bulletList + headings, keeps orderedList / taskList / normal
      editor.commands.setTextSelection(posOfText(editor, 'Item'))
      const listItems = filterSlashItems(editor, '')
      expect(listItems.some((i) => i.id === 'bulletList')).toBe(false)
      expect(listItems.some((i) => i.id === 'heading1')).toBe(false)
      expect(listItems.some((i) => i.id === 'orderedList')).toBe(true)
      expect(listItems.some((i) => i.id === 'taskList')).toBe(true)
      expect(listItems.some((i) => i.id === 'normal')).toBe(true)

      // 5. Inside Table cell: pins Table actions first, hard-blocks nested Table & Divider
      editor.commands.setTextSelection(posOfText(editor, 'Cell 1'))
      const tableItems = filterSlashItems(editor, '')
      expect(tableItems[0]?.group).toBe('table')
      expect(tableItems.filter((i) => i.group === 'table').length).toBe(8)
      expect(tableItems.some((i) => i.id === 'table')).toBe(false)
      expect(tableItems.some((i) => i.id === 'divider')).toBe(false)
      expect(tableItems.slice(8).map((i) => i.id)).toEqual([
        'comment',
        'today',
        'textColorMenu',
        'highlightMenu',
        'bulletList',
        'orderedList',
        'taskList',
        'blockquote',
        'codeBlock'
      ])

      // 6. Inside Blockquote: hides blockquote, keeps normal + lists + headings
      editor.commands.setTextSelection(posOfText(editor, 'Quoted text'))
      const quoteItems = filterSlashItems(editor, '')
      expect(quoteItems.some((i) => i.id === 'blockquote')).toBe(false)
      expect(quoteItems.some((i) => i.id === 'normal')).toBe(true)
      expect(quoteItems.some((i) => i.id === 'bulletList')).toBe(true)
      expect(quoteItems.some((i) => i.id.startsWith('heading'))).toBe(false)
      expect(filterSlashItems(editor, 'h2').map((i) => [i.id, i.disabledReason])).toEqual([
        ['heading2', 'Not in a quote']
      ])
    } finally {
      destroyPadTestEditor(editor)
    }
  })

  it('ranks highlight/color queries cleanly without noisy subsequence pollution and tracks session Recent', () => {
    const editor = createPadTestEditor({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
        { type: 'paragraph' }
      ]
    })

    try {
      const emptyPos = editor.state.doc.child(0).nodeSize + 1
      editor.commands.setTextSelection(emptyPos)

      expect(filterSlashItems(editor, 'highlight')[0]?.id).toBe('highlight-yellow')
      expect(filterSlashItems(editor, 'hl')[0]?.id).toBe('highlight-yellow')
      expect(filterSlashItems(editor, 'bg')[0]?.id).toBe('highlight-yellow')

      const redMatches = filterSlashItems(editor, 'red').map((i) => i.id)
      expect(redMatches).toContain('textColor-red')
      expect(redMatches).toContain('highlight-red')
      expect(redMatches).not.toContain('orderedList')
      expect(redMatches).not.toContain('highlight-green')

      expect(filterSlashItems(editor, 'cb').some((i) => i.id === 'codeBlock')).toBe(true)

      // Pick Divider via executeSlashItem: must create a trailing paragraph (not a ghost H1
      // under TitleDocument) and surface Divider at top of Recent with a CSS-safe id.
      editor.commands.insertContentAt(emptyPos, '/hr')
      const dividerItem = filterSlashItems(editor, 'hr').find((i) => i.id === 'divider')!
      expect(executeSlashItem(editor, { from: emptyPos, to: emptyPos + 3 }, dividerItem)).toBe(true)
      expect(editor.state.doc.child(1).type.name).toBe('horizontalRule')
      expect(editor.state.doc.child(2).type.name).toBe('paragraph')
      expect(editor.state.selection.$from.parent.type.name).toBe('paragraph')

      const afterBrowse = filterSlashItems(editor, '')
      expect(afterBrowse[0]?.group).toBe('recent')
      expect(afterBrowse[0]?.id).toBe('recent-divider')
    } finally {
      destroyPadTestEditor(editor)
    }
  })

  it('executes forward-only colors & highlights (preserving earlier text + trigger space) and supports mid-line Turn-into + Insert-below', () => {
    const editor = createPadTestEditor({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
        { type: 'paragraph' },
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Hello /redbg' }]
        },
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Prefix /blue' }]
        },
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Release plan /h2' }]
        },
        {
          type: 'heading',
          attrs: { level: 2 },
          content: [{ type: 'text', text: 'Keep heading /table' }]
        }
      ]
    })

    try {
      // 1. Empty block `/red` arms storedMarks with ZERO dummy text
      const emptyPos = editor.state.doc.child(0).nodeSize + 1
      editor.commands.insertContentAt(emptyPos, '/red')
      const redTextItem = filterSlashItems(editor, 'red').find((i) => i.id === 'textColor-red')!
      executeSlashItem(editor, { from: emptyPos, to: emptyPos + 4 }, redTextItem)
      expect(editor.state.doc.child(1).textContent).toBe('')
      expect(
        editor.state.storedMarks?.some(
          (m) => m.type.name === 'textStyle' && m.attrs.color === 'red'
        )
      ).toBe(true)

      // 2. End of non-empty paragraph `/redbg` leaves `"Hello "` plain (space preserved!) and marks ONLY newly typed text
      const redBgEnd = posOfText(editor, ' /redbg', 'end')
      const redBgItem = filterSlashItems(editor, 'redbg').find((i) => i.id === 'highlight-red')!
      executeSlashItem(editor, { from: redBgEnd - 6, to: redBgEnd }, redBgItem)
      editor.view.dispatch(editor.state.tr.insertText('urgent'))

      const hlPara = editor.state.doc.child(2)
      expect(hlPara.textContent).toBe('Hello urgent')
      const hlSpans: Array<{ text: string; marks: string[] }> = []
      hlPara.forEach((child) => {
        if (child.isText) {
          hlSpans.push({
            text: child.text ?? '',
            marks: child.marks.map((m) => `${m.type.name}:${String(m.attrs.color ?? '')}`)
          })
        }
      })
      expect(hlSpans).toEqual([
        { text: 'Hello ', marks: [] },
        { text: 'urgent', marks: ['highlight:red'] }
      ])

      // 3. End of non-empty paragraph `/blue` leaves `"Prefix "` plain and colors ONLY newly typed text
      const blueEnd = posOfText(editor, ' /blue', 'end')
      const blueTextItem = filterSlashItems(editor, 'blue').find((i) => i.id === 'textColor-blue')!
      executeSlashItem(editor, { from: blueEnd - 5, to: blueEnd }, blueTextItem)
      editor.view.dispatch(editor.state.tr.insertText('note'))

      const bluePara = editor.state.doc.child(3)
      expect(bluePara.textContent).toBe('Prefix note')
      const blueSpans: Array<{ text: string; marks: string[] }> = []
      bluePara.forEach((child) => {
        if (child.isText) {
          blueSpans.push({
            text: child.text ?? '',
            marks: child.marks.map((m) => `${m.type.name}:${String(m.attrs.color ?? '')}`)
          })
        }
      })
      expect(blueSpans).toEqual([
        { text: 'Prefix ', marks: [] },
        { text: 'note', marks: ['textStyle:blue'] }
      ])

      // 4. Mid-line Turn-into `/h2` preserves text and trims trailing space
      const h2End = posOfText(editor, ' /h2', 'end')
      const h2Item = filterSlashItems(editor, 'h2').find((i) => i.id === 'heading2')!
      executeSlashItem(editor, { from: h2End - 3, to: h2End }, h2Item)
      expect(editor.state.doc.child(4).type.name).toBe('heading')
      expect(editor.state.doc.child(4).attrs.level).toBe(2)
      expect(editor.state.doc.child(4).textContent).toBe('Release plan')

      // 5. Inside Heading `/table` inserts 3x3 table BELOW heading without splitting heading
      const tblEnd = posOfText(editor, ' /table', 'end')
      const tableItem = filterSlashItems(editor, 'table').find((i) => i.id === 'table')!
      executeSlashItem(editor, { from: tblEnd - 6, to: tblEnd }, tableItem)
      expect(editor.state.doc.child(5).type.name).toBe('heading')
      expect(editor.state.doc.child(5).textContent).toBe('Keep heading')
      expect(editor.state.doc.child(6).type.name).toBe('table')
    } finally {
      destroyPadTestEditor(editor)
    }
  })

  it('pins contextual exits above Recent for all 5 bounded marks and matches /exit & /stop #1', () => {
    const editor = createPadTestEditor({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Prefix /redbg' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Run /inline' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'x /sup' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'H /sub' }] }
      ]
    })

    try {
      // 1. Highlight active → pins Stop highlighting above Recent, suppresses red highlight in Recent
      const endPos = posOfText(editor, ' /redbg', 'end')
      const redBgItem = filterSlashItems(editor, 'redbg').find((i) => i.id === 'highlight-red')!
      executeSlashItem(editor, { from: endPos - 6, to: endPos }, redBgItem)
      editor.view.dispatch(editor.state.tr.insertText('alert '))

      const browse = filterSlashItems(editor, '')
      expect(browse[0]?.group).toBe('active')
      expect(browse[0]?.id).toBe('active-highlight-none')
      expect(browse[0]?.label).toBe('Stop highlighting')
      expect(browse.some((i) => i.id === 'recent-highlight-red')).toBe(false)
      expect(new Set(browse.map((i) => i.id)).size).toBe(browse.length)

      expect(filterSlashItems(editor, 'stop')[0]?.id).toBe('highlight-none')
      expect(filterSlashItems(editor, 'exit')[0]?.id).toBe('highlight-none')

      // Executing Stop highlighting exits highlight without stripping `"alert "` and never pollutes Recent
      const stopPos = editor.state.selection.from
      editor.commands.insertContentAt(stopPos, '/stop')
      const stopItem = filterSlashItems(editor, 'stop')[0]!
      executeSlashItem(editor, { from: stopPos, to: stopPos + 5 }, stopItem)
      const recentAfterStop = filterSlashItems(editor, '')
        .filter((i) => i.group === 'recent')
        .map((i) => i.id)
      expect(recentAfterStop).toEqual(['recent-highlight-red'])
      editor.view.dispatch(editor.state.tr.insertText('plain'))

      const spans: Array<{ text: string; marks: string[] }> = []
      editor.state.doc.child(1).forEach((child) => {
        if (child.isText) {
          spans.push({
            text: child.text ?? '',
            marks: child.marks.map((m) => `${m.type.name}:${String(m.attrs.color ?? '')}`)
          })
        }
      })
      expect(spans).toEqual([
        { text: 'Prefix ', marks: [] },
        { text: 'alert ', marks: ['highlight:red'] },
        { text: 'plain', marks: [] }
      ])

      // 2. Inline code active → pins Exit inline code above Recent & matches /exit #1
      const codeEnd = posOfText(editor, ' /inline', 'end')
      const codeItem = filterSlashItems(editor, 'inline').find((i) => i.id === 'inlineCode')!
      executeSlashItem(editor, { from: codeEnd - 7, to: codeEnd }, codeItem)
      editor.view.dispatch(editor.state.tr.insertText('bun test'))
      expect(filterSlashItems(editor, '')[0]?.id).toBe('active-exit-inlineCode')
      expect(filterSlashItems(editor, 'exit')[0]?.id).toBe('exit-inlineCode')
      expect(filterSlashItems(editor, '').some((i) => i.id === 'recent-inlineCode')).toBe(false)

      // 3. Superscript active → pins Exit superscript & matches /exit #1
      const supEnd = posOfText(editor, ' /sup', 'end')
      const supItem = filterSlashItems(editor, 'sup').find((i) => i.id === 'superscript')!
      executeSlashItem(editor, { from: supEnd - 4, to: supEnd }, supItem)
      editor.view.dispatch(editor.state.tr.insertText('2'))
      expect(filterSlashItems(editor, '')[0]?.id).toBe('active-exit-superscript')
      expect(filterSlashItems(editor, 'exit')[0]?.id).toBe('exit-superscript')

      // 4. Subscript active → pins Exit subscript & matches /exit #1
      const subEnd = posOfText(editor, ' /sub', 'end')
      const subItem = filterSlashItems(editor, 'sub').find((i) => i.id === 'subscript')!
      executeSlashItem(editor, { from: subEnd - 4, to: subEnd }, subItem)
      editor.view.dispatch(editor.state.tr.insertText('2'))
      expect(filterSlashItems(editor, '')[0]?.id).toBe('active-exit-subscript')
      expect(filterSlashItems(editor, 'exit')[0]?.id).toBe('exit-subscript')
    } finally {
      destroyPadTestEditor(editor)
    }
  })

  it('InlineMarkExit exits all 5 bounded marks via Escape, ArrowRight, ArrowLeft, and Enter while preserving bold/italic/links', () => {
    const editor = createPadTestEditor({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'hello',
              marks: [
                { type: 'bold' },
                { type: 'textStyle', attrs: { color: 'blue' } },
                { type: 'highlight', attrs: { color: 'red' } }
              ]
            }
          ]
        },
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'mid',
              marks: [{ type: 'highlight', attrs: { color: 'yellow' } }]
            },
            { type: 'text', text: ' plain' }
          ]
        },
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'foo', marks: [{ type: 'inlineCode' }] }]
        },
        {
          type: 'paragraph',
          content: [{ type: 'text', text: '12', marks: [{ type: 'superscript' }] }]
        },
        {
          type: 'paragraph',
          content: [{ type: 'text', text: '20', marks: [{ type: 'subscript' }] }]
        },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [
                    {
                      type: 'text',
                      text: 'task',
                      marks: [{ type: 'highlight', attrs: { color: 'green' } }]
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
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: 'quoted',
                  marks: [{ type: 'inlineCode' }]
                }
              ]
            }
          ]
        }
      ]
    })

    const pressKey = (key: string): KeyboardEvent => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      editor.view.dom.dispatchEvent(event)
      return event
    }

    const storedMarkNames = (): string[] => (editor.state.storedMarks ?? []).map((m) => m.type.name)

    try {
      // 1. Non-editable editor (Viewing / Full Read / History) never intercepts Escape or Arrows
      editor.commands.setTextSelection(posOfText(editor, 'hello', 'end'))
      editor.setEditable(false)
      try {
        expect(pressKey('Escape').defaultPrevented).toBe(false)
        expect(pressKey('ArrowRight').defaultPrevented).toBe(false)
        editor.commands.setTextSelection(posOfText(editor, 'mid', 'start'))
        expect(pressKey('ArrowLeft').defaultPrevented).toBe(false)
      } finally {
        editor.setEditable(true)
      }

      // 2. Escape yields while an overlay is registered, and ArrowRight/ArrowLeft yield while a menu is open
      editor.commands.setTextSelection(posOfText(editor, 'hello', 'end'))
      const unregisterOverlay = overlayRegistry.register({ layer: 'popover' })
      try {
        expect(pressKey('Escape').defaultPrevented).toBe(false)
      } finally {
        unregisterOverlay()
      }
      const unregisterMenu = overlayRegistry.register({ layer: 'menu' })
      try {
        expect(pressKey('ArrowRight').defaultPrevented).toBe(false)
        expect(editor.state.storedMarks).toBeNull()
        editor.commands.setTextSelection(posOfText(editor, 'mid', 'start'))
        expect(pressKey('ArrowLeft').defaultPrevented).toBe(false)
      } finally {
        unregisterMenu()
      }

      // 3. Offset 0 of a marked block after toggling bold: ArrowRight walks into the mark (no misfire)
      editor.commands.setTextSelection(posOfText(editor, 'mid', 'start'))
      editor.commands.toggleBold()
      expect(pressKey('ArrowRight').defaultPrevented).toBe(false)

      // 4. Escape clears BOTH highlight & textStyle atomically while PRESERVING bold
      editor.commands.setTextSelection(posOfText(editor, 'hello', 'end'))
      expect(pressKey('Escape').defaultPrevented).toBe(true)
      expect(storedMarkNames()).toEqual(['bold'])
      expect(pressKey('Escape').defaultPrevented).toBe(false)

      // 5. ArrowRight inside `hel|lo`, `fo|o`, and `1|2` does NOT intercept (walks letter-by-letter)
      editor.commands.setTextSelection(posOfText(editor, 'hello', 'start') + 3)
      expect(pressKey('ArrowRight').defaultPrevented).toBe(false)
      editor.commands.setTextSelection(posOfText(editor, 'foo', 'start') + 2)
      expect(pressKey('ArrowRight').defaultPrevented).toBe(false)
      editor.commands.setTextSelection(posOfText(editor, '12', 'start') + 1)
      expect(pressKey('ArrowRight').defaultPrevented).toBe(false)

      // 6. ArrowRight at end of NON-last paragraph exits highlight+textStyle (keeping bold) on 1st press, passes on 2nd
      editor.commands.setTextSelection(posOfText(editor, 'hello', 'end'))
      expect(pressKey('ArrowRight').defaultPrevented).toBe(true)
      expect(storedMarkNames()).toEqual(['bold'])
      expect(pressKey('ArrowRight').defaultPrevented).toBe(false)

      // 7. ArrowRight exits inlineCode, superscript, and subscript at end of non-last paragraphs
      editor.commands.setTextSelection(posOfText(editor, 'foo', 'end'))
      expect(pressKey('ArrowRight').defaultPrevented).toBe(true)
      expect(storedMarkNames()).toEqual([])
      expect(pressKey('ArrowRight').defaultPrevented).toBe(false)

      editor.commands.setTextSelection(posOfText(editor, '12', 'end'))
      expect(pressKey('ArrowRight').defaultPrevented).toBe(true)
      expect(storedMarkNames()).toEqual([])

      editor.commands.setTextSelection(posOfText(editor, '20', 'end'))
      expect(pressKey('Escape').defaultPrevented).toBe(true)
      expect(storedMarkNames()).toEqual([])

      // 8. ArrowRight at right edge before plain text (`[mid]| plain`) exits on 1st press, passes on 2nd
      editor.commands.setTextSelection(posOfText(editor, 'mid', 'end'))
      expect(pressKey('ArrowRight').defaultPrevented).toBe(true)
      expect(storedMarkNames()).toEqual([])
      expect(pressKey('ArrowRight').defaultPrevented).toBe(false)

      // 9. ArrowLeft at offset 0 of a highlighted line exits on 1st press, passes on 2nd
      editor.commands.setTextSelection(posOfText(editor, 'mid', 'start'))
      expect(pressKey('ArrowLeft').defaultPrevented).toBe(true)
      expect(storedMarkNames()).toEqual([])
      expect(pressKey('ArrowLeft').defaultPrevented).toBe(false)

      // 10. Enter (`splitBlock` with keepMarks) at end of bold+highlighted paragraph strips highlight/textStyle while preserving bold
      editor.commands.setTextSelection(posOfText(editor, 'hello', 'end'))
      editor.commands.splitBlock({ keepMarks: true })
      expect(editor.state.selection.$from.parent.textContent).toBe('')
      expect(storedMarkNames()).toEqual(['bold'])

      // 11. Picking `/redbg` on an empty block STILL arms storedMarks
      const emptyBlockPos = editor.state.selection.from
      editor.commands.insertContentAt(emptyBlockPos, '/redbg')
      const redBgItem = filterSlashItems(editor, 'redbg').find((i) => i.id === 'highlight-red')!
      executeSlashItem(editor, { from: emptyBlockPos, to: emptyBlockPos + 6 }, redBgItem)
      expect(storedMarkNames()).toContain('highlight')

      // 12. Enter at end of highlighted listItem and inlineCode blockquote starts new empty blocks plain
      editor.commands.setTextSelection(posOfText(editor, 'task', 'end'))
      editor.commands.splitListItem('listItem')
      expect(editor.state.selection.$from.parent.textContent).toBe('')
      expect(storedMarkNames()).not.toContain('highlight')

      editor.commands.setTextSelection(posOfText(editor, 'quoted', 'end'))
      editor.commands.splitBlock({ keepMarks: true })
      expect(editor.state.selection.$from.parent.textContent).toBe('')
      expect(storedMarkNames()).not.toContain('inlineCode')
    } finally {
      destroyPadTestEditor(editor)
    }
  })

  it('preserves chained inline marks (/redbg -> /blue) and never resurrects exited marks on post-Escape /today or /blue', () => {
    const editor = createPadTestEditor({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Prefix /redbg' }] },
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'alert ',
              marks: [{ type: 'highlight', attrs: { color: 'red' } }]
            }
          ]
        }
      ]
    })

    const pressKey = (key: string): KeyboardEvent => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      editor.view.dom.dispatchEvent(event)
      return event
    }

    try {
      // 1. Chained `/redbg` -> `/blue` before typing text keeps BOTH highlight:red and textStyle:blue
      const redEnd = posOfText(editor, ' /redbg', 'end')
      const redBgItem = filterSlashItems(editor, 'redbg').find((i) => i.id === 'highlight-red')!
      executeSlashItem(editor, { from: redEnd - 6, to: redEnd }, redBgItem)

      const blueStart = editor.state.selection.from
      editor.view.dispatch(editor.state.tr.insertText('/blue'))
      const blueItem = filterSlashItems(editor, 'blue').find((i) => i.id === 'textColor-blue')!
      executeSlashItem(editor, { from: blueStart, to: blueStart + 5 }, blueItem)
      editor.view.dispatch(editor.state.tr.insertText('combo'))

      const comboSpans: Array<{ text: string; marks: string[] }> = []
      editor.state.doc.child(1).forEach((child) => {
        if (child.isText) {
          comboSpans.push({
            text: child.text ?? '',
            marks: child.marks.map((m) => `${m.type.name}:${String(m.attrs.color ?? '')}`).sort()
          })
        }
      })
      expect(comboSpans).toEqual([
        { text: 'Prefix ', marks: [] },
        { text: 'combo', marks: ['highlight:red', 'textStyle:blue'] }
      ])

      // 2. Exiting `<mark>alert </mark>|` via Escape, then running `/blue` or `/today`, never resurrects highlight:red
      editor.commands.setTextSelection(posOfText(editor, 'alert ', 'end'))
      expect(pressKey('Escape').defaultPrevented).toBe(true)

      const afterEscPos = editor.state.selection.from
      editor.view.dispatch(editor.state.tr.insertText('/blue'))
      executeSlashItem(editor, { from: afterEscPos, to: afterEscPos + 5 }, blueItem)
      editor.view.dispatch(editor.state.tr.insertText('clean '))

      // Now Escape again and run `/today` — date must be plain (zero highlight/textStyle)
      expect(pressKey('Escape').defaultPrevented).toBe(true)
      const todayPos = editor.state.selection.from
      editor.view.dispatch(editor.state.tr.insertText('/today'))
      const todayItem = filterSlashItems(editor, 'today').find((i) => i.id === 'today')!
      executeSlashItem(editor, { from: todayPos, to: todayPos + 6 }, todayItem)

      const postEscSpans: Array<{ text: string; marks: string[] }> = []
      editor.state.doc.child(2).forEach((child) => {
        if (child.isText) {
          postEscSpans.push({
            text: child.text ?? '',
            marks: child.marks.map((m) => `${m.type.name}:${String(m.attrs.color ?? '')}`).sort()
          })
        }
      })
      expect(postEscSpans[0]).toEqual({ text: 'alert ', marks: ['highlight:red'] })
      expect(postEscSpans[1]).toEqual({ text: 'clean ', marks: ['textStyle:blue'] })
      expect(postEscSpans[2]?.marks).toEqual([])
      expect(postEscSpans[2]?.text.length).toBeGreaterThan(4)
    } finally {
      destroyPadTestEditor(editor)
    }
  })

  it('Highlight & TextColor parse/render semantic keys cleanly and ClearFormatting strips both while preserving hyperlink & Block style (#392)', () => {
    const editor = createPadTestEditor({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
        {
          type: 'heading',
          attrs: { level: 2 },
          content: [
            {
              type: 'text',
              text: 'Styled',
              marks: [
                { type: 'textStyle', attrs: { color: 'red' } },
                { type: 'highlight', attrs: { color: 'yellow' } },
                { type: 'hyperlink', attrs: { href: 'https://docs.plus' } }
              ]
            }
          ]
        }
      ]
    })

    try {
      // 1. Render HTML uses semantic data attrs with zero inline style
      const fragment = DOMSerializer.fromSchema(editor.schema).serializeFragment(
        editor.state.doc.child(1).content
      )
      const wrap = document.createElement('div')
      wrap.append(fragment)
      const span = wrap.querySelector('span[data-text-color="red"]')
      const mark = wrap.querySelector('mark[data-color="yellow"]')
      expect(span).not.toBeNull()
      expect(span?.getAttribute('style')).toBeNull()
      expect(mark).not.toBeNull()
      expect(mark?.getAttribute('style')).toBeNull()

      // 2. Parse HTML snaps known hexes to semantic keys & ignores plain/unknown spans
      const parseHost = document.createElement('div')
      parseHost.innerHTML =
        '<h1>T</h1><p><span style="color: #145cc2">blue</span><span>plain</span><span style="color: #123456">unknown</span><mark style="background-color: #fef08a">hl</mark><mark style="background-color: #123456">legacy</mark></p>'
      const parsed = DOMParser.fromSchema(editor.schema).parse(parseHost)
      const parsedPara = parsed.child(1)
      // Plain <span> and unknown color <span style="color: #123456"> both produce zero marks
      // and ProseMirror coalesces their adjacent unmarked text into one node.
      expect(parsedPara.child(0).marks.map((m) => [m.type.name, m.attrs.color])).toEqual([
        ['textStyle', 'blue']
      ])
      expect(parsedPara.child(1).text).toBe('plainunknown')
      expect(parsedPara.child(1).marks).toHaveLength(0)
      expect(parsedPara.child(2).marks.map((m) => [m.type.name, m.attrs.color])).toEqual([
        ['highlight', 'yellow']
      ])
      // Browser/jsdom CSSOM normalizes `#123456` to `rgb(18, 52, 86)` while preserving it in attrs.color.
      expect(parsedPara.child(3).marks.map((m) => [m.type.name, m.attrs.color])).toEqual([
        ['highlight', 'rgb(18, 52, 86)']
      ])
      // Legacy unknown highlight renders bare <mark> with no inline style
      const legacyWrap = document.createElement('div')
      legacyWrap.append(
        DOMSerializer.fromSchema(editor.schema).serializeFragment(parsedPara.content)
      )
      const marks = legacyWrap.querySelectorAll('mark')
      expect(marks[1]?.getAttribute('data-color')).toBeNull()
      expect(marks[1]?.getAttribute('style')).toBeNull()

      // 3. ClearFormatting strips textStyle + highlight, preserves hyperlink AND Heading 2 block style
      const h2Start = editor.state.doc.child(0).nodeSize + 1
      editor.commands.setTextSelection({ from: h2Start, to: h2Start + 'Styled'.length })
      expect(editor.can().clearFormatting()).toBe(true)
      expect(editor.commands.clearFormatting()).toBe(true)

      const h2After = editor.state.doc.child(1)
      expect(h2After.type.name).toBe('heading')
      expect(h2After.attrs.level).toBe(2)
      expect(h2After.child(0).marks.map((m) => m.type.name)).toEqual(['hyperlink'])
    } finally {
      destroyPadTestEditor(editor)
    }
  })

  it('inserts Divider cleanly below empty listItem and taskItem without violating paragraph block* schema', () => {
    const editor = createPadTestEditor({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: '/hr' }] }]
            }
          ]
        },
        {
          type: 'taskList',
          content: [
            {
              type: 'taskItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: '/hr' }] }]
            }
          ]
        }
      ]
    })

    try {
      // Empty bullet list item `/hr`
      const liEnd = posOfText(editor, '/hr', 'end')
      editor.commands.setTextSelection(liEnd)
      const dividerItem = filterSlashItems(editor, 'hr').find((i) => i.id === 'divider')!
      expect(executeSlashItem(editor, { from: liEnd - 3, to: liEnd }, dividerItem)).toBe(true)
      expect(() => editor.state.doc.check()).not.toThrow()
      expect(editor.state.doc.child(1).type.name).toBe('bulletList')
      expect(editor.state.doc.child(1).firstChild?.firstChild?.type.name).toBe('paragraph')
      expect(editor.state.doc.child(2).type.name).toBe('horizontalRule')

      // Empty task item `/hr`
      const taskEnd = posOfText(editor, '/hr', 'end')
      editor.commands.setTextSelection(taskEnd)
      expect(executeSlashItem(editor, { from: taskEnd - 3, to: taskEnd }, dividerItem)).toBe(true)
      expect(() => editor.state.doc.check()).not.toThrow()
      expect(editor.state.doc.child(4).type.name).toBe('taskList')
      expect(editor.state.doc.child(4).firstChild?.firstChild?.type.name).toBe('paragraph')
      expect(editor.state.doc.child(5).type.name).toBe('horizontalRule')
    } finally {
      destroyPadTestEditor(editor)
    }
  })

  it('returns false without mutating or throwing when executeSlashItem receives out-of-bounds or inverted ranges', () => {
    const editor = createPadTestEditor({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Body' }] }
      ]
    })
    let ran = 0
    const item = makeTestSlashItem('noop', () => {
      ran += 1
    })

    try {
      const size = editor.state.doc.content.size
      expect(executeSlashItem(editor, { from: -1, to: 2 }, item)).toBe(false)
      expect(executeSlashItem(editor, { from: 1, to: size + 5 }, item)).toBe(false)
      expect(executeSlashItem(editor, { from: 5, to: 2 }, item)).toBe(false)
      expect(ran).toBe(0)
      expect(editor.state.doc.child(1).textContent).toBe('Body')
    } finally {
      destroyPadTestEditor(editor)
    }
  })
})

describe('slashMenuCore executeSlashItem undo boundary (#332)', () => {
  beforeEach(() => {
    setEditableWorkspace()
    resetRecentSlashItems()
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
              setTextSelection() {
                return this
              },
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
              return {
                setTextSelection() {
                  return this
                },
                run: () => true
              }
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

  it('preserves highlight when query is unchanged, resets when query changes, and tracks last matched length', () => {
    const items = [
      makeTestSlashItem('heading1'),
      makeTestSlashItem('heading2'),
      makeTestSlashItem('heading3')
    ]
    const pick = () => {}

    syncSlashSession({ query: 'h', items, pick })
    expect(getSlashSession()?.selectedIndex).toBe(0)
    expect(shouldAutoDismissSlashQuery('hzzz', 0)).toBe(false)
    expect(shouldAutoDismissSlashQuery('hzzzz', 0)).toBe(true)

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
    expect(shouldAutoDismissSlashQuery('hezzz', 0)).toBe(false)

    // Unmatched query keeps lastMatchedLength at 2 so tail length can trigger auto-dismiss.
    syncSlashSession({ query: 'hezzzz', items: [], pick })
    expect(shouldAutoDismissSlashQuery('hezzzz', 0)).toBe(true)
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

  it('opens a swatch grid with keys, moves by row, and goes back from the first swatch', () => {
    const picked: string[] = []
    const swatches = Array.from({ length: 7 }, (_, i) => makeTestSlashItem(`textColor-${i}`))
    const items = [
      makeTestSlashItem('heading1'),
      { ...makeTestSlashItem('textColorMenu'), swatches }
    ]
    const press = (key: string, init: Partial<KeyboardEvent> = {}) =>
      handleSlashKey({
        key,
        shiftKey: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        ...init
      })
    const selected = () => getSlashSession()!.items[getSlashSession()!.selectedIndex]?.id

    syncSlashSession({ query: '', items, pick: (item) => picked.push(item.id) })
    // → belongs to the caret on a plain row, and Tab keeps its job while nothing is typed.
    expect(press('ArrowRight')).toBe(false)
    expect(press('Tab')).toBe(false)
    press('ArrowDown')
    expect(press('Enter')).toBe(true)
    expect(picked).toEqual([])
    expect(selected()).toBe('textColor-0')

    press('ArrowDown')
    expect(selected()).toBe('textColor-5')
    press('ArrowDown')
    expect(selected()).toBe('textColor-5')
    press('ArrowUp')
    press('ArrowRight')
    expect(selected()).toBe('textColor-1')

    // A remote edit re-syncs the same query: the grid and the picked swatch stay.
    syncSlashSession({ query: '', items, pick: (item) => picked.push(item.id) })
    expect(selected()).toBe('textColor-1')

    press('ArrowLeft')
    expect(press('ArrowLeft')).toBe(true)
    expect(getSlashSession()?.opened).toBeNull()
    expect(selected()).toBe('textColorMenu')

    press('ArrowRight')
    press('Enter')
    expect(picked).toEqual(['textColor-0'])
  })

  it('picks a typed match on Tab and never a blocked row', () => {
    const picked: string[] = []
    const pick = (item: SlashItem) => picked.push(item.id)
    const key = (name: string) => ({
      key: name,
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false
    })

    const blocked = { ...makeTestSlashItem('tableAddRowAfter'), disabledReason: 'Not in a table' }
    syncSlashSession({ query: 'addrow', items: [blocked], pick })
    expect(getSlashSession()?.selectedIndex).toBe(-1)
    for (const name of ['Enter', 'Tab', 'ArrowDown']) {
      expect(handleSlashKey(key(name))).toBe(false)
    }
    expect(pickSlashIndex(0)).toBe(false)

    syncSlashSession({ query: 'h', items: [makeTestSlashItem('heading1')], pick })
    expect(handleSlashKey({ ...key('Tab'), shiftKey: true })).toBe(false)
    expect(handleSlashKey(key('Tab'))).toBe(true)
    expect(picked).toEqual(['heading1'])
  })
})

describe('slash menu repairs', () => {
  const title = { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] }
  let editor: Editor

  beforeEach(() => {
    setEditableWorkspace()
    // The sheet host runs the same plugin. The popover host costs seconds in jsdom (floating-ui).
    useStore.getState().setWorkspaceEditorSetting('isMobile', true)
    Element.prototype.scrollIntoView = jest.fn()
  })
  afterEach(() => {
    destroyPadTestEditor(editor)
    useStore.getState().setWorkspaceEditorSetting('isMobile', false)
  })

  // The pad has appendTransaction plugins, so one keystroke can apply twice.
  const FollowUp = Extension.create({
    name: 'followUp',
    addProseMirrorPlugins: () => [
      new Plugin({
        appendTransaction: (transactions, _oldState, state) =>
          transactions.some((tr) => tr.docChanged) ? state.tr.setMeta('followUp', true) : null
      })
    ]
  })
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

  const isMenuOpen = () => Boolean(editor.view.dom.querySelector('.slash-menu-query'))
  const press = (key: string, init: KeyboardEventInit = {}) =>
    editor.view.someProp('handleKeyDown', (handle) =>
      handle(editor.view, new KeyboardEvent('keydown', { key, ...init }))
    )

  it('stays closed after Escape when a peer edits the line, then a caret update arrives', () => {
    editor = createPadTestEditor(
      { type: 'doc', content: [title, { type: 'heading', attrs: { level: 2 } }] },
      [SlashMenu, FollowUp]
    )
    editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize + 1)
    editor.commands.insertContent('/')
    expect(isMenuOpen()).toBe(true)
    press('Escape')
    expect(isMenuOpen()).toBe(false)

    // y-tiptap shape: the whole block is replaced and the `/` shifts right.
    const from = editor.state.doc.child(0).nodeSize
    const block = editor.state.schema.nodeFromJSON({
      type: 'heading',
      attrs: { level: 2 },
      content: [{ type: 'text', text: 'yes /' }]
    })
    const tr = editor.state.tr.replaceWith(from, from + editor.state.doc.child(1).nodeSize, block)
    tr.setSelection(TextSelection.create(tr.doc, from + 6))
    editor.view.dispatch(tr.setMeta(ySyncPluginKey, { isChangeOrigin: true }))
    expect(isMenuOpen()).toBe(false)

    // A peer's caret moving is a local transaction with no y-sync meta.
    editor.view.dispatch(editor.state.tr.setMeta('cursor', true))
    expect(isMenuOpen()).toBe(false)

    editor.commands.insertContent(' /')
    expect(isMenuOpen()).toBe(true)
  })

  it('does not pick a row on Shift+Enter or Mod+Enter', async () => {
    editor = createPadTestEditor({ type: 'doc', content: [title, { type: 'paragraph' }] }, [
      SlashMenu
    ])
    for (const modifier of [{ shiftKey: true }, { metaKey: true }, { ctrlKey: true }]) {
      editor.commands.setContent({ type: 'doc', content: [title, { type: 'paragraph' }] })
      editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize + 1)
      editor.commands.insertContent('/')
      await flush()
      expect(getSlashSession()?.items.length).toBeGreaterThan(0)
      press('Enter', modifier)
      expect(editor.getJSON().content?.[1]?.type).toBe('paragraph')
      press('Escape')
    }
  })

  it('picks a row on pointer movement, not when a row appears under a resting pointer', () => {
    editor = createPadTestEditor({ type: 'doc', content: [title, { type: 'paragraph' }] })
    syncSlashSession({
      query: '',
      items: [makeTestSlashItem('heading1'), makeTestSlashItem('heading2')],
      pick: () => {}
    })
    const view = render(createElement(SlashMenuList, { editor }))
    const second = view.getAllByRole('option')[1]!

    fireEvent.mouseOver(second)
    expect(getSlashSession()?.selectedIndex).toBe(0)
    fireEvent.mouseMove(second)
    expect(getSlashSession()?.selectedIndex).toBe(1)
    view.unmount()
    clearSlashSession()
  })

  it('adds no line for Media in a heading until media is inserted', () => {
    editor = createPadTestEditor({
      type: 'doc',
      content: [title, { type: 'heading', attrs: { level: 2 } }, { type: 'paragraph' }]
    })
    const unregister = registerPadSurfaceHost('insertMedia', () => {})
    editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize + 1)
    const before = editor.getJSON()

    const media = filterSlashItems(editor, 'media').find((item) => item.id === 'picture')!
    media.run(editor, readSlashContext(editor))
    expect(editor.getJSON()).toEqual(before)

    addLineBelowHeading(editor)
    expect(editor.state.doc.child(1).type.name).toBe('heading')
    expect(editor.state.doc.child(2).type.name).toBe('paragraph')
    expect(editor.state.doc.childCount).toBe(before.content!.length + 1)
    expect(editor.state.selection.$from.parent).toBe(editor.state.doc.child(2))
    unregister()
  })

  it('refuses an Insert block when the selection ends in a table cell', () => {
    const cell = (text: string) => ({
      type: 'tableCell',
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }]
    })
    editor = createPadTestEditor({
      type: 'doc',
      content: [
        title,
        { type: 'paragraph', content: [{ type: 'text', text: 'before' }] },
        { type: 'table', content: [{ type: 'tableRow', content: [cell('first'), cell('next')] }] }
      ]
    })
    editor.commands.setTextSelection({
      from: posOfText(editor, 'before'),
      to: posOfText(editor, 'first')
    })
    const before = editor.getJSON()

    expect(canInsertBlock(editor, 'table')).toBe(false)
    expect(canInsertBlock(editor, 'divider')).toBe(false)
    insertBlock(editor, 'table')
    expect(editor.getJSON()).toEqual(before)
  })
})
