import { useStore } from '@stores'
import type { Editor } from '@tiptap/core'

import { buildSectionPreview } from './sectionPreviewClone'

function mountEditorDom(html: string): HTMLElement {
  const dom = document.createElement('div')
  dom.innerHTML = html
  useStore.getState().setWorkspaceEditorSetting('instance', {
    isDestroyed: false,
    view: { dom }
  } as unknown as Editor)
  return dom
}

describe('buildSectionPreview lazy media handling', () => {
  beforeEach(() => {
    if (typeof CSS === 'undefined' || typeof CSS.escape !== 'function') {
      Object.defineProperty(globalThis, 'CSS', {
        configurable: true,
        value: { escape: (value: string) => value }
      })
    }
  })

  afterEach(() => {
    useStore.getState().setWorkspaceEditorSetting('instance', undefined)
  })

  it('drops loading on cloned pictures and marks pending hosts ready without mutating the editor', () => {
    const dom = mountEditorDom(`
      <h2 data-toc-id="far-section">Far section</h2>
      <div class="hypermultimedia--image__content">
        <div class="hm-media-host" data-hm-loading="pending">
          <div class="hm-loading-shell hm-loading-shell__overlay">Loading</div>
          <div class="hm-media-slot">
            <img loading="lazy" decoding="async" src="https://docs.plus/demo-assets/d29-sync-chip.png" alt="Sync chip">
          </div>
        </div>
      </div>
    `)

    const preview = buildSectionPreview('far-section')
    expect(preview.media?.kind).toBe('image')
    if (preview.media?.kind !== 'image') return

    const clonedImg = preview.media.el.querySelector('img')
    const clonedHost = preview.media.el.querySelector('.hm-media-host')
    expect(clonedImg?.hasAttribute('loading')).toBe(false)
    expect(clonedImg?.getAttribute('decoding')).toBe('async')
    expect(clonedImg?.getAttribute('src')).toBe('https://docs.plus/demo-assets/d29-sync-chip.png')
    expect(clonedHost?.getAttribute('data-hm-loading')).toBe('ready')
    expect(preview.media.el.querySelector('.hm-loading-shell')).toBeNull()

    // The live editor DOM must stay lazy and pending until scrolled near the screen.
    expect(dom.querySelector('img')?.getAttribute('loading')).toBe('lazy')
    expect(dom.querySelector('.hm-media-host')?.getAttribute('data-hm-loading')).toBe('pending')
  })

  it('keeps errored media hosts in error state while dropping loading on bare images', () => {
    mountEditorDom(`
      <h2 data-toc-id="broken-section">Broken section</h2>
      <div class="hypermultimedia--image__content">
        <div class="hm-media-host" data-hm-loading="error">
          <div class="hm-media-slot">
            <img loading="lazy" src="https://example.com/missing.png" alt="">
          </div>
        </div>
      </div>
    `)

    const preview = buildSectionPreview('broken-section')
    expect(preview.media?.kind).toBe('image')
    if (preview.media?.kind !== 'image') return

    expect(preview.media.el.querySelector('img')?.hasAttribute('loading')).toBe(false)
    expect(preview.media.el.querySelector('.hm-media-host')?.getAttribute('data-hm-loading')).toBe(
      'error'
    )
  })

  it('still strips lazy iframes to a still embed tile', () => {
    mountEditorDom(`
      <h2 data-toc-id="embed-section">Embed section</h2>
      <div class="hypermultimedia--youtube__content">
        <div class="hm-media-host" data-hm-loading="pending">
          <div class="hm-media-slot">
            <iframe loading="lazy" src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>
          </div>
        </div>
      </div>
    `)

    const preview = buildSectionPreview('embed-section')
    expect(preview.media).toEqual({ kind: 'tile', type: 'youtube' })
  })
})
