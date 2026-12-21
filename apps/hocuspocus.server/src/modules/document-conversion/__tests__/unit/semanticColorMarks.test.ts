import {
  SEMANTIC_DOC_COLORS,
  SEMANTIC_HIGHLIGHT_HEX,
  SEMANTIC_TEXT_COLOR_HEX
} from '@docs.plus/doc-diff/semanticColors'
import { TiptapTransformer } from '@hocuspocus/transformer'
import { describe, expect, test } from 'bun:test'
import JSZip from 'jszip'
import { parseHTML } from 'linkedom'

import { migrationExtensions } from '../../../../lib/migration-extensions'
import { parseDocumentHtml, renderDocumentHtml } from '../../domain/documentHtml'
import { exportDocx } from '../../domain/docxExport'
import { exportMarkdown } from '../../domain/markdownExport'
import { exportOdt } from '../../domain/odtExport'
import type { TiptapDocJson } from '../../types'

const sampleColorDoc: TiptapDocJson = {
  type: 'doc',
  content: [
    {
      type: 'heading',
      attrs: { level: 1, 'toc-id': 'h-title' },
      content: [{ type: 'text', text: 'Semantic colors' }]
    },
    {
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: 'red ink',
          marks: [{ type: 'textStyle', attrs: { color: 'red' } }]
        },
        { type: 'text', text: ' ' },
        {
          type: 'text',
          text: 'blue bg',
          marks: [{ type: 'highlight', attrs: { color: 'blue' } }]
        },
        { type: 'text', text: ' ' },
        {
          type: 'text',
          text: 'combo',
          marks: [
            { type: 'highlight', attrs: { color: 'yellow' } },
            { type: 'textStyle', attrs: { color: 'purple' } }
          ]
        },
        { type: 'text', text: ' ' },
        {
          type: 'text',
          text: 'legacy highlight',
          marks: [{ type: 'highlight', attrs: { color: null } }]
        }
      ]
    }
  ]
}

describe('semantic textStyle and highlight schema & conversion lockstep', () => {
  test('TiptapTransformer round-trips textStyle and multi-color highlight through migrationExtensions', () => {
    const ydoc = TiptapTransformer.toYdoc(sampleColorDoc, 'default', migrationExtensions)
    const roundTripped = TiptapTransformer.fromYdoc(ydoc, 'default') as TiptapDocJson

    const paragraph = roundTripped.content?.[1]
    expect(paragraph?.type).toBe('paragraph')
    expect(paragraph?.content).toEqual([
      {
        type: 'text',
        text: 'red ink',
        marks: [{ type: 'textStyle', attrs: { color: 'red' } }]
      },
      { type: 'text', text: ' ' },
      {
        type: 'text',
        text: 'blue bg',
        marks: [{ type: 'highlight', attrs: { color: 'blue' } }]
      },
      { type: 'text', text: ' ' },
      {
        type: 'text',
        text: 'combo',
        marks: [
          { type: 'textStyle', attrs: { color: 'purple' } },
          { type: 'highlight', attrs: { color: 'yellow' } }
        ]
      },
      { type: 'text', text: ' ' },
      {
        type: 'text',
        text: 'legacy highlight',
        marks: [{ type: 'highlight', attrs: { color: null } }]
      }
    ])
  })

  test('HTML and DOCX serialization emit hex styles without color: inherit and preserve nested text color', async () => {
    const html = await renderDocumentHtml(sampleColorDoc, 'Semantic colors', null, null)
    expect(html).not.toContain('color: inherit')

    const { document } = parseHTML(html)
    const spans = Array.from(document.querySelectorAll('span')) as Array<{
      getAttribute: (name: string) => string | null
      textContent: string | null
    }>
    const marks = Array.from(document.querySelectorAll('mark')) as Array<{
      getAttribute: (name: string) => string | null
      textContent: string | null
    }>

    expect(spans).toHaveLength(2)
    expect(spans[0].getAttribute('data-text-color')).toBe('red')
    expect(spans[0].getAttribute('style')).toBe(`color: ${SEMANTIC_TEXT_COLOR_HEX.red}`)
    expect(spans[0].textContent).toBe('red ink')

    expect(spans[1].getAttribute('data-text-color')).toBe('purple')
    expect(spans[1].getAttribute('style')).toBe(`color: ${SEMANTIC_TEXT_COLOR_HEX.purple}`)
    expect(spans[1].textContent).toBe('combo')

    expect(marks).toHaveLength(3)
    expect(marks[0].getAttribute('data-color')).toBe('blue')
    expect(marks[0].getAttribute('style')).toBe(`background-color: ${SEMANTIC_HIGHLIGHT_HEX.blue}`)
    expect(marks[0].textContent).toBe('blue bg')

    expect(marks[1].getAttribute('data-color')).toBe('yellow')
    expect(marks[1].getAttribute('style')).toBe(
      `background-color: ${SEMANTIC_HIGHLIGHT_HEX.yellow}`
    )
    expect(marks[1].textContent).toBe('combo')

    expect(marks[2].getAttribute('data-color')).toBeNull()
    expect(marks[2].getAttribute('style')).toBe(
      `background-color: ${SEMANTIC_HIGHLIGHT_HEX.yellow}`
    )
    expect(marks[2].textContent).toBe('legacy highlight')

    const docx = await exportDocx(sampleColorDoc, 'Semantic colors', null, null)
    const zip = await JSZip.loadAsync(docx)
    const documentXml = (await zip.file('word/document.xml')!.async('string')).toLowerCase()

    // Nested yellow highlight + purple text color must keep BOTH purple ink and yellow shading
    // in the same Word run (would lose shading if `<mark>` wrapped `<span>`, or collapse ink
    // to 000000 if `<mark>` emitted `color: inherit`).
    expect(documentXml).toContain(SEMANTIC_TEXT_COLOR_HEX.red.slice(1))
    expect(documentXml).toContain(SEMANTIC_HIGHLIGHT_HEX.blue.slice(1))
    const comboRun = documentXml.match(/<w:r>[\s\S]*?combo[\s\S]*?<\/w:r>/)?.[0] ?? ''
    expect(comboRun).toContain(`w:val="${SEMANTIC_TEXT_COLOR_HEX.purple.slice(1)}"`)
    expect(comboRun).toContain(`w:fill="${SEMANTIC_HIGHLIGHT_HEX.yellow.slice(1)}"`)

    const legacyRun = documentXml.match(/<w:r>[\s\S]*?legacy highlight[\s\S]*?<\/w:r>/)?.[0] ?? ''
    expect(legacyRun).toContain(`w:fill="${SEMANTIC_HIGHLIGHT_HEX.yellow.slice(1)}"`)
  })

  test('parseDocumentHtml snaps semantic attributes and export hexes while dropping plain spans, untrusted color attrs, and invalid colors', () => {
    const html = [
      `<p>`,
      `<span data-text-color="green">attr-green</span>`,
      `<span style="color: ${SEMANTIC_TEXT_COLOR_HEX.orange.toUpperCase()}">hex-orange</span>`,
      `<span style="color: rgb(20, 92, 194)">rgb-blue</span>`,
      `<span>plain-span</span>`,
      `<span color="red">untrusted-attr</span>`,
      `<span style="color: #123456">unknown-color</span>`,
      `<mark data-color="pink">attr-pink</mark>`,
      `<mark style="background-color: ${SEMANTIC_HIGHLIGHT_HEX.green}">hex-green-bg</mark>`,
      `<mark color="evil">untrusted-mark</mark>`,
      `<mark style="background-color: #999999">unknown-bg</mark>`,
      `<mark>legacy-mark</mark>`,
      `</p>`
    ].join('')

    const parsed = parseDocumentHtml(html)
    const content = parsed.content?.[0]?.content ?? []

    expect(content).toEqual([
      {
        type: 'text',
        text: 'attr-green',
        marks: [{ type: 'textStyle', attrs: { color: 'green' } }]
      },
      {
        type: 'text',
        text: 'hex-orange',
        marks: [{ type: 'textStyle', attrs: { color: 'orange' } }]
      },
      { type: 'text', text: 'rgb-blue', marks: [{ type: 'textStyle', attrs: { color: 'blue' } }] },
      { type: 'text', text: 'plain-spanuntrusted-attrunknown-color' },
      { type: 'text', text: 'attr-pink', marks: [{ type: 'highlight', attrs: { color: 'pink' } }] },
      {
        type: 'text',
        text: 'hex-green-bg',
        marks: [{ type: 'highlight', attrs: { color: 'green' } }]
      },
      {
        type: 'text',
        text: 'untrusted-markunknown-bglegacy-mark',
        marks: [{ type: 'highlight', attrs: { color: null } }]
      }
    ])
  })

  test('exportMarkdown serializes semantic textStyle/highlight tags and legacy ==text==', () => {
    const md = exportMarkdown(sampleColorDoc)

    expect(md).toContain('# Semantic colors')
    expect(md).toContain(
      '<span data-text-color="red">red ink</span> <mark data-color="blue">blue bg</mark> <span data-text-color="purple"><mark data-color="yellow">combo</mark></span> ==legacy highlight=='
    )
  })

  test('exportOdt emits Highlight_<hue> and TextColor_<hue> automatic styles and preserves legacy #ffff00', async () => {
    const odt = exportOdt(sampleColorDoc, 'Semantic colors')
    const zip = await JSZip.loadAsync(odt)
    const contentXml = await zip.file('content.xml')!.async('string')
    const stylesXml = await zip.file('styles.xml')!.async('string')

    for (const hue of SEMANTIC_DOC_COLORS) {
      expect(contentXml).toContain(
        `<style:style style:name="Highlight_${hue}" style:family="text"><style:text-properties fo:background-color="${SEMANTIC_HIGHLIGHT_HEX[hue]}"/></style:style>`
      )
      expect(contentXml).toContain(
        `<style:style style:name="TextColor_${hue}" style:family="text"><style:text-properties fo:color="${SEMANTIC_TEXT_COLOR_HEX[hue]}"/></style:style>`
      )
    }

    expect(stylesXml).toContain(
      `<style:style style:name="Highlight" style:family="text"><style:text-properties fo:background-color="#ffff00"/></style:style>`
    )
    expect(contentXml).toContain('<text:span text:style-name="TextColor_red">red ink</text:span>')
    expect(contentXml).toContain('<text:span text:style-name="Highlight_blue">blue bg</text:span>')
    expect(contentXml).toContain(
      '<text:span text:style-name="TextColor_purple"><text:span text:style-name="Highlight_yellow">combo</text:span></text:span>'
    )
    expect(contentXml).toContain(
      '<text:span text:style-name="Highlight">legacy highlight</text:span>'
    )
  })

  test('legacy non-semantic highlight color falls back to default yellow in HTML, DOCX, ODT, and Markdown', async () => {
    const legacyDoc: TiptapDocJson = {
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 1, 'toc-id': 'h-legacy' },
          content: [{ type: 'text', text: 'Legacy' }]
        },
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'peach tint',
              marks: [{ type: 'highlight', attrs: { color: '#ffc078' } }]
            }
          ]
        }
      ]
    }

    const html = await renderDocumentHtml(legacyDoc, 'Legacy', null, null)
    const { document } = parseHTML(html)
    const mark = document.querySelector('mark') as {
      getAttribute: (name: string) => string | null
      textContent: string | null
    } | null
    expect(mark).not.toBeNull()
    expect(mark?.getAttribute('data-color')).toBeNull()
    expect(mark?.getAttribute('style')).toBe(`background-color: ${SEMANTIC_HIGHLIGHT_HEX.yellow}`)
    expect(mark?.textContent).toBe('peach tint')

    const docx = await exportDocx(legacyDoc, 'Legacy', null, null)
    const docxZip = await JSZip.loadAsync(docx)
    const documentXml = (await docxZip.file('word/document.xml')!.async('string')).toLowerCase()
    const run = documentXml.match(/<w:r>[\s\S]*?peach tint[\s\S]*?<\/w:r>/)?.[0] ?? ''
    expect(run).toContain(`w:fill="${SEMANTIC_HIGHLIGHT_HEX.yellow.slice(1)}"`)

    const odt = exportOdt(legacyDoc, 'Legacy')
    const odtZip = await JSZip.loadAsync(odt)
    const contentXml = await odtZip.file('content.xml')!.async('string')
    expect(contentXml).toContain('<text:span text:style-name="Highlight">peach tint</text:span>')

    const md = exportMarkdown(legacyDoc)
    expect(md).toContain('==peach tint==')
    expect(md).not.toContain('#ffc078')
  })

  test('adversarial stored mark color attrs fail closed across HTML, DOCX, ODT, and Markdown', async () => {
    const cssInjection = 'red; background: url(javascript:alert(1))'
    const attrBreakout = 'red" onclick="alert(1)'
    const adversarialDoc: TiptapDocJson = {
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 1, 'toc-id': 'h-adv' },
          content: [{ type: 'text', text: 'Adversarial' }]
        },
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'bad hl css',
              marks: [{ type: 'highlight', attrs: { color: cssInjection } }]
            },
            { type: 'text', text: ' ' },
            {
              type: 'text',
              text: 'bad hl attr',
              marks: [{ type: 'highlight', attrs: { color: attrBreakout } }]
            },
            { type: 'text', text: ' ' },
            {
              type: 'text',
              text: 'bad fg css',
              marks: [{ type: 'textStyle', attrs: { color: cssInjection } }]
            },
            { type: 'text', text: ' ' },
            {
              type: 'text',
              text: 'bad fg attr',
              marks: [{ type: 'textStyle', attrs: { color: attrBreakout } }]
            }
          ]
        }
      ]
    }

    const html = await renderDocumentHtml(adversarialDoc, 'Adversarial', null, null)
    expect(html.toLowerCase()).not.toContain('javascript:')
    expect(html.toLowerCase()).not.toContain('onclick')
    expect(html.toLowerCase()).not.toContain('url(')

    const { document } = parseHTML(html)
    const marks = Array.from(document.querySelectorAll('mark')) as Array<{
      getAttribute: (name: string) => string | null
    }>
    const spans = Array.from(document.querySelectorAll('span')) as Array<{
      getAttribute: (name: string) => string | null
    }>
    expect(marks).toHaveLength(2)
    for (const mark of marks) {
      expect(mark.getAttribute('data-color')).toBeNull()
      expect(mark.getAttribute('style')).toBe(`background-color: ${SEMANTIC_HIGHLIGHT_HEX.yellow}`)
    }
    expect(spans).toHaveLength(2)
    for (const span of spans) {
      expect(span.getAttribute('data-text-color')).toBeNull()
      expect(span.getAttribute('style')).toBeNull()
    }

    const docx = await exportDocx(adversarialDoc, 'Adversarial', null, null)
    const docxZip = await JSZip.loadAsync(docx)
    const documentXml = (await docxZip.file('word/document.xml')!.async('string')).toLowerCase()
    expect(documentXml).not.toContain('javascript:')
    expect(documentXml).not.toContain('onclick')
    const badHlRun = documentXml.match(/<w:r>[\s\S]*?bad hl css[\s\S]*?<\/w:r>/)?.[0] ?? ''
    expect(badHlRun).toContain(`w:fill="${SEMANTIC_HIGHLIGHT_HEX.yellow.slice(1)}"`)
    const badFgRun = documentXml.match(/<w:r>[\s\S]*?bad fg css[\s\S]*?<\/w:r>/)?.[0] ?? ''
    expect(badFgRun).not.toContain('<w:color')

    const odt = exportOdt(adversarialDoc, 'Adversarial')
    const odtZip = await JSZip.loadAsync(odt)
    const contentXml = await odtZip.file('content.xml')!.async('string')
    const bodyXml = contentXml.match(/<office:body>[\s\S]*<\/office:body>/)?.[0] ?? ''
    expect(contentXml.toLowerCase()).not.toContain('javascript:')
    expect(contentXml.toLowerCase()).not.toContain('onclick')
    expect(bodyXml).toContain('<text:span text:style-name="Highlight">bad hl css</text:span>')
    expect(bodyXml).toContain('<text:span text:style-name="Highlight">bad hl attr</text:span>')
    expect(bodyXml).toContain('bad fg css bad fg attr')
    expect(bodyXml).not.toContain('TextColor_')

    const md = exportMarkdown(adversarialDoc)
    expect(md.toLowerCase()).not.toContain('javascript:')
    expect(md.toLowerCase()).not.toContain('onclick')
    expect(md).toContain('==bad hl css== ==bad hl attr== bad fg css bad fg attr')
  })
})
