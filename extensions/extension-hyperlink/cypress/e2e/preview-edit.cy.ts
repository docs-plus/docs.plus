/// <reference types="cypress" />

const PREVIEW = '.hyperlink-preview-popover'
const EDIT = '.hyperlink-edit-popover'
const TEXT_INPUT = `${EDIT} .text-wrapper input`
const URL_INPUT = `${EDIT} .href-wrapper input`
const APPLY = `${EDIT} .apply-button`
const BACK = `${EDIT} .back-button`

const DOC_WITH_LINK = '<p>Visit <a href="https://example.com">Example</a> for more info.</p>'

describe('previewHyperlinkPopover + editHyperlinkPopover — prebuilt preview / edit flow', () => {
  beforeEach(() => {
    cy.visitPlayground()
    cy.setEditorContent(DOC_WITH_LINK)
  })

  describe('preview popover', () => {
    it('opens on click with the href, copy, edit, and remove buttons', () => {
      cy.get('#editor a').click()
      cy.get(PREVIEW)
        .should('be.visible')
        .within(() => {
          cy.get('a').invoke('attr', 'href').should('eq', 'https://example.com')
          cy.get('button.copy').should('exist')
          cy.get('button.edit').should('exist')
          cy.get('button.remove').should('exist')
        })
    })

    // ProseMirror skips our click handler when the click is already prevented. With this host
    // handler the pinned prosemirror-view does so too, as 1.45.0 and later do for every click.
    it('opens on click when a host click handler runs first (#980)', () => {
      cy.getEditor().then((editor) => {
        editor.setOptions({ editorProps: { handleDOMEvents: { click: () => false } } })
      })
      cy.get('#editor a').click()
      cy.get(PREVIEW).should('be.visible')
    })

    it('does not leak the host page origin into the displayed href (relative-href regression)', () => {
      // Direct parse of `<a href="google.com">` bypasses write-side
      // normalization the way pasted HTML would. The preview must show the
      // stored attribute, never the `http://<origin>/google.com` that the
      // `link.href` DOM property resolves it to.
      cy.setEditorContent('<p>Broken <a href="google.com">link</a>.</p>')
      cy.get('#editor a').click()
      cy.get(PREVIEW).find('a').invoke('attr', 'href').should('eq', 'google.com')
    })

    it('does not open the link in a new tab on click (a-tag is intercepted)', () => {
      const win = cy.stub().as('windowOpen')
      cy.on('window:before:load', (w) => {
        w.open = win as typeof w.open
      })
      cy.get('#editor a').click()
      cy.get(PREVIEW).should('be.visible')
      cy.get('@windowOpen').should('not.have.been.called')
    })

    it('removes the link when Remove is clicked', () => {
      cy.get('#editor a').click()
      cy.get(`${PREVIEW} .remove`).click()
      cy.get('#editor a').should('not.exist')
      cy.get(PREVIEW).should('not.exist')
    })

    it('dismisses on outside click', () => {
      cy.get('#editor a').click()
      cy.get(PREVIEW).should('be.visible')
      cy.get('body').click('topLeft')
      cy.get(PREVIEW).should('not.exist')
    })

    it('dismisses on Escape when focus is inside the preview', () => {
      // The Escape handler is attached to the floating-popover element, so focus
      // must live inside that element for the key to reach the listener. The
      // create popover behaves the same way, where the input is auto-focused.
      cy.get('#editor a').click()
      cy.get(PREVIEW).should('be.visible')
      cy.get(`${PREVIEW} .edit`).focus()
      cy.focused().realPress('Escape')
      cy.get(PREVIEW).should('not.exist')
    })

    it('Tab reaches a control that renders after open, skips unfocusable ones, and wraps', () => {
      cy.get('#editor a').click()
      cy.get(PREVIEW).should('be.visible')
      // These buttons stand in for controls that render after open. Tab must
      // skip the disabled one and the tabindex="-1" one.
      cy.get(PREVIEW).then(($preview) => {
        const doc = $preview[0].ownerDocument
        const button = (className: string): HTMLButtonElement => {
          const el = doc.createElement('button')
          el.className = className
          el.textContent = className
          return el
        }
        const disabled = button('late-disabled')
        disabled.disabled = true
        const skipped = button('late-skipped')
        skipped.tabIndex = -1
        $preview[0].append(disabled, skipped, button('late-control'))
      })
      cy.get(`${PREVIEW} .remove`).focus()
      cy.focused().realPress('Tab')
      cy.focused().should('have.class', 'late-control')
      cy.focused().realPress('Tab')
      cy.focused().should('match', `${PREVIEW} > a`)
      cy.focused().realPress(['Shift', 'Tab'])
      cy.focused().should('have.class', 'late-control')
    })
  })

  describe('edit popover', () => {
    beforeEach(() => {
      cy.get('#editor a').click()
      cy.get(`${PREVIEW} .edit`).click()
      cy.get(EDIT).should('be.visible')
    })

    it('prefills with the current text and href', () => {
      cy.get(TEXT_INPUT).should('have.value', 'Example')
      cy.get(URL_INPUT).invoke('val').should('contain', 'example.com')
    })

    it('keeps the link when it renames text that is an address', () => {
      // Autolink drops a mark whose text stops looking like a URL; the edit must not trigger it.
      cy.setEditorContent('<p>Visit <a href="https://example.com">example.com</a> now.</p>')
      cy.get('#editor a').click()
      cy.get(`${PREVIEW} .edit`).click()
      cy.get(TEXT_INPUT).clear().type('our site')
      cy.get(APPLY).click()
      cy.get(EDIT).should('not.exist')
      cy.get('#editor a').should('have.attr', 'href', 'https://example.com')
      cy.get('#editor a').should('contain.text', 'our site')
    })

    it('updates href and text on Apply', () => {
      cy.get(TEXT_INPUT).clear().type('New Label')
      cy.get(URL_INPUT).clear().type('https://new.example.com')
      cy.get(APPLY).click()
      cy.get(EDIT).should('not.exist')
      cy.get('#editor a').should('have.attr', 'href', 'https://new.example.com')
      cy.get('#editor a').should('contain.text', 'New Label')
    })

    it('shows a validation error when the URL is invalid', () => {
      cy.get(URL_INPUT).clear().type('not a url')
      cy.get(APPLY).click()
      cy.get(EDIT).should('be.visible')
      cy.get(`${EDIT} .href-wrapper`).should('have.class', 'error')
      cy.get('#editor a').should('have.attr', 'href', 'https://example.com')
    })

    it('shows a validation error when the text is empty', () => {
      cy.get(TEXT_INPUT).clear()
      cy.get(APPLY).click()
      cy.get(EDIT).should('be.visible')
      cy.get(`${EDIT} .text-wrapper`).should('have.class', 'error')
    })

    it('returns to the preview popover on Back', () => {
      cy.get(BACK).click()
      cy.get(EDIT).should('not.exist')
      cy.get(PREVIEW).should('be.visible')
    })
  })

  describe('multi-link flows', () => {
    it('Back shows the preview of the link whose edit was opened last (stash integrity)', () => {
      cy.setEditorContent(
        '<p><a href="https://alpha.example">Alpha</a> and <a href="https://beta.example">Beta</a>.</p>'
      )
      // Enter A's edit, then click link B mid-edit — the click replaces the
      // edit popover with B's preview, which must also replace the stash.
      cy.get('#editor a').eq(0).click()
      cy.get(`${PREVIEW} .edit`).click()
      cy.get(EDIT).should('be.visible')
      cy.get('#editor a').eq(1).click()
      cy.get(PREVIEW).should('be.visible')
      cy.get(`${PREVIEW} .edit`).click()
      cy.get(EDIT).should('be.visible')
      cy.get(BACK).click()
      cy.get(PREVIEW).find('a').invoke('attr', 'href').should('eq', 'https://beta.example')
    })

    it('editing the second of two byte-identical links leaves the first unchanged', () => {
      cy.setEditorContent(
        '<p><a href="https://example.com">same</a> and <a href="https://example.com">same</a>.</p>'
      )
      cy.get('#editor a').eq(1).click()
      cy.get(`${PREVIEW} .edit`).click()
      cy.get(TEXT_INPUT).clear().type('changed')
      cy.get(URL_INPUT).clear().type('https://changed.example')
      cy.get(APPLY).click()
      cy.get(EDIT).should('not.exist')
      cy.get('#editor a').should('have.length', 2)
      cy.get('#editor a')
        .eq(0)
        .should('have.attr', 'href', 'https://example.com')
        .and('contain.text', 'same')
      cy.get('#editor a')
        .eq(1)
        .should('have.attr', 'href', 'https://changed.example')
        .and('contain.text', 'changed')
    })
  })

  describe('co-located marks', () => {
    it('preserves bold inside the link when only the URL changes', () => {
      // Pins the in-place mark swap in editHyperlink: an unchanged text
      // field must not rebuild the text node and drop sibling marks.
      cy.setEditorContent('<p><a href="https://x.com"><strong>bold</strong></a></p>')
      cy.get('#editor a').click()
      cy.get(`${PREVIEW} .edit`).click()
      cy.get(EDIT).should('be.visible')
      cy.get(URL_INPUT).clear().type('https://changed.example')
      cy.get(APPLY).click()
      cy.get(EDIT).should('not.exist')
      cy.get('#editor a strong').should('exist')
      cy.get('#editor a').should('have.attr', 'href', 'https://changed.example')
    })
  })

  describe('DOM contract', () => {
    it('preview popover uses documented class names', () => {
      cy.get('#editor a').click()
      cy.get(PREVIEW).within(() => {
        cy.get('a').should('exist')
        cy.get('.copy').should('exist')
        cy.get('.edit').should('exist')
        cy.get('.remove').should('exist')
      })
    })

    it('edit popover uses documented class names', () => {
      cy.get('#editor a').click()
      cy.get(`${PREVIEW} .edit`).click()
      cy.get(EDIT).within(() => {
        cy.get('.inputs-wrapper .text-wrapper input').should('exist')
        cy.get('.inputs-wrapper .href-wrapper input').should('exist')
        cy.get('.buttons-wrapper .back-button').should('exist')
        cy.get('.buttons-wrapper .apply-button').should('exist')
      })
    })

    it('shows a floating tooltip on icon-button hover instead of a native title', () => {
      cy.get('#editor a').click()
      // `have.attr` re-subjects the chain to the attr value, so keep the
      // assertion and the hover as separate queries.
      cy.get(`${PREVIEW} .copy`).should('not.have.attr', 'title')
      cy.get(`${PREVIEW} .copy`).realHover()
      // Cypress retry rides out the 400ms show delay. Assert css opacity,
      // not `be.visible` — the hidden bubble is opacity-0, which Cypress
      // still counts as visible.
      cy.get('.floating-tooltip').should('have.css', 'opacity', '1').and('have.text', 'Copy link')
      cy.get(`${PREVIEW} .copy`).trigger('mouseleave')
      cy.get('.floating-tooltip').should('have.css', 'opacity', '0')
    })

    it('popover shells carry per-surface roles and accessible names', () => {
      cy.get('#editor a').click()
      cy.get('.floating-popover')
        .should('have.attr', 'role', 'dialog')
        .and('have.attr', 'aria-label', 'Link preview')
      cy.get(`${PREVIEW} .edit`).click()
      cy.get('.floating-popover')
        .should('have.attr', 'role', 'dialog')
        .and('have.attr', 'aria-label', 'Edit link')
      cy.get(TEXT_INPUT).type('{esc}')
      cy.get(EDIT).should('not.exist')
      cy.selectText('info')
      cy.pressModK()
      cy.get('.floating-popover')
        .should('have.attr', 'role', 'dialog')
        .and('have.attr', 'aria-label', 'Add link')
    })
  })
})

const PREVIEW_DIALOG = '[role=dialog][aria-label="Link preview"]'
// In DOC_WITH_LINK, "Example" spans positions 7-14.
const CARET_IN_LINK = 10

const caretPos = (): Cypress.Chainable<number> =>
  cy.getEditor().then((editor) => editor.state.selection.from)

const navigateCalls = (): Cypress.Chainable<Array<{ href: string; newTab: boolean }>> =>
  cy.window().its('_navigateCalls') as Cypress.Chainable<Array<{ href: string; newTab: boolean }>>

describe('preview popover — keyboard open (Mod-K and Alt+Enter)', () => {
  it('Mod-K inside a link opens its preview with focus inside', () => {
    cy.visitPlayground()
    cy.setEditorContent(DOC_WITH_LINK)
    cy.focusEditor(CARET_IN_LINK)
    cy.pressModK()
    cy.get(PREVIEW_DIALOG).should('be.visible')
    cy.get('.hyperlink-create-popover').should('not.exist')
    cy.focused().should('match', `${PREVIEW} > a`)
  })

  it('Escape returns focus to the editor at the same caret', () => {
    cy.visitPlayground()
    cy.setEditorContent(DOC_WITH_LINK)
    cy.focusEditor(CARET_IN_LINK)
    cy.pressModK()
    cy.focused().should('match', `${PREVIEW} > a`)
    cy.focused().realPress('Escape')
    cy.get(PREVIEW).should('not.exist')
    cy.get('#editor .ProseMirror').should('have.focus')
    caretPos().should('eq', CARET_IN_LINK)
  })

  it('an outside click keeps focus where the user clicked', () => {
    cy.visitPlayground()
    cy.setEditorContent(DOC_WITH_LINK)
    cy.document().then((doc) => {
      const button = doc.createElement('button')
      button.className = 'outside-target'
      button.textContent = 'Outside'
      doc.body.prepend(button)
    })
    cy.focusEditor(CARET_IN_LINK)
    cy.pressModK()
    cy.focused().should('match', `${PREVIEW} > a`)
    // The engine arms outside-click dismissal 50 ms after open.
    cy.wait(100)
    cy.get('.outside-target').realClick()
    cy.get(PREVIEW).should('not.exist')
    cy.get('.outside-target').should('have.focus')
  })

  it('a close after focus moved away leaves focus where the user put it', () => {
    cy.visitPlayground()
    cy.setEditorContent(DOC_WITH_LINK)
    cy.document().then((doc) => {
      const button = doc.createElement('button')
      button.className = 'outside-target'
      button.textContent = 'Outside'
      doc.body.prepend(button)
    })
    cy.focusEditor(CARET_IN_LINK)
    cy.pressModK()
    cy.focused().should('match', `${PREVIEW} > a`)
    cy.get('.outside-target').focus()
    cy.window().then((win) => win._hyperlink.getDefaultController().close())
    cy.get(PREVIEW).should('not.exist')
    cy.get('.outside-target').should('have.focus')
  })

  it('a host opt-out opens neither the preview nor the create form', () => {
    cy.visitPlayground({ query: 'popover=none' })
    cy.setEditorContent(DOC_WITH_LINK)
    cy.focusEditor(CARET_IN_LINK)
    cy.pressModK()
    // Both openers mount at once, so one frame is enough to see a wrong one.
    cy.window().then(
      (win) => new Cypress.Promise<void>((done) => win.requestAnimationFrame(() => done()))
    )
    cy.get('.floating-popover').should('not.exist')
    cy.get('#editor .ProseMirror').should('have.focus')
  })

  // Alt+Enter is a plain open, so the host chooses the tab: `newTab` is false.
  it('Alt+Enter inside a link opens it once with newTab: false and leaves the text alone', () => {
    cy.visitPlayground({ query: 'navigate=spy' })
    cy.setEditorContent(DOC_WITH_LINK)
    cy.focusEditor(CARET_IN_LINK)
    cy.realPress(['Alt', 'Enter'])
    navigateCalls().should('deep.equal', [{ href: 'https://example.com', newTab: false }])
    cy.get('#editor p').should('have.length', 1)
  })
})

describe('preview popover — keyboard click in read-only mode (?readonly=on)', () => {
  beforeEach(() => {
    cy.visitPlayground({ query: 'readonly=on' })
    cy.setEditorContent(DOC_WITH_LINK)
  })

  it('Enter on a focused link opens the preview with focus inside', () => {
    cy.get('#editor a').focus()
    cy.get('#editor a').should('have.focus')
    cy.realPress('Enter')
    cy.get(PREVIEW_DIALOG).should('be.visible')
    cy.focused().should('match', `${PREVIEW} > a`)
  })

  it('Escape returns focus to the link', () => {
    cy.get('#editor a').focus()
    cy.get('#editor a').should('have.focus')
    cy.realPress('Enter')
    cy.focused().should('match', `${PREVIEW} > a`)
    cy.focused().realPress('Escape')
    cy.get(PREVIEW).should('not.exist')
    cy.get('#editor a').should('have.focus')
  })
})

// Module scope: keeps top-level consts (PREVIEW/EDIT/DOC_WITH_LINK/…) from
// colliding with sibling specs under Cypress's shared TS project.
export {}
