/// <reference types="cypress" />

import type { Editor } from '@tiptap/core'

interface MediaBooleanExpectation {
  controls: boolean
  autoplay: boolean
  loop: boolean
  muted: boolean
}

interface MediaBooleanFixture {
  tag: 'video' | 'audio'
  src: string
  insert: (editor: Editor, attrs?: Partial<MediaBooleanExpectation> & { float?: 'left' }) => void
}

const MEDIA_FIXTURES: readonly MediaBooleanFixture[] = [
  {
    tag: 'video',
    src: 'https://example.com/clip.mp4',
    insert: (editor, attrs = {}) => {
      editor.commands.setVideo({
        src: 'https://example.com/clip.mp4',
        width: 400,
        height: 225,
        ...attrs
      })
    }
  },
  {
    tag: 'audio',
    src: 'https://example.com/track.mp3',
    insert: (editor, attrs = {}) => {
      editor.commands.setAudio({ src: 'https://example.com/track.mp3', ...attrs })
    }
  }
]

function expectRenderedMediaBooleans(
  tag: 'video' | 'audio',
  expected: MediaBooleanExpectation
): void {
  cy.get(`#editor ${tag}`).should(($el) => {
    const el = $el[0] as HTMLMediaElement
    expect(el.controls, `${tag}.controls`).to.eq(expected.controls)
    expect(el.hasAttribute('controls'), `${tag} hasAttribute('controls')`).to.eq(expected.controls)
    expect(el.autoplay, `${tag}.autoplay`).to.eq(expected.autoplay)
    expect(el.hasAttribute('autoplay'), `${tag} hasAttribute('autoplay')`).to.eq(expected.autoplay)
    expect(el.loop, `${tag}.loop`).to.eq(expected.loop)
    expect(el.hasAttribute('loop'), `${tag} hasAttribute('loop')`).to.eq(expected.loop)
    expect(el.defaultMuted, `${tag}.defaultMuted`).to.eq(expected.muted)
    expect(el.muted, `${tag}.muted`).to.eq(expected.muted)
    expect(el.hasAttribute('muted'), `${tag} hasAttribute('muted')`).to.eq(expected.muted)
  })
}

function expectExportedControlsOff(tag: 'video' | 'audio'): Cypress.Chainable<string> {
  return cy.getEditor().then((editor) => {
    const html = editor.getHTML()
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const el = doc.querySelector(tag)
    expect(el, `exported <${tag}>`).to.not.be.null
    expect(el?.hasAttribute('controls'), `exported <${tag}> native controls`).to.eq(false)
    expect(el?.getAttribute('data-controls'), `exported <${tag}> data-controls`).to.eq('false')
    return html
  })
}

describe('HTML media boolean attributes', () => {
  beforeEach(() => {
    cy.visitPlayground()
    cy.setEditorContent('<p></p>')
  })

  MEDIA_FIXTURES.forEach(({ tag, src, insert }) => {
    describe(tag, () => {
      it('keeps controls: false and loop: true through getHTML() -> setContent()', () => {
        cy.getEditor().then((editor) => {
          insert(editor, {
            ...(tag === 'video' ? { float: 'left' } : {}),
            controls: false,
            loop: true
          })
        })

        expectExportedControlsOff(tag).then((html) => {
          cy.getEditor().then((editor) => editor.commands.setContent(html))
        })

        expectRenderedMediaBooleans(tag, {
          controls: false,
          autoplay: false,
          loop: true,
          muted: false
        })
        cy.getMarkdown().should('include', 'controls=false').and('include', 'loop=true')
      })

      it('keeps controls: false and active booleans across copy and paste between two editors', () => {
        cy.getEditor().then((editor) => {
          insert(editor, {
            controls: false,
            autoplay: true,
            loop: true,
            muted: true
          })
        })

        expectExportedControlsOff(tag).then((copiedHtml) => {
          // Fresh visit mounts a second editor instance.
          cy.visitPlayground()
          cy.setEditorContent('<p></p>')
          cy.pasteHtml(copiedHtml)
        })

        expectRenderedMediaBooleans(tag, {
          controls: false,
          autoplay: true,
          loop: true,
          muted: true
        })
        cy.getMarkdown()
          .should('include', 'controls=false')
          .and('include', 'autoplay=true')
          .and('include', 'loop=true')
          .and('include', 'muted=true')
      })

      it('keeps default true/false values and parses bare and case-insensitive false HTML attributes', () => {
        cy.getEditor().then((editor) => {
          insert(editor)
          const html = editor.getHTML()
          const doc = new DOMParser().parseFromString(html, 'text/html')
          const el = doc.querySelector(tag)
          expect(el?.hasAttribute('controls')).to.eq(true)
          expect(el?.hasAttribute('data-controls')).to.eq(false)
          editor.commands.setContent(html)
        })

        expectRenderedMediaBooleans(tag, {
          controls: true,
          autoplay: false,
          loop: false,
          muted: false
        })

        // Bare HTML boolean attributes must parse to true booleans, not empty strings.
        cy.setEditorContent(
          `<div data-${tag}><${tag} src="${src}" autoplay loop muted></${tag}></div>`
        )
        expectRenderedMediaBooleans(tag, {
          controls: true,
          autoplay: true,
          loop: true,
          muted: true
        })
        cy.getMarkdown()
          .should('include', 'autoplay=true')
          .and('include', 'loop=true')
          .and('include', 'muted=true')

        // Explicit "false" string attributes must stay false, regardless of case or spaces.
        cy.setEditorContent(
          `<div data-${tag}><${tag} src="${src}" controls="false" autoplay="false" loop="false" muted="false"></${tag}></div>`
        )
        expectRenderedMediaBooleans(tag, {
          controls: false,
          autoplay: false,
          loop: false,
          muted: false
        })

        cy.setEditorContent(
          `<div data-${tag}><${tag} src="${src}" controls="FALSE" autoplay="FALSE" loop="FALSE" muted="FALSE"></${tag}></div>`
        )
        expectRenderedMediaBooleans(tag, {
          controls: false,
          autoplay: false,
          loop: false,
          muted: false
        })

        cy.setEditorContent(
          `<div data-${tag}><${tag} src="${src}" data-controls=" FALSE " data-autoplay=" TRUE "></${tag}></div>`
        )
        expectRenderedMediaBooleans(tag, {
          controls: false,
          autoplay: true,
          loop: false,
          muted: false
        })
      })
    })
  })
})

export {}
