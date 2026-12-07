/// <reference types="cypress" />

import { FIXTURES, type MediaNode } from './fixtures'

const TYPED_NODES = [
  'youtube',
  'vimeo',
  'soundcloud',
  'spotify',
  'loom',
  'x',
  'video',
  'audio'
] as const

type TypedNode = (typeof TYPED_NODES)[number]

function expectDegradedLink(url: string, label: string): void {
  cy.get('#editor img').should('not.exist')
  cy.get('#editor a').should('have.length', 1).and('have.attr', 'href', url).and('have.text', label)
  cy.get('#editor').should('not.contain.text', '{width=10}')
}

describe('Markdown fallback for disabled media nodes', () => {
  beforeEach(() => {
    cy.intercept('GET', 'https://publish.x.com/oembed*', {
      statusCode: 200,
      body: { html: '<blockquote class="twitter-tweet"><p>stub</p></blockquote>' }
    })
  })

  describe('every disabled typed media node degrades to a plain link', () => {
    beforeEach(() => {
      cy.visitPlayground(`blockquote=off&disable=${TYPED_NODES.join(',')}`)
      cy.setEditorContent('<p></p>')
    })

    TYPED_NODES.forEach((node: TypedNode) => {
      it(`degrades plain, captioned, and option-block ${node} lines without broken images or option leaks`, () => {
        const url = FIXTURES[node]

        cy.setMarkdown(`![${node}](${url})`)
        cy.nodeCount(node).should('eq', 0)
        expectDegradedLink(url, node)

        cy.setMarkdown(`![${node}](${url} "Demo caption")`)
        cy.nodeCount(node).should('eq', 0)
        expectDegradedLink(url, 'Demo caption')

        cy.setMarkdown(`![${node}](${url}){width=10}`)
        cy.nodeCount(node).should('eq', 0)
        expectDegradedLink(url, node)

        cy.setMarkdown(`![${node}](${url} "Demo caption"){width=10 float=right}`)
        cy.nodeCount(node).should('eq', 0)
        expectDegradedLink(url, 'Demo caption')
      })
    })

    it('degrades legacy in-parenthesis video sizes without leaking size text', () => {
      cy.setMarkdown(`![video](${FIXTURES.video} width=400 height=300)`)
      cy.nodeCount('video').should('eq', 0)
      expectDegradedLink(FIXTURES.video, 'video')
      cy.get('#editor').should('not.contain.text', 'width=400')
    })

    it('keeps enabled image nodes and reserved-alt image collisions working', () => {
      cy.setMarkdown(`![Alt text](${FIXTURES.image})`)
      cy.nodeCount('image').should('eq', 1)
      cy.get('#editor img').should('have.attr', 'src', FIXTURES.image)
      cy.get('#editor a').should('not.exist')

      cy.setMarkdown(`![youtube](${FIXTURES.image})`)
      cy.nodeCount('image').should('eq', 1)
      cy.get('#editor img')
        .should('have.attr', 'src', FIXTURES.image)
        .and('have.attr', 'alt', 'youtube')
      cy.get('#editor a').should('not.exist')
    })
  })

  describe('selective disable keeps enabled media nodes intact', () => {
    beforeEach(() => {
      cy.visitPlayground('blockquote=off&inlineImage=true&disable=youtube')
      cy.setEditorContent('<p></p>')
    })

    it('degrades disabled youtube while keeping enabled image, vimeo, and x nodes', () => {
      cy.setMarkdown(`![youtube](${FIXTURES.youtube}){width=10}`)
      cy.nodeCount('youtube').should('eq', 0)
      expectDegradedLink(FIXTURES.youtube, 'youtube')

      const enabledNodes: MediaNode[] = ['image', 'vimeo', 'x']
      enabledNodes.forEach((node) => {
        const alt = node === 'image' ? 'Alt text' : node
        cy.setMarkdown(`![${alt}](${FIXTURES[node]})`)
        cy.nodeCount(node).should('eq', 1)
        cy.get('#editor a').should('not.exist')
      })
    })
  })

  describe('disabled image node', () => {
    beforeEach(() => {
      cy.visitPlayground('blockquote=off&disable=image')
      cy.setEditorContent('<p></p>')
    })

    it('degrades image lines to links, gates unsafe schemes, and keeps enabled embeds working', () => {
      cy.setMarkdown(`![Photo](${FIXTURES.image})`)
      cy.nodeCount('image').should('eq', 0)
      expectDegradedLink(FIXTURES.image, 'Photo')

      cy.setMarkdown(`![Photo](${FIXTURES.image} "Fig 1"){width=10}`)
      cy.nodeCount('image').should('eq', 0)
      expectDegradedLink(FIXTURES.image, 'Fig 1')

      cy.setMarkdown(`![](${FIXTURES.image})`)
      cy.nodeCount('image').should('eq', 0)
      expectDegradedLink(FIXTURES.image, FIXTURES.image)

      cy.setMarkdown('![Unsafe](javascript:alert(1))')
      cy.get('#editor a').should('not.exist')
      cy.get('#editor img').should('not.exist')
      cy.get('#editor').should('contain.text', 'Unsafe')

      cy.setMarkdown('![photo](<https://example.com/a b.png>)')
      cy.nodeCount('image').should('eq', 0)
      expectDegradedLink('https://example.com/a b.png', 'photo')

      cy.setMarkdown(`![youtube](${FIXTURES.youtube})`)
      cy.nodeCount('youtube').should('eq', 1)
      cy.get('#editor a').should('not.exist')

      cy.setMarkdown(`![x](${FIXTURES.x})`)
      cy.nodeCount('x').should('eq', 1)
      cy.get('#editor a').should('not.exist')
    })

    it('keeps angle-bracketed and escaped dangerous schemes as plain text across export and re-import', () => {
      const payloads = ['![bad](<javascript:alert(1)>)', '![bad](javascript\\:alert(1))']

      payloads.forEach((markdown) => {
        cy.setMarkdown(markdown)
        cy.get('#editor a').should('not.exist')
        cy.get('#editor img').should('not.exist')
        cy.get('#editor').should('contain.text', 'bad')

        cy.getMarkdown().then((exported) => {
          expect(exported).to.not.include('javascript')
          cy.setMarkdown(exported)
        })
        cy.get('#editor a').should('not.exist')
        cy.get('#editor img').should('not.exist')
        cy.get('#editor').should('contain.text', 'bad')
      })
    })
  })

  describe('StarterKit link mark and no-link-mark schemas', () => {
    it('degrades to a StarterKit link mark and blocks obfuscated schemes on re-import', () => {
      cy.visitPlayground('blockquote=off&disable=youtube,image&links=starterkit')
      cy.setEditorContent('<p></p>')

      cy.setMarkdown(`![youtube](${FIXTURES.youtube} "Launch talk"){width=10}`)
      cy.nodeCount('youtube').should('eq', 0)
      expectDegradedLink(FIXTURES.youtube, 'Launch talk')

      cy.setMarkdown('![photo](<https://example.com/a b.png>)')
      cy.nodeCount('image').should('eq', 0)
      expectDegradedLink('https://example.com/a b.png', 'photo')

      for (const payload of ['![bad](<javascript:alert(1)>)', '![bad](javascript\\:alert(1))']) {
        cy.setMarkdown(payload)
        cy.get('#editor a').should('not.exist')
        cy.get('#editor').should('contain.text', 'bad')
        cy.getMarkdown().then((exported) => {
          expect(exported).to.not.include('javascript')
          cy.setMarkdown(exported)
        })
        cy.get('#editor a').should('not.exist')
        cy.get('#editor').should('contain.text', 'bad')
      }
    })

    it('falls back to plain URL text when the schema has no link mark', () => {
      cy.visitPlayground('blockquote=off&disable=youtube,image&links=off')
      cy.setEditorContent('<p></p>')

      cy.setMarkdown(`![youtube](${FIXTURES.youtube})`)
      cy.get('#editor a').should('not.exist')
      cy.get('#editor img').should('not.exist')
      cy.get('#editor').should('contain.text', FIXTURES.youtube)

      cy.setMarkdown(`![youtube](${FIXTURES.youtube}){width=10}`)
      cy.get('#editor a').should('not.exist')
      cy.get('#editor img').should('not.exist')
      cy.get('#editor').should('contain.text', FIXTURES.youtube)
      cy.get('#editor').should('not.contain.text', '{width=10}')

      cy.setMarkdown(`![youtube](${FIXTURES.youtube} "Launch talk"){width=10}`)
      cy.get('#editor a').should('not.exist')
      cy.get('#editor img').should('not.exist')
      cy.get('#editor').should('contain.text', 'Launch talk')
      cy.get('#editor').should('contain.text', FIXTURES.youtube)
      cy.get('#editor').should('not.contain.text', '{width=10}')
    })
  })
})

export {}
