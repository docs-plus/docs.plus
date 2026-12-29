/// <reference types="cypress" />

import { FIXTURES, type MediaNode } from './fixtures'

const MARKDOWN_SYNTAX: Record<MediaNode, (url: string) => string> = {
  image: (url) => `![Alt text](${url})`,
  audio: (url) => `![audio](${url})`,
  video: (url) => `![video](${url})`,
  youtube: (url) => `![youtube](${url})`,
  vimeo: (url) => `![vimeo](${url})`,
  soundcloud: (url) => `![soundcloud](${url})`,
  spotify: (url) => `![spotify](${url})`,
  loom: (url) => `![loom](${url})`,
  x: (url) => `![x](${url})`
}

const MEDIA_NODES = [
  'image',
  'audio',
  'video',
  'youtube',
  'vimeo',
  'soundcloud',
  'spotify',
  'loom',
  'x'
] as const

function markdownAltForNode(node: MediaNode): string {
  return node === 'image' ? 'Alt text' : node
}

const YOUTUBE = MARKDOWN_SYNTAX.youtube(FIXTURES.youtube)
const IMAGE = MARKDOWN_SYNTAX.image(FIXTURES.image)

// `setContent` does not check the document, so an invalid one stays silent until a peer drops it.
const expectValidDoc = (): void => {
  cy.getEditor().then((editor) => {
    expect(() => editor.state.doc.check()).not.to.throw()
  })
}

// Top-level shape, such as `paragraph:before | youtube | paragraph:after`.
const blockShape = (): Cypress.Chainable<string> =>
  cy.getEditor().then((editor) => {
    const blocks: string[] = []
    editor.state.doc.forEach((node) => {
      const text = node.textContent
      if (node.type.name === 'paragraph' && node.childCount === 0) return
      blocks.push(text ? `${node.type.name}:${text}` : node.type.name)
    })
    return blocks.join(' | ')
  })

describe('Markdown import/export — all media nodes', () => {
  beforeEach(() => {
    cy.intercept('GET', 'https://publish.x.com/oembed*', {
      statusCode: 200,
      body: { html: '<blockquote class="twitter-tweet"><p>stub</p></blockquote>' }
    })
    cy.visitPlayground('blockquote=off')
    cy.setEditorContent('<p></p>')
  })

  describe('full round-trip (setMarkdown → getMarkdown)', () => {
    MEDIA_NODES.forEach((node) => {
      it(`round-trips ${node} via parse and export`, () => {
        const md = MARKDOWN_SYNTAX[node](FIXTURES[node])
        cy.setMarkdown(md)
        cy.nodeCount(node).should('eq', 1)
        expectValidDoc()
        cy.get('#editor a').should('not.exist')
        cy.getMarkdown().then((exported) => {
          expect(exported).to.include(`![${markdownAltForNode(node)}]`)
          expect(exported).to.include(FIXTURES[node])
        })
      })
    })

    it('round-trips audio width/height attrs from the old in-parenthesis form', () => {
      const md = `![audio](${FIXTURES.audio} width=400 height=80)`
      cy.setMarkdown(md)
      cy.nodeCount('audio').should('eq', 1)
      cy.getMarkdown().then((exported) => {
        expect(exported).to.include(FIXTURES.audio)
        expect(exported).to.include('width=400')
        expect(exported).to.include('height=80')
      })
    })

    it('round-trips video width/height attrs into the rendered player', () => {
      cy.setMarkdown(`![video](${FIXTURES.video} width=400 height=300)`)
      cy.nodeCount('video').should('eq', 1)
      cy.expectRenderedMediaSize('#editor .hypermultimedia--video__content video', 'width', 400)
      cy.expectRenderedMediaSize('#editor .hypermultimedia--video__content video', 'height', 300)
      cy.getMarkdown().then((exported) => {
        expect(exported).to.include(`![video](${FIXTURES.video}){width=400 height=300}`)
      })
    })
  })

  describe('media beside other content (#981)', () => {
    const ROWS = [
      ['in a sentence', `before ${YOUTUBE} after`, 'paragraph:before | youtube | paragraph:after'],
      ['two on one line', `${IMAGE} ${YOUTUBE}`, 'image | youtube'],
      ['in a heading', `# Title ${IMAGE}`, 'heading:Title | image'],
      ['alone in a heading', `# ${IMAGE}`, 'image'],
      ['in a link', `[${IMAGE}](https://example.com)`, 'image'],
      ['in a bullet', `- ${YOUTUBE}`, 'bulletList'],
      ['between words in a bullet', `- one ${YOUTUBE} two`, 'bulletList:onetwo'],
      ['in a nested bullet', `- one\n  - ${IMAGE}`, 'bulletList:one'],
      ['in an ordered list', `1. ${YOUTUBE}\n2. two`, 'orderedList:two']
    ] as const

    ROWS.forEach(([name, md, shape]) => {
      it(`gives a valid document for media ${name}, also on the second import`, () => {
        cy.setMarkdown(md)
        expectValidDoc()
        blockShape().should('eq', shape)
        cy.getMarkdown().then((exported) => {
          cy.setMarkdown(exported)
          expectValidDoc()
          blockShape().should('eq', shape)
          cy.getMarkdown().should('eq', exported)
        })
      })
    })

    it('inserts media in a sentence at the caret without a throw', () => {
      cy.getEditor().then((editor) => {
        editor.commands.insertContent(`a ${YOUTUBE} b`, { contentType: 'markdown' })
      })
      expectValidDoc()
      cy.nodeCount('youtube').should('eq', 1)
    })

    it('keeps `![` in code as text', () => {
      cy.setMarkdown(`\`${IMAGE}\`\n\n\`\`\`\n${YOUTUBE}\n\`\`\``)
      expectValidDoc()
      cy.nodeCount('image').should('eq', 0)
      cy.nodeCount('youtube').should('eq', 0)
    })

    // Tiptap exports a node through the first handler for its name, so a claim on `paragraph`
    // or `heading` in the kit would drop their text.
    it('exports the full text of a document with no media', () => {
      const md = '# Title\n\nhello **world**\n\n- item'
      cy.setMarkdown(md)
      cy.getMarkdown().then((exported) => expect(exported.trimEnd()).to.eq(md))
    })
  })

  describe('command insert → export', () => {
    MEDIA_NODES.forEach((node) => {
      it(`exports ${node} inserted via command as typed markdown`, () => {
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
              editor.commands.setVideo({ src: url })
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
        cy.getMarkdown().then((md) => {
          expect(md).to.include(`![${markdownAltForNode(node)}]`)
          expect(md).to.include(FIXTURES[node])
        })
      })
    })
  })

  describe('image edge cases', () => {
    it('round-trips empty alt', () => {
      cy.setMarkdown(`![](${FIXTURES.image})`)
      cy.nodeCount('image').should('eq', 1)
      cy.getMarkdown().should('include', `![](${FIXTURES.image})`)
    })

    it('does not treat reserved ![youtube] syntax as a plain image', () => {
      cy.setMarkdown(MARKDOWN_SYNTAX.youtube(FIXTURES.youtube))
      cy.nodeCount('youtube').should('eq', 1)
      cy.nodeCount('image').should('eq', 0)
    })

    it('writes the caption into the title slot on export', () => {
      cy.getEditor().then((editor) => {
        editor.commands.setImage({ src: FIXTURES.image, alt: 'Alt', caption: 'Fig 1' })
      })
      cy.getMarkdown().should('include', `![Alt](${FIXTURES.image} "Fig 1")`)
    })
  })

  describe('reserved-alt collision (src-gated routing)', () => {
    it('imports ![x](image-url) as an image with its alt, not a broken x embed', () => {
      cy.setMarkdown(`![x](${FIXTURES.image})`)
      cy.nodeCount('x').should('eq', 0)
      cy.nodeCount('image').should('eq', 1)
      cy.nodeAttr('image', 'alt').should('eq', 'x')
    })

    it('imports ![video](image-url) as an image, not a broken video node', () => {
      cy.setMarkdown(`![video](${FIXTURES.image})`)
      cy.nodeCount('video').should('eq', 0)
      cy.nodeCount('image').should('eq', 1)
      cy.nodeAttr('image', 'alt').should('eq', 'video')
    })
  })

  describe('hyperlink coexistence', () => {
    it('keeps provider URLs as embed nodes, not hyperlinks', () => {
      cy.setMarkdown(`Watch ${MARKDOWN_SYNTAX.youtube(FIXTURES.youtube)} now.`)
      cy.nodeCount('youtube').should('eq', 1)
      cy.get('#editor a').should('not.exist')
    })

    it('still autolinks non-media URLs in markdown paragraphs', () => {
      cy.setMarkdown('See [Docs](https://example.com/docs) for details.')
      cy.get('#editor a[href="https://example.com/docs"]').should('exist')
      cy.nodeCount('youtube').should('eq', 0)
    })
  })
})

export {}
