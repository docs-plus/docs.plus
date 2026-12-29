/// <reference types="cypress" />

/** Shared fixture URLs (paste-matrix / markdown-round-trip parity). */
const FIXTURES = {
  image: 'https://example.com/photo.png',
  audio: 'https://example.com/track.mp3',
  video: 'https://example.com/clip.mp4',
  youtube: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  vimeo: 'https://vimeo.com/123456789',
  soundcloud: 'https://soundcloud.com/forss/flickermood',
  spotify: 'https://open.spotify.com/track/11dFghVXANMlKmJXsNCbNl',
  loom: 'https://www.loom.com/share/abcdef1234567890',
  x: 'https://x.com/jack/status/20'
} as const

type MediaNode = keyof typeof FIXTURES

function insertMediaNode(node: MediaNode): void {
  cy.getEditor().then((editor) => {
    const url = FIXTURES[node]
    switch (node) {
      case 'image':
        editor.commands.setImage({ src: url, alt: 'Alt text' })
        break
      case 'audio':
        editor.commands.setAudio({ src: url })
        break
      case 'video':
        editor.commands.setVideo({ src: url, width: 400, height: 300 })
        break
      case 'youtube':
        editor.commands.setYoutubeVideo({ src: url })
        break
      case 'vimeo':
        editor.commands.setVimeo({ src: url })
        break
      case 'soundcloud':
        editor.commands.setSoundCloud({ src: url })
        break
      case 'spotify':
        editor.commands.setSpotify({ src: url })
        break
      case 'loom':
        editor.commands.setLoom({ src: url })
        break
      case 'x':
        editor.commands.setX({ src: url })
        break
      default: {
        const _exhaustive: never = node
        throw new Error(`Unhandled node: ${_exhaustive}`)
      }
    }
  })
}

function roundTripHtml(): void {
  cy.getEditor().then((editor) => {
    const html = editor.getHTML()
    editor.commands.setContent(html)
  })
}

function setCaption(node: MediaNode, caption: string): void {
  cy.getEditor().then((editor) => {
    let pos = -1
    editor.state.doc.descendants((child, at) => {
      if (pos === -1 && child.type.name === node) pos = at
    })
    expect(pos, `${node} position`).to.be.at.least(0)
    editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, 'caption', caption))
  })
}

function paragraphTexts(): Cypress.Chainable<string[]> {
  return cy.getEditor().then((editor) => {
    const texts: string[] = []
    editor.state.doc.descendants((child) => {
      if (child.type.name === 'paragraph') texts.push(child.textContent)
    })
    return texts
  })
}

describe('HTML copy/paste round-trip (getHTML → setContent)', () => {
  beforeEach(() => {
    cy.intercept('GET', 'https://publish.x.com/oembed*', {
      statusCode: 200,
      body: { html: '<blockquote class="twitter-tweet"><p>stub</p></blockquote>' }
    })
    // Default schema on purpose: X's priority-101 parse rule must beat
    // StarterKit's blockquote in the config real consumers run.
    cy.visitPlayground()
    cy.setEditorContent('<p></p>')
  })

  it('round-trips image and keeps the canonical src', () => {
    insertMediaNode('image')
    cy.nodeCount('image').should('eq', 1)
    roundTripHtml()
    cy.nodeCount('image').should('eq', 1)
    cy.nodeAttr('image', 'src').should('eq', FIXTURES.image)
  })

  it('round-trips video and keeps the canonical src', () => {
    insertMediaNode('video')
    cy.nodeCount('video').should('eq', 1)
    roundTripHtml()
    cy.nodeCount('video').should('eq', 1)
    cy.nodeAttr('video', 'src').should('eq', FIXTURES.video)
  })

  it('round-trips audio and keeps the canonical src', () => {
    insertMediaNode('audio')
    cy.nodeCount('audio').should('eq', 1)
    roundTripHtml()
    cy.nodeCount('audio').should('eq', 1)
    cy.nodeAttr('audio', 'src').should('eq', FIXTURES.audio)
  })

  it('round-trips youtube and keeps a playable embed src', () => {
    insertMediaNode('youtube')
    cy.nodeCount('youtube').should('eq', 1)
    roundTripHtml()
    cy.nodeCount('youtube').should('eq', 1)
    cy.nodeAttr('youtube', 'src').should('eq', FIXTURES.youtube)
    cy.get('#editor iframe')
      .should('have.attr', 'src')
      .and('match', /youtube\.com|youtube-nocookie\.com/)
  })

  it('round-trips vimeo and keeps a playable embed src', () => {
    insertMediaNode('vimeo')
    cy.nodeCount('vimeo').should('eq', 1)
    roundTripHtml()
    cy.nodeCount('vimeo').should('eq', 1)
    cy.nodeAttr('vimeo', 'src').should('eq', FIXTURES.vimeo)
    cy.get('#editor iframe').should('have.attr', 'src').and('include', 'player.vimeo.com')
  })

  it('round-trips soundcloud with the page URL in attrs, not the widget URL', () => {
    insertMediaNode('soundcloud')
    cy.nodeCount('soundcloud').should('eq', 1)
    roundTripHtml()
    cy.nodeCount('soundcloud').should('eq', 1)
    cy.nodeAttr('soundcloud', 'src').should('eq', FIXTURES.soundcloud)
    cy.nodeAttr('soundcloud', 'src').should('not.include', 'w.soundcloud.com')
    cy.get('#editor iframe')
      .should('have.attr', 'src')
      .and('include', 'w.soundcloud.com/player')
      .and('include', encodeURIComponent(FIXTURES.soundcloud))
  })

  it('round-trips spotify and keeps a playable embed src', () => {
    insertMediaNode('spotify')
    cy.nodeCount('spotify').should('eq', 1)
    roundTripHtml()
    cy.nodeCount('spotify').should('eq', 1)
    cy.nodeAttr('spotify', 'src').should('eq', FIXTURES.spotify)
    cy.get('#editor iframe').should('have.attr', 'src').and('include', 'open.spotify.com/embed')
  })

  it('round-trips loom and keeps a playable embed src', () => {
    insertMediaNode('loom')
    cy.nodeCount('loom').should('eq', 1)
    roundTripHtml()
    cy.nodeCount('loom').should('eq', 1)
    cy.nodeAttr('loom', 'src').should('include', 'loom.com')
    cy.get('#editor iframe').should('have.attr', 'src').and('include', 'loom.com/embed')
  })

  it('gives every iframe embed a provider title in the live DOM and HTML export', () => {
    const providers = [
      ['youtube', 'YouTube'],
      ['vimeo', 'Vimeo'],
      ['soundcloud', 'SoundCloud'],
      ['spotify', 'Spotify'],
      ['loom', 'Loom']
    ] as const

    for (const [node, provider] of providers) {
      insertMediaNode(node)
      cy.get('#editor iframe').should('have.attr', 'title', `${provider} video`)
      cy.getEditor().then((editor) => {
        expect(editor.getHTML()).to.contain(`title="${provider} video"`)
      })
      cy.setEditorContent('<p></p>')
    }
  })

  it('uses a caption and host title for accessibility while keeping Vimeo title option separate', () => {
    insertMediaNode('youtube')
    setCaption('youtube', 'Talk introduction')
    cy.get('#editor iframe').should('have.attr', 'title', 'Talk introduction')
    cy.getEditor().then((editor) => {
      expect(editor.getHTML()).to.contain('title="Talk introduction"')
    })

    cy.visitPlayground('iframeTitle=Custom%20player')
    cy.getEditor().then((editor) => {
      editor.commands.setVimeo({ src: FIXTURES.vimeo, title: false })
    })
    cy.get('#editor iframe')
      .should('have.attr', 'title', 'Custom player')
      .and('have.attr', 'src')
      .and('include', 'title=0')
      .and('not.include', 'title="false"')
    cy.getEditor().then((editor) => {
      const html = editor.getHTML()
      expect(html).to.contain('title="Custom player"')
      expect(html).to.not.contain('title="false"')
      editor.commands.setContent(html)
    })
    cy.nodeAttr('vimeo', 'title').should('eq', false)
  })

  it('round-trips x and keeps the normalized status URL', () => {
    insertMediaNode('x')
    cy.nodeCount('x').should('eq', 1)
    roundTripHtml()
    cy.nodeCount('x').should('eq', 1)
    cy.nodeAttr('x', 'src').should('include', 'jack/status/20')
  })

  // #244: every node emits a <figure> when captioned, so copy/paste keeps the caption.
  describe('caption', () => {
    for (const node of Object.keys(FIXTURES) as MediaNode[]) {
      it(`round-trips the ${node} caption without a stray paragraph`, () => {
        const caption = `Caption for ${node}`
        insertMediaNode(node)
        setCaption(node, caption)
        cy.nodeAttr(node, 'caption').should('eq', caption)
        cy.getEditor().then((editor) => {
          expect(editor.getHTML()).to.contain('data-hm-figure')
        })
        roundTripHtml()
        cy.nodeCount(node).should('eq', 1)
        cy.nodeAttr(node, 'caption').should('eq', caption)
        paragraphTexts().should((texts) => {
          expect(texts.join('\n')).to.not.include(caption)
        })
      })
    }
  })

  describe('hyperlink coexistence', () => {
    const DOCS_HREF = 'https://example.com/docs'
    const MAILTO_HREF = 'mailto:user@example.com'

    it('keeps hyperlink hrefs intact when a media document round-trips as HTML', () => {
      cy.setEditorContent(
        `<img src="${FIXTURES.image}" alt="Alt text">` +
          `<p>Read the <a href="${DOCS_HREF}">Docs</a> or <a href="${MAILTO_HREF}">mail us</a>.</p>`
      )
      cy.nodeCount('image').should('eq', 1)
      cy.get('#editor a').should('have.length', 2)
      roundTripHtml()
      cy.nodeCount('image').should('eq', 1)
      cy.get('#editor a').should('have.length', 2)
      cy.getEditor().then((editor) => {
        const hrefs: string[] = []
        editor.state.doc.descendants((node) => {
          for (const mark of node.marks) {
            if (mark.type.name === 'hyperlink') hrefs.push(String(mark.attrs.href))
          }
        })
        expect(hrefs).to.deep.eq([DOCS_HREF, MAILTO_HREF])
      })
    })
  })
})

export {}
