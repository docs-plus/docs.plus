/**
 * @jest-environment jsdom
 */
import { afterEach, describe, expect, it } from '@jest/globals'
import {
  type CommandProps,
  Editor,
  Extension,
  type JSONContent,
  Node,
  type RawCommands
} from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Indent, indentContextAtPos } from '../indent'

function createEditor(
  content: string | JSONContent,
  indent?: Parameters<typeof Indent.configure>[0]
): Editor {
  return new Editor({
    extensions: [StarterKit, Indent.configure(indent ?? {})],
    content,
    element: document.createElement('div')
  })
}

function selectAcrossBlocks(editor: Editor, blocks: Array<{ name: string; text: string }>) {
  const first = blocks[0]
  const last = blocks[blocks.length - 1]
  let from = 0
  let to = 0
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === first.name && node.textContent === first.text) from = pos + 1
    if (node.type.name === last.name && node.textContent === last.text)
      to = pos + 1 + (node.textContent?.length ?? 0)
  })
  editor.commands.setTextSelection({ from, to })
}

describe('@docs.plus/extension-indent', () => {
  const editors: Editor[] = []

  afterEach(() => {
    while (editors.length) {
      editors.pop()?.destroy()
    }
  })

  function track(editor: Editor): Editor {
    editors.push(editor)
    return editor
  }

  it('indentContextAtPos: top-level paragraph has parent doc', () => {
    const ed = track(createEditor('<p>x</p>'))
    const ctx = indentContextAtPos(ed.state.doc, 1)
    expect(ctx).toEqual({ textblockName: 'paragraph', parentName: 'doc' })
  })

  it('indentContextAtPos: paragraph in list has parent listItem', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Item' }] }]
            }
          ]
        }
      ]
    }
    const ed = track(createEditor(doc))
    let p: number | null = null
    ed.state.doc.descendants((node, pos) => {
      if (node.type.name === 'paragraph' && node.textContent === 'Item') p = pos + 1
    })
    expect(p).not.toBeNull()
    expect(indentContextAtPos(ed.state.doc, p!)).toEqual({
      textblockName: 'paragraph',
      parentName: 'listItem'
    })
  })

  it('inserts indentChars on indent command in paragraph', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hi' }] }]
    }
    const editor = track(createEditor(doc))
    editor.commands.setTextSelection(1)
    expect(editor.commands.indent()).toBe(true)
    expect(editor.getText()).toMatch(/^\s{2}Hi/)
  })

  it('returns false for indent in heading under default allowlist (doc/blockquote paragraphs only)', () => {
    const editor = track(createEditor('<h2>Title</h2>'))
    editor.commands.setTextSelection(1)
    expect(editor.commands.indent()).toBe(false)
  })

  it('indents heading when allowedIndentContexts includes heading + parent', () => {
    const editor = track(
      createEditor('<h2>Title</h2>', {
        indentChars: '\t',
        allowedIndentContexts: [{ textblock: 'heading', parent: 'doc' }]
      })
    )
    editor.commands.setTextSelection(1)
    expect(editor.commands.indent()).toBe(true)
    expect(editor.getText()).toMatch(/^\tTitle/)
  })

  it('returns false for indent in codeBlock (textblock not paragraph)', () => {
    const ed = track(
      createEditor({
        type: 'doc',
        content: [{ type: 'codeBlock', content: [{ type: 'text', text: 'codehere' }] }]
      })
    )
    let p: number | null = null
    ed.state.doc.descendants((node, pos) => {
      if (node.type.name === 'codeBlock') p = pos + 1
    })
    expect(p).not.toBeNull()
    ed.commands.setTextSelection(p!)
    expect(ed.commands.indent()).toBe(false)
    expect(ed.getText().trimEnd()).toBe('codehere')
  })

  it('returns false for indent in list item with defaults (no listItem context rule)', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Item' }] }]
            }
          ]
        }
      ]
    }
    const editor = track(createEditor(doc, { indentChars: '\t' }))
    let p: number | null = null
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'paragraph' && node.textContent === 'Item') p = pos + 1
    })
    expect(p).not.toBeNull()
    editor.commands.setTextSelection(p!)
    expect(editor.commands.indent()).toBe(false)
    expect(editor.getText()).not.toMatch(/\t/)
  })

  it('indent in list only when paragraph+listItem rule exists; body blocked if doc rule omitted', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Item' }] }]
            }
          ]
        }
      ]
    }
    const editor = track(
      createEditor(doc, {
        indentChars: '\t',
        allowedIndentContexts: [{ textblock: 'paragraph', parent: 'listItem' }]
      })
    )
    let p: number | null = null
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'paragraph' && node.textContent === 'Item') p = pos + 1
    })
    expect(p).not.toBeNull()
    editor.commands.setTextSelection(p!)
    expect(editor.commands.indent()).toBe(true)
    expect(editor.getText()).toMatch(/\t/)
  })

  it('returns false for body paragraph when contexts are only paragraph+listItem', () => {
    const editor = track(
      createEditor('<p>Body</p>', {
        indentChars: '\t',
        allowedIndentContexts: [{ textblock: 'paragraph', parent: 'listItem' }]
      })
    )
    editor.commands.setTextSelection(1)
    expect(editor.commands.indent()).toBe(false)
    expect(editor.getText()).toBe('Body')
  })

  it('returns false for paragraph in blockquote when contexts are only paragraph+doc', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'blockquote',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Q' }] }]
        }
      ]
    }
    const ed = track(
      createEditor(doc, { allowedIndentContexts: [{ textblock: 'paragraph', parent: 'doc' }] })
    )
    let p: number | null = null
    ed.state.doc.descendants((node, pos) => {
      if (node.type.name === 'paragraph' && node.textContent === 'Q') p = pos + 1
    })
    expect(p).not.toBeNull()
    ed.commands.setTextSelection(p!)
    expect(ed.commands.indent()).toBe(false)
  })

  it('returns false for body paragraph when contexts are only paragraph+blockquote', () => {
    const editor = track(
      createEditor('<p>Body</p>', {
        indentChars: '\t',
        allowedIndentContexts: [{ textblock: 'paragraph', parent: 'blockquote' }]
      })
    )
    editor.commands.setTextSelection(1)
    expect(editor.commands.indent()).toBe(false)
  })

  it('indents only in blockquote when contexts are only paragraph+blockquote', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'blockquote',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Q' }] }]
        }
      ]
    }
    const ed = track(
      createEditor(doc, {
        indentChars: '\t',
        allowedIndentContexts: [{ textblock: 'paragraph', parent: 'blockquote' }]
      })
    )
    let p: number | null = null
    ed.state.doc.descendants((node, pos) => {
      if (node.type.name === 'paragraph' && node.textContent === 'Q') p = pos + 1
    })
    expect(p).not.toBeNull()
    ed.commands.setTextSelection(p!)
    expect(ed.commands.indent()).toBe(true)
    expect(ed.getText()).toContain('\t')
  })

  it('returns false everywhere when allowedIndentContexts is empty', () => {
    const ed = track(createEditor('<p>x</p>', { allowedIndentContexts: [] }))
    ed.commands.setTextSelection(1)
    expect(ed.commands.indent()).toBe(false)
  })

  it('indents paragraph in blockquote with default contexts (paragraph under doc or blockquote)', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'blockquote',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Q' }] }]
        }
      ]
    }
    const ed = track(createEditor(doc, { indentChars: '\t' }))
    let p: number | null = null
    ed.state.doc.descendants((node, pos) => {
      if (node.type.name === 'paragraph' && node.textContent === 'Q') p = pos + 1
    })
    expect(p).not.toBeNull()
    ed.commands.setTextSelection(p!)
    expect(ed.commands.indent()).toBe(true)
    expect(ed.getText()).toContain('\t')
    expect(ed.getText()).toContain('Q')
  })

  it('outdent removes leading indentChars on command', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: '  Hi' }]
        }
      ]
    }
    const editor = track(createEditor(doc))
    editor.commands.setTextSelection(3)
    expect(editor.commands.outdent()).toBe(true)
    expect(editor.getText()).toBe('Hi')
  })

  it('returns false for outdent when empty selection has nothing to strip', () => {
    const editor = track(createEditor('<p>Hi</p>'))
    editor.commands.setTextSelection(1)
    expect(editor.commands.outdent()).toBe(false)
  })

  it('returns false for indent when multiline selection spans a disallowed textblock (e.g. heading)', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'H' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'P' }] }
      ]
    }
    const editor = track(createEditor(doc))
    selectAcrossBlocks(editor, [
      { name: 'heading', text: 'H' },
      { name: 'paragraph', text: 'P' }
    ])
    expect(editor.commands.indent()).toBe(false)
    expect(editor.getText()).toContain('H')
    expect(editor.getText()).toContain('P')
  })

  it('returns false for outdent when multiline selection spans a disallowed textblock', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '  H' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '  P' }] }
      ]
    }
    const editor = track(createEditor(doc))
    selectAcrossBlocks(editor, [
      { name: 'heading', text: '  H' },
      { name: 'paragraph', text: '  P' }
    ])
    expect(editor.commands.outdent()).toBe(false)
  })

  /** Real keydown through the view's keymap pipeline, like a browser Tab press. */
  function pressTab(editor: Editor, shiftKey = false): boolean {
    const event = new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', shiftKey })
    return editor.view.someProp('handleKeyDown', (f) => f(editor.view, event)) ?? false
  }

  /** Table-style fake: records can()-probe vs dispatched runs of its cell-nav commands. */
  function createCellNavEditor(runs: string[]): Editor {
    const record =
      (name: string) =>
      () =>
      ({ dispatch }: CommandProps) => {
        runs.push(`${name}:${dispatch ? 'real' : 'dry'}`)
        return true
      }
    const FakeCellNav = Extension.create({
      name: 'fakeCellNav',
      addCommands() {
        return {
          goToNextCell: record('next'),
          goToPreviousCell: record('prev')
        } as unknown as Partial<RawCommands>
      }
    })
    return track(
      new Editor({
        extensions: [StarterKit, FakeCellNav, Indent],
        content: '<p>A</p>',
        element: document.createElement('div')
      })
    )
  }

  it('delegates Tab to goToNextCell via editor.can() instead of inserting indent chars', () => {
    const runs: string[] = []
    const editor = createCellNavEditor(runs)
    editor.commands.setTextSelection(1)
    expect(pressTab(editor)).toBe(true)
    expect(runs).toEqual(['next:dry', 'next:real'])
    expect(editor.getText()).toBe('A')
  })

  it('delegates Shift-Tab to goToPreviousCell via editor.can() before literal outdent', () => {
    const runs: string[] = []
    const editor = createCellNavEditor(runs)
    editor.commands.setTextSelection(1)
    expect(pressTab(editor, true)).toBe(true)
    expect(runs).toEqual(['prev:dry', 'prev:real'])
    expect(editor.getText()).toBe('A')
  })

  /** A keydown on the DOM, so it passes each handler in browser order. True when consumed. */
  function keydown(editor: Editor, key: string, keyCode: number, shiftKey = false): boolean {
    const event = new KeyboardEvent('keydown', { key, keyCode, shiftKey, cancelable: true })
    editor.view.dom.dispatchEvent(event)
    return event.defaultPrevented
  }

  const tab = (editor: Editor, shiftKey = false) => keydown(editor, 'Tab', 9, shiftKey)

  it('Escape then Tab or Shift-Tab leaves the editor', () => {
    const editor = track(createEditor('<ul><li><p>a</p></li></ul>'))
    editor.commands.setTextSelection(3)
    keydown(editor, 'Escape', 27)
    expect(tab(editor)).toBe(false)

    keydown(editor, 'Escape', 27)
    keydown(editor, 'Shift', 16, true)
    expect(tab(editor, true)).toBe(false)
    expect(editor.state.doc.textContent).toBe('a')
  })

  it('a key that another keymap takes after Escape keeps the next Tab in the editor', () => {
    const editor = track(createEditor('<ul><li><p>a</p></li></ul>'))
    editor.commands.setTextSelection(4)
    keydown(editor, 'Escape', 27)
    expect(keydown(editor, 'Enter', 13)).toBe(true)
    expect(tab(editor)).toBe(true)
    expect(editor.state.doc.firstChild!.childCount).toBe(1)
  })

  it('enabled: false gates both commands and leaves Tab/Shift-Tab unclaimed', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '  Hi' }] }]
    }
    const editor = track(createEditor(doc, { enabled: false }))
    editor.commands.setTextSelection(3) // after the leading indent — outdent would strip here
    expect(editor.commands.indent()).toBe(false)
    expect(editor.commands.outdent()).toBe(false)
    // False (not a handled no-op) so a host's own Tab handling still runs.
    expect(pressTab(editor)).toBe(false)
    expect(pressTab(editor, true)).toBe(false)
    expect(editor.getText()).toBe('  Hi')
  })

  it('enabled: false leaves Tab to the list keymap after Escape', () => {
    const editor = track(
      createEditor('<ul><li><p>a</p></li><li><p>b</p></li></ul>', { enabled: false })
    )
    editor.commands.setTextSelection(8)
    keydown(editor, 'Escape', 27)
    expect(tab(editor)).toBe(true)
    expect(editor.state.doc.firstChild!.childCount).toBe(1)
  })

  it('indent prefixes each line across paragraphs', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'AA' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'BB' }] }
      ]
    }
    const editor = track(createEditor(doc))
    selectAcrossBlocks(editor, [
      { name: 'paragraph', text: 'AA' },
      { name: 'paragraph', text: 'BB' }
    ])
    expect(editor.commands.indent()).toBe(true)
    const t = editor.getText()
    expect(t).toContain('  AA')
    expect(t).toContain('  BB')
  })

  const MinimalTaskList = Node.create({
    name: 'taskList',
    group: 'block list',
    content: 'taskItem+',
    parseHTML: () => [{ tag: 'ul[data-type="taskList"]' }],
    renderHTML: () => ['ul', { 'data-type': 'taskList' }, 0]
  })
  const MinimalTaskItem = Node.create({
    name: 'taskItem',
    content: 'paragraph block*',
    defining: true,
    parseHTML: () => [{ tag: 'li[data-type="taskItem"]' }],
    renderHTML: () => ['li', { 'data-type': 'taskItem' }, 0]
  })

  it('Shift-Tab inside a taskItem nested under a listItem lifts the inner taskItem, not the outer listItem (#679)', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'orderedList',
          content: [
            {
              type: 'listItem',
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'Main numbered item' }] },
                {
                  type: 'taskList',
                  content: [
                    {
                      type: 'taskItem',
                      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Task 1' }] }]
                    },
                    {
                      type: 'taskItem',
                      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Task 2' }] }]
                    }
                  ]
                }
              ]
            }
          ]
        }
      ]
    }

    const editor = track(
      new Editor({
        extensions: [StarterKit, MinimalTaskList, MinimalTaskItem, Indent],
        content: doc,
        element: document.createElement('div')
      })
    )

    let task2Pos = 0
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === 'Task 2') task2Pos = pos
    })
    editor.commands.setTextSelection(task2Pos)

    expect(pressTab(editor, true)).toBe(true)
    const firstBlock = editor.state.doc.child(0)
    // Outer orderedList survives and the lifted taskItem becomes a sibling ordered list item.
    expect(firstBlock.type.name).toBe('orderedList')
    expect(firstBlock.childCount).toBe(2)
    expect(firstBlock.child(0).type.name).toBe('listItem')
    expect(firstBlock.child(0).child(0).textContent).toBe('Main numbered item')
    expect(firstBlock.child(0).child(1).type.name).toBe('taskList')
    expect(firstBlock.child(0).child(1).childCount).toBe(1)
    expect(firstBlock.child(1).type.name).toBe('listItem')
    expect(firstBlock.child(1).textContent).toBe('Task 2')
  })

  it('Shift-Tab inside an ordered list item nested under a taskItem lifts it into a sibling taskItem and keeps trailing siblings (#679)', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'taskList',
          content: [
            {
              type: 'taskItem',
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'Main task' }] },
                {
                  type: 'orderedList',
                  content: [
                    {
                      type: 'listItem',
                      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Step 1' }] }]
                    },
                    {
                      type: 'listItem',
                      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Step 2' }] }]
                    },
                    {
                      type: 'listItem',
                      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Step 3' }] }]
                    }
                  ]
                }
              ]
            }
          ]
        }
      ]
    }

    const editor = track(
      new Editor({
        extensions: [StarterKit, MinimalTaskList, MinimalTaskItem, Indent],
        content: doc,
        element: document.createElement('div')
      })
    )

    let step2Pos = 0
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === 'Step 2') step2Pos = pos
    })
    editor.commands.setTextSelection(step2Pos)

    expect(pressTab(editor, true)).toBe(true)
    const taskList = editor.state.doc.child(0)
    expect(taskList.type.name).toBe('taskList')
    expect(taskList.childCount).toBe(2)
    expect(taskList.child(0).child(0).textContent).toBe('Main task')
    expect(taskList.child(0).child(1).childCount).toBe(1)
    expect(taskList.child(0).child(1).child(0).textContent).toBe('Step 1')
    expect(taskList.child(1).type.name).toBe('taskItem')
    expect(taskList.child(1).child(0).textContent).toBe('Step 2')
    expect(taskList.child(1).child(1).type.name).toBe('orderedList')
    expect(taskList.child(1).child(1).child(0).textContent).toBe('Step 3')
  })

  it('Tab inside a taskItem nested under a listItem sinks the inner taskItem, not the outer listItem (#679)', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'orderedList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Outer 1' }] }]
            },
            {
              type: 'listItem',
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'Outer 2' }] },
                {
                  type: 'taskList',
                  content: [
                    {
                      type: 'taskItem',
                      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Task 1' }] }]
                    },
                    {
                      type: 'taskItem',
                      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Task 2' }] }]
                    }
                  ]
                }
              ]
            }
          ]
        }
      ]
    }

    const editor = track(
      new Editor({
        extensions: [StarterKit, MinimalTaskList, MinimalTaskItem, Indent],
        content: doc,
        element: document.createElement('div')
      })
    )

    let task2Pos = 0
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === 'Task 2') task2Pos = pos
    })
    editor.commands.setTextSelection(task2Pos)

    expect(pressTab(editor)).toBe(true)
    const orderedList = editor.state.doc.child(0)
    // Both top-level orderedList items must stay at depth 1 (Outer 2 was NOT sunk into Outer 1).
    expect(orderedList.childCount).toBe(2)
    // Task 2 was sunk into a nested taskList inside Task 1.
    const outer2TaskList = orderedList.child(1).child(1)
    expect(outer2TaskList.type.name).toBe('taskList')
    const task1 = outer2TaskList.child(0)
    expect(task1.child(1).type.name).toBe('taskList')
    expect(task1.child(1).child(0).textContent).toBe('Task 2')
  })

  /** Lists only as strict as each case needs, so the real command can refuse. */
  const taskNodes = (itemContent: string) => [
    Node.create({
      name: 'taskList',
      group: 'block list',
      content: 'taskItem+',
      renderHTML: () => ['ul', 0]
    }),
    Node.create({ name: 'taskItem', content: itemContent, renderHTML: () => ['li', 0] })
  ]
  const Box = Node.create({
    name: 'box',
    group: 'block',
    content: '(paragraph | bulletList)+',
    renderHTML: () => ['div', 0]
  })

  const para = (text: string): JSONContent => ({
    type: 'paragraph',
    content: [{ type: 'text', text }]
  })
  const node = (type: string, ...content: JSONContent[]): JSONContent => ({ type, content })
  const ul = (...items: JSONContent[]) => node('bulletList', ...items)
  const li = (...content: JSONContent[]) => node('listItem', ...content)
  const tl = (...items: JSONContent[]) => node('taskList', ...items)
  const task = (...content: JSONContent[]) => node('taskItem', ...content)
  const quote = node('blockquote', para('q'))
  const fence = node('codeBlock', { type: 'text', text: 'c' })

  /** `[from, to]` are the texts where the selection starts and ends. */
  function listEditor(content: JSONContent[], [from, to = from]: string[], itemContent: string) {
    const editor = track(
      new Editor({
        extensions: [StarterKit, ...taskNodes(itemContent), Box, Indent],
        content: { type: 'doc', content },
        element: document.createElement('div')
      })
    )
    const at: Record<string, number> = {}
    editor.state.doc.descendants((child, pos) => {
      if (child.isText) at[child.text!] = pos
    })
    editor.commands.setTextSelection({ from: at[from], to: at[to] + 1 })
    return editor
  }

  type Case = [
    name: string,
    command: 'indentListItems' | 'outdentListItems',
    content: JSONContent[],
    selected: string[],
    moves: boolean,
    itemContent?: string
  ]
  const abc = [ul(li(para('a')), li(para('b')), li(para('c')))]
  const nested = ul(li(para('b')), li(para('c')))

  it.each<Case>([
    ['sinks the second item', 'indentListItems', abc, ['b'], true],
    ['cannot sink the first item', 'indentListItems', abc, ['a'], false],
    ['cannot sink a run from the first item', 'indentListItems', abc, ['a', 'c'], false],
    [
      'sinks one run when a later run cannot move',
      'indentListItems',
      [ul(li(para('c')), li(para('a'))), ul(li(para('b')))],
      ['a', 'b'],
      true
    ],
    [
      'cannot sink into an item that holds no list',
      'indentListItems',
      [tl(task(para('a')), task(para('b')))],
      ['b'],
      false,
      'paragraph+'
    ],
    ['lifts a top item', 'outdentListItems', abc, ['b'], true],
    ['lifts all top items', 'outdentListItems', abc, ['a', 'c'], true],
    ['lifts a nested item', 'outdentListItems', [ul(li(para('a'), nested))], ['b'], true],
    [
      'cannot lift past a quote that would start the outer item',
      'outdentListItems',
      [ul(li(para('a'), nested, quote))],
      ['b'],
      false
    ],
    [
      'lifts the items of a box that hold lines only',
      'outdentListItems',
      [node('box', ul(li(para('a')), li(para('b'), fence)))],
      ['a'],
      true
    ],
    [
      'lifts a task out of a bullet',
      'outdentListItems',
      [ul(li(para('a'), tl(task(para('b')))))],
      ['b'],
      true,
      'paragraph block*'
    ],
    [
      'cannot lift a task that starts with a quote into a bullet',
      'outdentListItems',
      [ul(li(para('a'), tl(task(quote, para('b')))))],
      ['b'],
      false,
      'block+'
    ]
  ])('can() agrees with the command: %s', (_name, command, content, selected, moves, schema) => {
    const editor = listEditor(content, selected, schema ?? 'paragraph block*')
    const before = editor.getJSON()
    expect(editor.can()[command]()).toBe(moves)
    expect(editor.commands[command]()).toBe(moves)
    expect(JSON.stringify(editor.getJSON()) !== JSON.stringify(before)).toBe(moves)
  })

  // `can()` asks about one item for each run, so it says yes here, as upstream `can()` does.
  it('moves nothing when a box refuses the code block of a later item', () => {
    const content = [node('box', ul(li(para('a')), li(para('b'), fence), li(para('d'))))]
    const editor = listEditor(content, ['a', 'b'], 'paragraph block*')
    const before = editor.getJSON()
    expect(editor.commands.outdentListItems()).toBe(false)
    expect(editor.getJSON()).toEqual(before)
  })

  it('gives the move to a command that already changed the transaction, also under can()', () => {
    const editor = listEditor(abc, ['b'], 'paragraph block*')
    let moved: boolean | undefined
    editor
      .can()
      .chain()
      .command(({ tr }) => {
        tr.setSelection(tr.selection)
        return true
      })
      .outdentListItems()
      .command(({ tr }) => {
        moved = tr.docChanged
        return true
      })
      .run()
    expect(moved).toBe(true)
  })

  it.each(['indentListItems', 'outdentListItems'] as const)(
    'can() answers %s without the move',
    (command) => {
      const editor = listEditor(abc, ['b'], 'paragraph block*')
      let steps: number | undefined
      const can = editor
        .can()
        .chain()
        [command]()
        .command(({ tr }) => {
          steps = tr.steps.length
          return true
        })
        .run()
      expect(can).toBe(true)
      expect(steps).toBe(0)
    }
  )
})
