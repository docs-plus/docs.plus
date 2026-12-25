/// <reference types="cypress" />

// Issue #251. realType, because the Suggestion plugin reads the real beforeinput path.

type PadNode = {
  type: { name: string }
  attrs: Record<string, unknown>
  isTextblock: boolean
  content: { size: number }
  textContent: string
}

type PadEditor = {
  state: {
    selection: { from: number; $from: { parent: PadNode } }
    doc: {
      descendants(fn: (node: PadNode, pos: number) => boolean | void): void
      childCount: number
    }
  }
  view: {
    hasFocus(): boolean
    posAtDOM(node: Node, offset: number): number
  }
  commands: {
    setContent(html: string): boolean
    focus(pos?: number): boolean
    setTextSelection(pos: number): boolean
  }
}

type PlaygroundWindow = {
  _editor: PadEditor
  _store: {
    getState(): { setWorkspaceSettings(partial: Record<string, unknown>): void }
  }
}

const MOD = Cypress.platform === 'darwin' ? 'Meta' : 'Control'
const EDITOR = '.docy_editor > .tiptap.ProseMirror'
const MENU = '[data-testid="slash-menu"]'
const OPTION = '[data-testid="slash-menu-option"]'
const OPTION_LABEL = '[data-testid="slash-menu-option-label"]'

const withWindow = (fn: (win: PlaygroundWindow) => void) =>
  cy.window().then((win) => fn(win as unknown as PlaygroundWindow))

const withEditor = (fn: (editor: PadEditor) => void) => withWindow((win) => fn(win._editor))

/** Replace the pad and put the caret in the first empty block of that type after Title. */
const startIn = (html: string, blockType = 'paragraph') => {
  let target = -1
  withEditor((editor) => {
    editor.commands.setContent(html)
    editor.state.doc.descendants((node, pos) => {
      if (target >= 0) return false
      if (pos > 0 && node.isTextblock && node.type.name === blockType && !node.content.size) {
        target = pos + 1
      }
    })
    expect(target, `empty ${blockType}`).to.be.greaterThan(0)
  })
  // A DOM focus can put the caret at the Title start, so place it after the focus.
  cy.get(EDITOR).focus()
  cy.get(EDITOR).should('have.focus')
  withEditor((editor) => {
    editor.commands.focus(target)
  })
  // realType types at the DOM caret, so wait until that caret, not only PM state, is in place.
  cy.window().should((win) => {
    const view = (win as unknown as PlaygroundWindow)._editor.view
    const sel = win.getSelection()
    expect(view.hasFocus(), 'editor focus').to.eq(true)
    expect(sel?.anchorNode, 'DOM caret').to.exist
    expect(view.posAtDOM(sel!.anchorNode!, sel!.anchorOffset), 'DOM caret pos').to.eq(target)
  })
}

const caretBlock = (fn: (block: PadNode) => void) =>
  withEditor((editor) => fn(editor.state.selection.$from.parent))

describe('Slash menu (desktop)', () => {
  beforeEach(() => {
    cy.viewport(1280, 800)
    cy.visitEditor({ docName: `slash-menu-${Date.now()}`, persist: true })
  })

  it('opens on an empty line and keeps focus in the editor', () => {
    startIn('<h1>Doc</h1><p></p>')
    cy.get(EDITOR).realType('/')
    cy.get('[data-testid="slash-menu-popup"]').should('be.visible')
    cy.get(OPTION).first().should('have.attr', 'aria-selected', 'true')
    cy.get(OPTION).first().find(OPTION_LABEL).should('have.text', 'Heading 1')
    cy.get(EDITOR)
      .should('have.focus')
      .and('have.attr', 'aria-activedescendant', 'slash-menu-option-heading1')
      .and('have.attr', 'aria-controls', 'slash-menu-listbox')
  })

  it('stays text after other text, in a path, and in a URL', () => {
    startIn('<h1>Doc</h1><p></p>')
    cy.get(EDITOR).realType('a/b ')
    cy.get(MENU).should('not.exist')
    cy.get(EDITOR).realType('https://docs.plus/x')
    cy.get(MENU).should('not.exist')
    caretBlock((block) => expect(block.textContent).to.eq('a/b https://docs.plus/x'))
  })

  it('never opens on Title', () => {
    startIn('<h1>Doc</h1><p></p>')
    withEditor((editor) => {
      editor.commands.setContent('<h1></h1><p>body</p>')
      editor.commands.setTextSelection(1)
    })
    cy.get(EDITOR).focus()
    cy.get(EDITOR).realType('/')
    cy.get(MENU).should('not.exist')
  })

  it('filters with /h3, and Enter makes a Heading 3 with the caret inside', () => {
    startIn('<h1>Doc</h1><p></p>')
    cy.get(EDITOR).realType('/h3')
    cy.get(OPTION).should('have.length', 1).find(OPTION_LABEL).should('have.text', 'Heading 3')
    cy.realPress('Enter')
    cy.get(MENU).should('not.exist')
    cy.get(EDITOR).realType('Deep')
    caretBlock((block) => {
      expect(block.type.name).to.eq('heading')
      expect(block.attrs.level).to.eq(3)
      expect(block.textContent).to.eq('Deep')
    })
  })

  it('Escape closes and leaves the typed text', () => {
    startIn('<h1>Doc</h1><p></p>')
    cy.get(EDITOR).realType('/h3')
    cy.get(MENU).should('be.visible')
    cy.realPress('Escape')
    cy.get(MENU).should('not.exist')
    caretBlock((block) => {
      expect(block.type.name).to.eq('paragraph')
      expect(block.textContent).to.eq('/h3')
    })
  })

  it('arrow keys and Enter drive the list, not the caret, inside a heading', () => {
    startIn('<h1>Doc</h1><h2></h2><p>after</p>', 'heading')
    withEditor((editor) => cy.wrap(editor.state.doc.childCount).as('blocks'))
    cy.get(EDITOR).realType('/')
    cy.get('[data-slash-item="heading2"]').should('not.exist')
    cy.get('[data-slash-item="blockquote"]').should('not.exist')
    // Turn into: Normal text, Subtitle, Heading 1, Heading 3.
    cy.realPress('ArrowDown')
    cy.realPress('ArrowDown')
    cy.realPress('ArrowDown')
    cy.get(`${OPTION}[aria-selected="true"]`).find(OPTION_LABEL).should('have.text', 'Heading 3')
    cy.get(EDITOR).should('have.attr', 'aria-activedescendant', 'slash-menu-option-heading3')
    cy.realPress('Enter')
    caretBlock((block) => {
      expect(block.attrs.level).to.eq(3)
      expect(block.textContent).to.eq('')
    })
    cy.get('@blocks').then((blocks) =>
      withEditor((editor) => expect(editor.state.doc.childCount).to.eq(blocks))
    )
  })

  it('Heading 1 starts a new Section in the TOC', () => {
    startIn('<h1>Doc</h1><p></p>')
    cy.get(EDITOR).realType('/heading1')
    cy.get(OPTION).should('have.length', 1)
    cy.realPress('Enter')
    cy.get(EDITOR).realType('Fresh Section')
    cy.get(`${EDITOR} > h1`).contains('Fresh Section')
    cy.get('.toc__list').should('contain', 'Fresh Section')
  })

  it('Media opens the toolbar Insert media panel', () => {
    startIn('<h1>Doc</h1><p></p>')
    cy.get(EDITOR).realType('/video')
    cy.get(OPTION).should('have.length', 1).first().find(OPTION_LABEL).should('have.text', 'Media')
    cy.realPress('Enter')
    cy.get(MENU).should('not.exist')
    cy.get(EDITOR).should('not.contain', '/video')
    cy.get('[role="dialog"] [role="tabpanel"]').should('be.visible')
    caretBlock((block) => expect(block.textContent).to.eq(''))
  })

  it('Link opens hyperlink create with heading suggestions', () => {
    startIn('<h1>Doc</h1><h2>Target Heading</h2><p></p>')
    cy.get(EDITOR).realType('/link')
    cy.get(OPTION).first().find(OPTION_LABEL).should('have.text', 'Link')
    cy.realPress('Enter')
    cy.get('[data-testid="hyperlink-create-popover"]').should('be.visible')
    cy.get('[data-testid="hyperlink-suggestion-row"][data-suggestion-kind="heading"]').should(
      'contain',
      'Target Heading'
    )
  })

  it('turns a non-empty paragraph into a heading mid-line without losing text', () => {
    startIn('<h1>Doc</h1><p></p>')
    cy.get(EDITOR).realType('Quarterly Plan /h2')
    cy.get(OPTION).first().find(OPTION_LABEL).should('have.text', 'Heading 2')
    cy.realPress('Enter')
    cy.get(MENU).should('not.exist')
    caretBlock((block) => {
      expect(block.type.name).to.eq('heading')
      expect(block.attrs.level).to.eq(2)
      expect(block.textContent).to.eq('Quarterly Plan')
    })
  })

  it('applies forward-only highlight & text color, exits combined marks via Escape, and leaves earlier text + space plain', () => {
    startIn('<h1>Doc</h1><p></p>')

    // Forward-only Highlight: `"Prefix "` stays plain (space outside <mark>)
    cy.get(EDITOR).realType('Prefix /redbg')
    cy.get(OPTION).first().find(OPTION_LABEL).should('have.text', 'Red highlight')
    cy.realPress('Enter')
    cy.get(EDITOR).realType('alert')
    cy.get(`${EDITOR} mark[data-color="red"]`).should('have.text', 'alert')
    caretBlock((block) => expect(block.textContent).to.eq('Prefix alert'))

    // Escape exits highlight cleanly
    cy.realPress('Escape')
    cy.get(EDITOR).realType(' Status: /blue')
    cy.get(OPTION).first().find(OPTION_LABEL).should('have.text', 'Blue text')
    cy.realPress('Enter')
    cy.get(EDITOR).realType('live')
    cy.get(`${EDITOR} [data-text-color="blue"]`).should('have.text', 'live')

    // Combined Text Color + Highlight on same text, then ONE Escape exits BOTH
    cy.get(EDITOR).realType(' /yellowbg')
    cy.get(OPTION).first().find(OPTION_LABEL).should('have.text', 'Yellow highlight')
    cy.realPress('Enter')
    cy.get(EDITOR).realType('both')
    cy.get(`${EDITOR} mark[data-color="yellow"]`).should('have.text', 'both')
    cy.realPress('Escape')
    cy.get(EDITOR).realType(' plain')
    cy.get(`${EDITOR} mark[data-color="yellow"]`).should('have.text', 'both')
    cy.get(`${EDITOR} [data-text-color="blue"]`).should('not.contain', 'plain')
    caretBlock((block) => expect(block.textContent).to.eq('Prefix alert Status: live both plain'))

    // Chained `/redbg` -> `/blue` before typing text keeps BOTH marks; Escape then `/today` never resurrects highlight
    cy.realPress('Enter')
    cy.get(EDITOR).realType('Chain /redbg')
    cy.realPress('Enter')
    cy.get(EDITOR).realType('/blue')
    cy.realPress('Enter')
    cy.get(EDITOR).realType('combo')
    cy.get(`${EDITOR} [data-text-color="blue"] mark[data-color="red"]`).should('have.text', 'combo')
    cy.realPress('Escape')
    cy.get(EDITOR).realType(' /today')
    cy.realPress('Enter')
    cy.get(`${EDITOR} [data-text-color="blue"] mark[data-color="red"]`).should('have.text', 'combo')
  })

  it('exits non-last paragraph on 1st ArrowRight without jumping lines, walks inside spans, and exits at offset 0 via ArrowLeft', () => {
    startIn('<h1>Doc</h1><p></p><p>Next line</p>')
    cy.get(EDITOR).realType('/redbg')
    cy.realPress('Enter')
    cy.get(EDITOR).realType('hello')

    // Walking inside `[hel|lo]` must NOT prematurely exit highlight
    cy.realPress('ArrowLeft')
    cy.realPress('ArrowLeft')
    cy.realPress('ArrowRight')
    cy.get(EDITOR).realType('X')
    cy.get(`${EDITOR} mark[data-color="red"]`).should('have.text', 'hellXo')

    // Move to end of non-last paragraph: 1st ArrowRight exits highlight in-place (stays on line 1!)
    cy.realPress('ArrowRight')
    cy.realPress('ArrowRight')
    cy.get(EDITOR).realType(' tail')
    cy.get(`${EDITOR} mark[data-color="red"]`).should('have.text', 'hellXo')
    caretBlock((block) => expect(block.textContent).to.eq('hellXo tail'))

    // 2nd ArrowRight at end of plain line moves down to Next line
    cy.realPress('ArrowRight')
    caretBlock((block) => expect(block.textContent).to.eq('Next line'))

    // ArrowLeft at offset 0 of a highlighted line exits before the mark so plain text can be typed in front
    startIn('<h1>Doc</h1><p>Above</p><p></p>')
    cy.get(EDITOR).realType('/redbg')
    cy.realPress('Enter')
    cy.get(EDITOR).realType('alert')
    withEditor((editor) => {
      let target = -1
      editor.state.doc.descendants((node, pos) => {
        if (target < 0 && node.isTextblock && node.textContent === 'alert') target = pos + 1
      })
      editor.commands.focus(target)
    })
    cy.realPress('ArrowLeft')
    cy.get(EDITOR).realType('Note: ')
    cy.get(`${EDITOR} mark[data-color="red"]`).should('have.text', 'alert')
    caretBlock((block) => expect(block.textContent).to.eq('Note: alert'))
  })

  it('exits Inline code, Superscript, and Subscript cleanly via ArrowRight / Escape and never leaks marks across Enter', () => {
    startIn('<h1>Doc</h1><p></p>')

    // Inline code + ArrowRight
    cy.get(EDITOR).realType('/inline')
    cy.get(OPTION).first().find(OPTION_LABEL).should('have.text', 'Inline code')
    cy.realPress('Enter')
    cy.get(EDITOR).realType('bun test')
    cy.realPress('ArrowRight')
    cy.get(EDITOR).realType(' locally')
    cy.get(`${EDITOR} code`).should('have.text', 'bun test')
    caretBlock((block) => expect(block.textContent).to.eq('bun test locally'))

    // Enter starts a fresh plain line; Superscript + ArrowRight
    cy.realPress('Enter')
    cy.get(EDITOR).realType('x /sup')
    cy.get(OPTION).first().find(OPTION_LABEL).should('have.text', 'Superscript')
    cy.realPress('Enter')
    cy.get(EDITOR).realType('2')
    cy.realPress('ArrowRight')
    cy.get(EDITOR).realType(' + 1')
    cy.get(`${EDITOR} sup`).should('have.text', '2')
    caretBlock((block) => expect(block.textContent).to.eq('x 2 + 1'))

    // Subscript + Escape
    cy.realPress('Enter')
    cy.get(EDITOR).realType('H /sub')
    cy.get(OPTION).first().find(OPTION_LABEL).should('have.text', 'Subscript')
    cy.realPress('Enter')
    cy.get(EDITOR).realType('2')
    cy.realPress('Escape')
    cy.get(EDITOR).realType('O')
    cy.get(`${EDITOR} sub`).should('have.text', '2')
    caretBlock((block) => expect(block.textContent).to.eq('H 2O'))

    // Enter at end of a highlighted line starts the next line completely plain (zero leaked mark)
    cy.realPress('Enter')
    cy.get(EDITOR).realType('/redbg')
    cy.realPress('Enter')
    cy.get(EDITOR).realType('line1')
    cy.realPress('Enter')
    cy.get(EDITOR).realType('line2')
    cy.get(`${EDITOR} mark[data-color="red"]`).should('have.text', 'line1')
    caretBlock((block) => expect(block.textContent).to.eq('line2'))
  })

  it('pins Stop highlighting at #1 inside a highlight, respects Escape precedence, and /exit leaves the mark cleanly', () => {
    startIn('<h1>Doc</h1><p></p>')
    cy.get(EDITOR).realType('/redbg')
    cy.realPress('Enter')
    cy.get(EDITOR).realType('alert /')
    cy.get(MENU).should('be.visible')
    cy.get(OPTION).first().find(OPTION_LABEL).should('have.text', 'Stop highlighting')

    // 1st Escape closes Slash menu ONLY (highlight stays active!)
    cy.realPress('Escape')
    cy.get(MENU).should('not.exist')
    cy.realPress('Backspace')
    cy.get(EDITOR).realType('still')
    cy.get(`${EDITOR} mark[data-color="red"]`).should('contain', 'still')

    // 2nd Escape (with no menu open) exits the highlight
    cy.realPress('Escape')
    cy.get(EDITOR).realType(' out')
    cy.get(`${EDITOR} mark[data-color="red"]`).should('not.contain', 'out')

    // `/exit` inside a highlight picks Stop highlighting cleanly
    cy.get(EDITOR).realType(' /yellowbg')
    cy.realPress('Enter')
    cy.get(EDITOR).realType('warn /exit')
    cy.get(OPTION).first().find(OPTION_LABEL).should('have.text', 'Stop highlighting')
    cy.realPress('Enter')
    cy.get(EDITOR).realType('done')
    cy.get(`${EDITOR} mark[data-color="yellow"]`).should('have.text', 'warn ')
    caretBlock((block) => expect(block.textContent).to.eq('alert still out warn done'))
  })

  it('ClearFormatting strips all bounded inline marks while preserving hyperlinks and Heading block style', () => {
    startIn('<h1>Doc</h1><p></p>')
    withEditor((editor) => {
      editor.commands.setContent(
        '<h1>Doc</h1><h2><a href="https://docs.plus">docs</a> <mark data-color="yellow"><span data-text-color="red"><code>x</code></span></mark><sup>2</sup><sub>i</sub></h2>'
      )
      let start = -1
      let end = -1
      editor.state.doc.descendants((node, pos) => {
        if (start < 0 && node.type.name === 'heading' && node.attrs.level === 2) {
          start = pos + 1
          end = pos + 1 + node.content.size
        }
      })
      editor.commands.focus()
      editor.commands.setTextSelection(start)
      expect(end).to.be.greaterThan(start)
    })
    cy.get(EDITOR).find('h2').should('exist')
    cy.get(EDITOR).focus().should('have.focus')
    cy.realPress([MOD, 'a'])
    cy.realPress([MOD, '\\'])
    cy.get(`${EDITOR} mark`).should('not.exist')
    cy.get(`${EDITOR} [data-text-color]`).should('not.exist')
    cy.get(`${EDITOR} code`).should('not.exist')
    cy.get(`${EDITOR} sup`).should('not.exist')
    cy.get(`${EDITOR} sub`).should('not.exist')
    cy.get(`${EDITOR} h2 a[href="https://docs.plus"]`).should('have.text', 'docs')
  })

  it('restores /query text in a single undo step', () => {
    startIn('<h1>Doc</h1><p></p>')
    cy.get(EDITOR).realType('/h3')
    cy.realPress('Enter')
    caretBlock((block) => expect(block.type.name).to.eq('heading'))
    cy.realPress([MOD, 'z'])
    caretBlock((block) => {
      expect(block.type.name).to.eq('paragraph')
      expect(block.textContent).to.eq('/h3')
    })
  })

  it('opens Text color from its row, moves through the swatches, and goes back', () => {
    startIn('<h1>Doc</h1><p></p>')
    cy.get(EDITOR).realType('/')
    cy.get('[data-testid="slash-menu-footer"]').should('contain', 'Type to filter')
    cy.get('[data-slash-item="textColorMenu"]').click()
    cy.get('[data-testid="slash-menu-back"]').should('be.visible')
    cy.get(OPTION).should('have.length', 9)

    // ← on the first swatch goes back, and → opens the grid again.
    cy.realPress('ArrowLeft')
    cy.get(`${OPTION}[aria-selected="true"]`).find(OPTION_LABEL).should('have.text', 'Text color')
    cy.realPress('ArrowRight')
    cy.realPress('ArrowRight')
    cy.realPress('ArrowRight')
    cy.get(EDITOR).should('have.attr', 'aria-activedescendant', 'slash-menu-option-textColor-red')
    cy.realPress('Enter')
    cy.get(MENU).should('not.exist')
    cy.get(EDITOR).realType('warm')
    cy.get(`${EDITOR} [data-text-color="red"]`).should('have.text', 'warm')
  })

  it('selects a typed match with Tab, and bolds the matched letters', () => {
    startIn('<h1>Doc</h1><p></p>')
    cy.get(EDITOR).realType('/tas')
    cy.get(OPTION).first().find(`${OPTION_LABEL} .font-bold`).should('have.text', 'Tas')
    cy.realPress('Tab')
    cy.get(MENU).should('not.exist')
    caretBlock((block) => expect(block.textContent).to.eq(''))
    cy.get(`${EDITOR} ul[data-type="taskList"]`).should('exist')
  })

  it('shows a blocked command disabled, and No results leaves Enter alone', () => {
    startIn('<h1>Doc</h1><p></p>')
    cy.get(EDITOR).realType('/addrow')
    cy.get(OPTION).first().should('have.attr', 'aria-disabled', 'true')
    cy.get(OPTION).first().should('contain', 'Not in a table')
    cy.get('[data-testid="slash-menu-footer"]').should('not.exist')
    cy.realPress('Escape')

    cy.realPress('Enter')
    cy.get(EDITOR).realType('/xyz')
    cy.get(MENU).should('contain', 'No results for "xyz"')
    cy.realPress('Enter')
    caretBlock((block) => expect(block.textContent).to.eq(''))
    cy.get(EDITOR).should('contain', '/xyz')
  })

  it('does not open under the Editing lock', () => {
    startIn('<h1>Doc</h1><p></p>')
    withWindow((win) => win._store.getState().setWorkspaceSettings({ authorizedScope: 'readonly' }))
    cy.get(EDITOR).realType('/')
    cy.get(MENU).should('not.exist')
    caretBlock((block) => expect(block.textContent).to.eq('/'))
  })
})
