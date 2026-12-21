import type { Editor } from '@tiptap/core'
import { Schema } from '@tiptap/pm/model'

import { copySectionToClipboard, serializeSectionSlice } from './copySectionSlice'

/**
 * Schema mirroring docs.plus TipTap DOM output:
 * - UniqueID renders `data-toc-id` (and we also test raw `toc-id`) on headings, links, and tables.
 * - CodeBlock renders `<pre><code class="language-...">`.
 * - Tables render `<table><tbody><tr><th>/<td>`.
 */
const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: {
      group: 'block',
      content: 'inline*',
      toDOM: () => ['p', 0]
    },
    heading: {
      group: 'block',
      content: 'inline*',
      attrs: {
        level: { default: 1 },
        'toc-id': { default: null },
        rawTocId: { default: null },
        padMark: { default: null }
      },
      toDOM: (node) => {
        const attrs: Record<string, string> = {}
        if (node.attrs['toc-id']) attrs['data-toc-id'] = String(node.attrs['toc-id'])
        if (node.attrs.rawTocId) attrs['toc-id'] = String(node.attrs.rawTocId)
        if (node.attrs.padMark) attrs['data-docsplus-pad'] = String(node.attrs.padMark)
        return [`h${node.attrs.level}`, attrs, 0]
      }
    },
    codeBlock: {
      group: 'block',
      content: 'text*',
      code: true,
      attrs: { language: { default: null } },
      toDOM: (node) => [
        'pre',
        ['code', node.attrs.language ? { class: `language-${node.attrs.language}` } : {}, 0]
      ]
    },
    blockquote: {
      group: 'block',
      content: 'block+',
      toDOM: () => ['blockquote', 0]
    },
    bulletList: {
      group: 'block',
      content: 'listItem+',
      toDOM: () => ['ul', 0]
    },
    orderedList: {
      group: 'block',
      content: 'listItem+',
      attrs: { start: { default: 1 } },
      toDOM: (node) => ['ol', node.attrs.start !== 1 ? { start: String(node.attrs.start) } : {}, 0]
    },
    listItem: {
      content: 'block+',
      toDOM: () => ['li', 0]
    },
    taskList: {
      group: 'block',
      content: 'taskItem+',
      toDOM: () => ['ul', { 'data-type': 'taskList' }, 0]
    },
    taskItem: {
      content: 'block+',
      attrs: { checked: { default: false } },
      toDOM: (node) => ['li', { 'data-checked': String(Boolean(node.attrs.checked)) }, 0]
    },
    table: {
      group: 'block',
      content: 'tableRow+',
      attrs: { 'toc-id': { default: null } },
      toDOM: (node) => [
        'table',
        node.attrs['toc-id'] ? { 'data-toc-id': String(node.attrs['toc-id']) } : {},
        ['tbody', 0]
      ]
    },
    tableRow: {
      content: '(tableHeader | tableCell)+',
      toDOM: () => ['tr', 0]
    },
    tableHeader: {
      content: 'block+',
      toDOM: () => ['th', 0]
    },
    tableCell: {
      content: 'block+',
      toDOM: () => ['td', 0]
    },
    horizontalRule: {
      group: 'block',
      atom: true,
      toDOM: () => ['hr']
    },
    hardBreak: {
      group: 'inline',
      inline: true,
      atom: true,
      toDOM: () => ['br']
    },
    image: {
      group: 'inline',
      inline: true,
      atom: true,
      attrs: {
        src: { default: '' },
        alt: { default: null }
      },
      toDOM: (node) => [
        'img',
        {
          src: String(node.attrs.src ?? ''),
          ...(node.attrs.alt ? { alt: String(node.attrs.alt) } : {})
        }
      ]
    },
    video: {
      group: 'block',
      atom: true,
      attrs: {
        src: { default: '' },
        caption: { default: null }
      },
      toDOM: (node) => ['video', { src: String(node.attrs.src ?? '') }]
    },
    text: { group: 'inline' }
  },
  marks: {
    strong: { toDOM: () => ['strong', 0] },
    inlineCode: { toDOM: () => ['code', 0] },
    hyperlink: {
      attrs: {
        href: { default: '' },
        'toc-id': { default: null }
      },
      toDOM: (mark) => {
        const attrs: Record<string, string> = { href: String(mark.attrs.href ?? '') }
        if (mark.attrs['toc-id']) {
          attrs['data-toc-id'] = String(mark.attrs['toc-id'])
          attrs['toc-id'] = String(mark.attrs['toc-id'])
        }
        return ['a', attrs, 0]
      }
    }
  }
})

function buildSampleDoc() {
  const linkMark = schema.marks.hyperlink.create({
    href: 'https://docs.plus',
    'toc-id': 'link-id-1'
  })
  const codeMark = schema.marks.inlineCode.create()

  return schema.node('doc', null, [
    schema.node('heading', { level: 1, 'toc-id': 'h-title' }, [schema.text('Document Title')]),
    schema.node(
      'heading',
      { level: 2, 'toc-id': 'h-sec', rawTocId: 'raw-h-sec', padMark: 'pad-1' },
      [schema.text('Architecture')]
    ),
    schema.node('paragraph', null, [
      schema.text('See '),
      schema.text('docs.plus', [linkMark]),
      schema.text(' and run '),
      schema.text('bun test', [codeMark]),
      schema.text('.')
    ]),
    schema.node('codeBlock', { language: 'mermaid' }, [schema.text('flowchart TD\n  A --> B')]),
    schema.node('table', { 'toc-id': 'tbl-id-1' }, [
      schema.node('tableRow', null, [
        schema.node('tableHeader', null, [schema.node('paragraph', null, [schema.text('Layer')])]),
        schema.node('tableHeader', null, [schema.node('paragraph', null, [schema.text('Owner')])])
      ]),
      schema.node('tableRow', null, [
        schema.node('tableCell', null, [schema.node('paragraph', null, [schema.text('Webapp')])]),
        schema.node('tableCell', null, [schema.node('paragraph', null, [schema.text('Client')])])
      ])
    ]),
    schema.node('bulletList', null, [
      schema.node('listItem', null, [schema.node('paragraph', null, [schema.text('Alpha')])]),
      schema.node('listItem', null, [schema.node('paragraph', null, [schema.text('Beta')])])
    ]),
    schema.node('heading', { level: 3, 'toc-id': 'h-sub' }, [schema.text('Sub-section')]),
    schema.node('paragraph', null, [schema.text('Nested body text')]),
    schema.node('heading', { level: 2, 'toc-id': 'h-next' }, [schema.text('Next sibling')]),
    schema.node('paragraph', null, [schema.text('Outside content')])
  ])
}

describe('copySectionSlice', () => {
  it('strips toc-id and data-toc-id from headings, links, and tables, omits data-docsplus-pad, and preserves Mermaid and Markdown', () => {
    const doc = buildSampleDoc()

    // Inject view-like decoration DOM into document.body to prove serialization never scrapes DOM.
    const fakeView = document.createElement('div')
    fakeView.innerHTML =
      '<del class="history-diff-removed">deleted</del>' +
      '<div class="heading-fold-crinkle">fold</div>' +
      '<span class="hyperlink-icon">icon</span>' +
      '<div class="history-section-boundary">boundary</div>'
    document.body.appendChild(fakeView)

    try {
      const result = serializeSectionSlice(doc, schema, 'h-sec', false)
      expect(result).not.toBeNull()
      expect(result?.headingText).toBe('Architecture')

      const html = result!.html
      expect(html).not.toContain('data-toc-id')
      expect(html).not.toContain('toc-id')
      expect(html).not.toContain('data-docsplus-pad')
      expect(html).not.toContain('<del')
      expect(html).not.toContain('heading-fold-crinkle')
      expect(html).not.toContain('hyperlink-icon')
      expect(html).not.toContain('history-section-boundary')

      // Preserves structure & Mermaid code block cleanly.
      expect(html).toContain('<h2>Architecture</h2>')
      expect(html).toContain('<a href="https://docs.plus">docs.plus</a>')
      expect(html).toContain(
        '<pre><code class="language-mermaid">flowchart TD\n  A --&gt; B</code></pre>'
      )
      expect(html).toContain('<table>')
      expect(html).not.toContain('Sub-section')
      expect(html).not.toContain('Next sibling')

      // Clean Markdown plain text output.
      expect(result!.text).toContain('## Architecture')
      expect(result!.text).toContain('See [docs.plus](https://docs.plus) and run `bun test`.')
      expect(result!.text).toContain('```mermaid\nflowchart TD\n  A --> B\n```')
      expect(result!.text).toContain('| Layer | Owner |\n| --- | --- |\n| Webapp | Client |')
      expect(result!.text).toContain('- Alpha\n- Beta')
      expect(result!.text).not.toContain('Sub-section')
      expect(result!.text).not.toContain('Outside content')
    } finally {
      fakeView.remove()
    }
  })

  it('respects includeSubheadings=true vs false and strips toc-id from child sub-headings', () => {
    const doc = buildSampleDoc()

    const flat = serializeSectionSlice(doc, schema, 'h-sec', false)!
    const nested = serializeSectionSlice(doc, schema, 'h-sec', true)!

    expect(flat.html).not.toContain('Sub-section')
    expect(flat.text).not.toContain('Nested body text')

    expect(nested.html).toContain('<h3>Sub-section</h3>')
    expect(nested.html).toContain('Nested body text')
    expect(nested.html).not.toContain('data-toc-id')
    expect(nested.html).not.toContain('Next sibling')

    expect(nested.text).toContain('### Sub-section')
    expect(nested.text).toContain('Nested body text')
    expect(nested.text).not.toContain('Next sibling')
  })

  it('returns null when toc-id is missing or duplicated', () => {
    const doc = buildSampleDoc()
    expect(serializeSectionSlice(doc, schema, 'non-existent', false)).toBeNull()
    expect(serializeSectionSlice(doc, schema, '', false)).toBeNull()

    const duplicateDoc = schema.node('doc', null, [
      schema.node('heading', { level: 2, 'toc-id': 'dup-id' }, [schema.text('First')]),
      schema.node('paragraph', null, [schema.text('One')]),
      schema.node('heading', { level: 2, 'toc-id': 'dup-id' }, [schema.text('Second')])
    ])
    expect(serializeSectionSlice(duplicateDoc, schema, 'dup-id', true)).toBeNull()
  })

  it('serializes blockquote, ordered/task lists, horizontalRule, hardBreak, rejects data:/blob:/javascript: URIs, and escapes Markdown link hrefs', () => {
    const escapedLink = schema.marks.hyperlink.create({
      href: 'https://example.com/my spec (v1).pdf'
    })
    const unsafeJsLink = schema.marks.hyperlink.create({
      href: 'javascript:alert(1)'
    })
    const unsafeTabJsLink = schema.marks.hyperlink.create({
      href: 'java\tscript:alert(2)'
    })

    const richDoc = schema.node('doc', null, [
      schema.node('heading', { level: 2, 'toc-id': 'h-rich' }, [schema.text('Rich Blocks')]),
      schema.node('paragraph', null, [
        schema.text('Line one'),
        schema.node('hardBreak'),
        schema.text('Read '),
        schema.text('the spec', [escapedLink]),
        schema.text(' and '),
        schema.text('unsafe link', [unsafeJsLink]),
        schema.text(' and '),
        schema.text('smuggled', [unsafeTabJsLink])
      ]),
      schema.node('blockquote', null, [
        schema.node('paragraph', null, [schema.text('Quoted insight')])
      ]),
      schema.node('orderedList', { start: 3 }, [
        schema.node('listItem', null, [schema.node('paragraph', null, [schema.text('Third')])]),
        schema.node('listItem', null, [schema.node('paragraph', null, [schema.text('Fourth')])])
      ]),
      schema.node('taskList', null, [
        schema.node('taskItem', { checked: true }, [
          schema.node('paragraph', null, [schema.text('Shipped')])
        ]),
        schema.node('taskItem', { checked: false }, [
          schema.node('paragraph', null, [schema.text('Pending')])
        ])
      ]),
      schema.node('horizontalRule'),
      schema.node('paragraph', null, [
        schema.node('image', {
          src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
          alt: 'Inline diagram'
        }),
        schema.text(' '),
        schema.node('image', {
          src: 'blob:https://docs.plus/1234-5678',
          alt: ''
        }),
        schema.text(' '),
        schema.node('image', {
          src: 'https://cdn.docs.plus/img (1).png',
          alt: 'Remote'
        })
      ]),
      schema.node('video', {
        src: 'blob:https://docs.plus/video-blob',
        caption: 'Local clip'
      }),
      schema.node('video', {
        src: 'data:video/mp4;base64,AAAA',
        caption: null
      })
    ])

    const serialized = serializeSectionSlice(richDoc, schema, 'h-rich', false)!
    expect(serialized).not.toBeNull()

    const { text } = serialized
    expect(text).toContain('Line one\nRead [the spec](https://example.com/my%20spec%20(v1%29.pdf)')
    expect(text).toContain('and unsafe link and smuggled')
    expect(text).not.toContain('javascript:')
    expect(text).not.toContain('java\tscript:')
    expect(text).toContain('> Quoted insight')
    expect(text).toContain('3. Third\n4. Fourth')
    expect(text).toContain('- [x] Shipped\n- [ ] Pending')
    expect(text).toContain('\n\n---\n\n')
    expect(text).toContain('Inline diagram')
    expect(text).toContain('![Remote](https://cdn.docs.plus/img%20(1%29.png)')
    expect(text).toContain('Local clip')
    expect(text).not.toContain('data:image/')
    expect(text).not.toContain('data:video/')
    expect(text).not.toContain('blob:')
  })

  it('writes rich ClipboardItem when supported, falls back to plain text, and handles unavailable/failed states', async () => {
    const doc = buildSampleDoc()
    const fakeEditor = {
      isDestroyed: false,
      state: { doc },
      schema
    } as unknown as Editor

    const originalClipboard = navigator.clipboard
    const originalClipboardItem = (globalThis as { ClipboardItem?: typeof ClipboardItem })
      .ClipboardItem
    const originalExecCommand = document.execCommand

    const writeMock = jest.fn().mockResolvedValue(undefined)
    const writeTextMock = jest.fn().mockResolvedValue(undefined)
    const createdItems: Record<string, Blob>[] = []

    class FakeClipboardItem {
      constructor(public readonly items: Record<string, Blob>) {
        createdItems.push(items)
      }
    }

    try {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { write: writeMock, writeText: writeTextMock }
      })
      ;(globalThis as { ClipboardItem?: unknown }).ClipboardItem = FakeClipboardItem

      await expect(copySectionToClipboard(fakeEditor, 'h-sec', false)).resolves.toBe('rich')
      expect(writeMock).toHaveBeenCalledTimes(1)
      expect(createdItems).toHaveLength(1)
      expect(Object.keys(createdItems[0])).toEqual(['text/html', 'text/plain'])

      // Rich write throws -> falls back cleanly to plain text.
      writeMock.mockRejectedValueOnce(new Error('ClipboardItem denied'))
      await expect(copySectionToClipboard(fakeEditor, 'h-sec', false)).resolves.toBe('plain')
      expect(writeTextMock).toHaveBeenCalledTimes(1)
      expect(writeTextMock.mock.calls[0][0]).toContain('## Architecture')

      // Missing section returns 'unavailable' without touching clipboard.
      await expect(copySectionToClipboard(fakeEditor, 'missing-id', false)).resolves.toBe(
        'unavailable'
      )

      // Both rich and plain fail (and legacy execCommand returns false) -> 'failed'.
      writeMock.mockRejectedValueOnce(new Error('denied'))
      writeTextMock.mockRejectedValueOnce(new Error('denied'))
      const execSpy = jest.fn(() => false)
      document.execCommand = execSpy
      await expect(copySectionToClipboard(fakeEditor, 'h-sec', false)).resolves.toBe('failed')
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: originalClipboard
      })
      ;(globalThis as { ClipboardItem?: unknown }).ClipboardItem = originalClipboardItem
      document.execCommand = originalExecCommand
    }
  })

  it('escapes backslashes before pipes in table cells', () => {
    const doc = schema.node('doc', null, [
      schema.node('heading', { level: 2, 'toc-id': 'h-esc' }, [schema.text('Escaping')]),
      schema.node('table', null, [
        schema.node('tableRow', null, [
          schema.node('tableCell', null, [schema.node('paragraph', null, [schema.text('a\\b|c')])]),
          schema.node('tableCell', null, [
            schema.node('paragraph', null, [schema.text('foo\\|bar')])
          ])
        ])
      ])
    ])

    const result = serializeSectionSlice(doc, schema, 'h-esc', false)
    expect(result).not.toBeNull()
    expect(result!.text).toContain('| a\\\\b\\|c | foo\\\\\\|bar |')
  })
})
