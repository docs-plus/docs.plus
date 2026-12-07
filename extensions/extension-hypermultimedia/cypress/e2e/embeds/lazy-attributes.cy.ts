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
        expect(iframe.hasAttribute('data-disabled-flag'), `${node} false attr omitted`).to.eq(false)
        expect(iframe.hasAttribute('onclick'), `${node} event handler blocked`).to.eq(false)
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
        expect(
          serialized?.hasAttribute('data-disabled-flag'),
          `${node} getHTML false omitted`
        ).to.eq(false)
        expect(serialized?.hasAttribute('onclick'), `${node} getHTML event handler blocked`).to.eq(
          false
        )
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
      expect(img.hasAttribute('data-disabled-flag'), 'image false attr omitted').to.eq(false)
      expect(img.hasAttribute('onclick'), 'image onclick blocked').to.eq(false)
      expect(img.hasAttribute('onerror'), 'image onerror blocked').to.eq(false)
      expect(img.getAttribute('src'), 'image keeps node src').to.eq(LAZY_IMAGE)
      expect(loadingCall, 'image loading setAttribute order').to.be.greaterThan(-1)
      expect(decodingCall, 'image decoding setAttribute order').to.be.greaterThan(-1)
      expect(srcCall, 'image src setAttribute order').to.be.greaterThan(-1)
      expect(loadingCall, 'image loading must precede src').to.be.lessThan(srcCall)
      expect(decodingCall, 'image decoding must precede src').to.be.lessThan(srcCall)
      expect(srcCall, 'image src written last').to.eq(recorded.length - 1)
    })

    cy.getEditor().then((editor) => {
      const doc = new DOMParser().parseFromString(editor.getHTML(), 'text/html')
      const serialized = doc.querySelector('img')
      expect(serialized?.getAttribute('loading')).to.eq('lazy')
      expect(serialized?.getAttribute('decoding')).to.eq('async')
      expect(serialized?.hasAttribute('data-disabled-flag'), 'image getHTML false omitted').to.eq(
        false
      )
      expect(serialized?.hasAttribute('onclick'), 'image getHTML onclick blocked').to.eq(false)
      expect(serialized?.hasAttribute('onerror'), 'image getHTML onerror blocked').to.eq(false)
      expect(serialized?.getAttribute('src'), 'image getHTML keeps node src').to.eq(LAZY_IMAGE)
    })
  })

  it('video and audio: apply sanitized HTMLAttributes before src and gate video poster on parseHTML', () => {
    cy.getEditor().then((editor) => {
      editor.commands.setVideo({
        src: 'https://example.com/clip.mp4',
        preload: 'none',
        poster: 'https://example.com/poster.png'
      })
      editor.commands.focus('end')
      editor.commands.setAudio({
        src: 'https://example.com/track.mp3',
        preload: 'none'
      })
    })

    for (const tag of ['video', 'audio'] as const) {
      cy.get(`#editor .hypermultimedia--${tag}__content ${tag}`).then(($el) => {
        const el = $el[0]
        expect(el.getAttribute('crossorigin'), `${tag} crossorigin`).to.eq('anonymous')
        expect(el.hasAttribute('data-disabled-flag'), `${tag} false omitted`).to.eq(false)
        expect(el.hasAttribute('onclick'), `${tag} onclick blocked`).to.eq(false)
        const names = Array.from(el.attributes).map((attr) => attr.name)
        expect(names.indexOf('crossorigin'), `${tag} crossorigin before src`).to.be.lessThan(
          names.indexOf('src')
        )
      })
    }

    cy.getEditor().then((editor) => {
      const doc = new DOMParser().parseFromString(editor.getHTML(), 'text/html')
      for (const tag of ['video', 'audio'] as const) {
        const serialized = doc.querySelector(tag)
        expect(serialized?.getAttribute('crossorigin'), `${tag} getHTML crossorigin`).to.eq(
          'anonymous'
        )
        expect(serialized?.hasAttribute('data-disabled-flag'), `${tag} getHTML false`).to.eq(false)
        expect(serialized?.hasAttribute('onclick'), `${tag} getHTML onclick`).to.eq(false)
      }
    })

    // Hostile video poster must be rejected on HTML parseHTML while safe src survives.
    cy.setEditorContent(
      '<div data-video><video src="https://example.com/clip.mp4" poster="javascript:alert(1)" preload="none"></video></div>'
    )
    cy.nodeAttr('video', 'src').should('eq', 'https://example.com/clip.mp4')
    cy.nodeAttr('video', 'poster').should('eq', null)
    cy.get('#editor .hypermultimedia--video__content video').should('not.have.attr', 'poster')
  })
})

export {}
