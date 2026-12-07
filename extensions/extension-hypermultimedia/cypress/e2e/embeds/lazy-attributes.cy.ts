/// <reference types="cypress" />

/**
 * Host HTMLAttributes such as `loading="lazy"` must be written onto media
 * elements before `src` so browsers see them before starting a fetch.
 */

import { TINY_PNG_BASE64 } from '../../support/e2e'

const LAZY_IMAGE = 'https://example.com/lazy-photo.png'

const EMBEDS = {
  youtube: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  vimeo: 'https://vimeo.com/123456789',
  loom: 'https://www.loom.com/share/abcdef1234567890',
  soundcloud: 'https://soundcloud.com/forss/flickermood',
  spotify: 'https://open.spotify.com/track/11dFghVXANMlKmJXsNCbNl'
} as const

type EmbedNode = keyof typeof EMBEDS

function insertEmbed(node: EmbedNode): void {
  cy.getEditor().then((editor) => {
    const src = EMBEDS[node]
    const commands = {
      youtube: () => editor.commands.setYoutubeVideo({ src }),
      vimeo: () => editor.commands.setVimeo({ src }),
      loom: () => editor.commands.setLoom({ src }),
      soundcloud: () => editor.commands.setSoundCloud({ src }),
      spotify: () => editor.commands.setSpotify({ src })
    }
    expect(commands[node](), `insert ${node}`).to.eq(true)
  })
}

describe('lazy media attributes are written before src', () => {
  beforeEach(() => {
    cy.visitPlayground('lazy=true')
    cy.setEditorContent('<p></p>')
  })

  ;(Object.keys(EMBEDS) as EmbedNode[]).forEach((node) => {
    it(`${node}: sets loading and referrerpolicy before src on the live iframe`, () => {
      cy.window().then((win) => {
        const calls = new WeakMap<Element, string[]>()
        const orig = win.HTMLIFrameElement.prototype.setAttribute
        win.HTMLIFrameElement.prototype.setAttribute = function (name: string, value: string) {
          const list = calls.get(this) ?? []
          list.push(name.toLowerCase())
          calls.set(this, list)
          return orig.call(this, name, value)
        }
        ;(win as unknown as { __iframeAttrCalls?: WeakMap<Element, string[]> }).__iframeAttrCalls =
          calls
        ;(
          win as unknown as {
            __restoreIframeSetAttr?: () => void
          }
        ).__restoreIframeSetAttr = () => {
          win.HTMLIFrameElement.prototype.setAttribute = orig
        }
      })

      insertEmbed(node)

      cy.get(`#editor .hypermultimedia--${node}__content iframe`).then(($iframe) => {
        const iframe = $iframe[0]
        const win = iframe.ownerDocument.defaultView as Window & {
          __iframeAttrCalls?: WeakMap<Element, string[]>
          __restoreIframeSetAttr?: () => void
        }
        win.__restoreIframeSetAttr?.()

        const recorded = win.__iframeAttrCalls?.get(iframe) ?? []
        const loadingCall = recorded.indexOf('loading')
        const referrerCall = recorded.indexOf('referrerpolicy')
        const srcCall = recorded.indexOf('src')

        expect(iframe.getAttribute('loading'), `${node} loading attr`).to.eq('lazy')
        expect(iframe.getAttribute('referrerpolicy'), `${node} referrerpolicy attr`).to.eq(
          'strict-origin-when-cross-origin'
        )
        expect(iframe.getAttribute('src'), `${node} src attr`).to.be.a('string').and.not.be.empty
        expect(loadingCall, `${node} loading setAttribute order`).to.be.greaterThan(-1)
        expect(referrerCall, `${node} referrerpolicy setAttribute order`).to.be.greaterThan(-1)
        expect(srcCall, `${node} src setAttribute order`).to.be.greaterThan(-1)
        expect(loadingCall, `${node} loading must precede src`).to.be.lessThan(srcCall)
        expect(referrerCall, `${node} referrerpolicy must precede src`).to.be.lessThan(srcCall)

        const domOrder = Array.from(iframe.attributes).map((attr) => attr.name)
        expect(domOrder.indexOf('loading'), `${node} DOM loading before src`).to.be.lessThan(
          domOrder.indexOf('src')
        )
      })

      cy.getEditor().then((editor) => {
        const doc = new DOMParser().parseFromString(editor.getHTML(), 'text/html')
        const serialized = doc.querySelector('iframe')
        expect(serialized?.getAttribute('loading'), `${node} getHTML loading`).to.eq('lazy')
      })
    })
  })

  it('image: sets loading and decoding before src and settles the loading shell', () => {
    cy.intercept('GET', LAZY_IMAGE, (req) => {
      const binary = atob(TINY_PNG_BASE64)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
      req.reply({
        statusCode: 200,
        headers: { 'content-type': 'image/png' },
        body: bytes.buffer
      })
    }).as('lazyImage')

    cy.window().then((win) => {
      const calls = new WeakMap<Element, string[]>()
      const orig = win.HTMLImageElement.prototype.setAttribute
      win.HTMLImageElement.prototype.setAttribute = function (name: string, value: string) {
        const list = calls.get(this) ?? []
        list.push(name.toLowerCase())
        calls.set(this, list)
        return orig.call(this, name, value)
      }
      ;(win as unknown as { __imgAttrCalls?: WeakMap<Element, string[]> }).__imgAttrCalls = calls
      ;(win as unknown as { __restoreImgSetAttr?: () => void }).__restoreImgSetAttr = () => {
        win.HTMLImageElement.prototype.setAttribute = orig
      }
    })

    cy.getEditor().then((editor) => {
      editor.commands.setImage({ src: LAZY_IMAGE, width: 120, height: 80 })
    })

    cy.wait('@lazyImage')
    cy.expectMediaLoadingReady('#editor .hypermultimedia--image__content')
    cy.get('#editor .hypermultimedia--image__content .hm-media-slot').should(
      'have.css',
      'opacity',
      '1'
    )

    cy.get('#editor .hypermultimedia--image__content img').then(($img) => {
      const img = $img[0]
      const win = img.ownerDocument.defaultView as Window & {
        __imgAttrCalls?: WeakMap<Element, string[]>
        __restoreImgSetAttr?: () => void
      }
      win.__restoreImgSetAttr?.()

      const recorded = win.__imgAttrCalls?.get(img) ?? []
      const loadingCall = recorded.indexOf('loading')
      const decodingCall = recorded.indexOf('decoding')
      const srcCall = recorded.indexOf('src')

      expect(img.getAttribute('loading')).to.eq('lazy')
      expect(img.getAttribute('decoding')).to.eq('async')
      expect(loadingCall, 'image loading setAttribute order').to.be.greaterThan(-1)
      expect(decodingCall, 'image decoding setAttribute order').to.be.greaterThan(-1)
      expect(srcCall, 'image src setAttribute order').to.be.greaterThan(-1)
      expect(loadingCall, 'image loading must precede src').to.be.lessThan(srcCall)
      expect(decodingCall, 'image decoding must precede src').to.be.lessThan(srcCall)
    })

    cy.getEditor().then((editor) => {
      const doc = new DOMParser().parseFromString(editor.getHTML(), 'text/html')
      const serialized = doc.querySelector('img')
      expect(serialized?.getAttribute('loading')).to.eq('lazy')
      expect(serialized?.getAttribute('decoding')).to.eq('async')
    })
  })
})

export {}
