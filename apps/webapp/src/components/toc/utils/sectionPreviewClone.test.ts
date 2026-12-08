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

describe('buildSectionPreview maxBlocks cap', () => {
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

  function mountLongSection(headingId: string, bodyParagraphCount: number) {
    const paragraphs = Array.from(
      { length: bodyParagraphCount },
      (_, index) => `<p>Block ${index + 1}</p>`
    ).join('')
    mountEditorDom(`<h2 data-toc-id="${headingId}">Long section</h2>${paragraphs}`)
  }

  it('caps cloned blocks at 16 by default for sections with more than 16 blocks', () => {
    mountLongSection('long-section', 22)

    const preview = buildSectionPreview('long-section')
    const clonedCount = (preview.heading ? 1 : 0) + (preview.body?.children.length ?? 0)

    expect(preview.heading?.textContent).toBe('Long section')
    expect(clonedCount).toBe(16)
    expect(preview.body?.children.length).toBe(15)
    expect(preview.body?.textContent).toContain('Block 15')
    expect(preview.body?.textContent).not.toContain('Block 16')
  })

  it('applies custom maxBlocks overrides including heading-only and zero bounds', () => {
    mountLongSection('custom-cap-section', 22)

    const smaller = buildSectionPreview('custom-cap-section', { maxBlocks: 4 })
    expect(smaller.heading?.textContent).toBe('Long section')
    expect(smaller.body?.children.length).toBe(3)
    expect(smaller.body?.textContent).toContain('Block 3')
    expect(smaller.body?.textContent).not.toContain('Block 4')

    const larger = buildSectionPreview('custom-cap-section', { maxBlocks: 20 })
    expect(larger.body?.children.length).toBe(19)
    expect(larger.body?.textContent).toContain('Block 19')
    expect(larger.body?.textContent).not.toContain('Block 20')

    const headingOnly = buildSectionPreview('custom-cap-section', { maxBlocks: 1 })
    expect(headingOnly.heading?.textContent).toBe('Long section')
    expect(headingOnly.body).toBeNull()

    const empty = buildSectionPreview('custom-cap-section', { maxBlocks: 0 })
    expect(empty).toEqual({ heading: null, body: null, media: null })
  })
})
