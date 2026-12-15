import { getSchema, Mark } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Heading from '@tiptap/extension-heading'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'

import { findTextAnchorBlockPos } from './findTextAnchorBlockPos'

const Bold = Mark.create({ name: 'bold' })
const Hyperlink = Mark.create({
  name: 'hyperlink',
  addAttributes: () => ({ href: { default: null } })
})
const InlineCode = Mark.create({ name: 'code' })

const schema = getSchema([Document, Heading, Paragraph, Text, Bold, Hyperlink, InlineCode])

const makeDoc = () =>
  schema.nodeFromJSON({
    type: 'doc',
    content: [
      {
        type: 'heading',
        attrs: { level: 1 },
        content: [{ type: 'text', text: 'Document Title' }]
      },
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'A plain paragraph with unstyled words.' }]
      },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Read the ' },
          { type: 'text', text: 'release notes', marks: [{ type: 'bold' }] },
          { type: 'text', text: ' at ' },
          {
            type: 'text',
            text: 'docs.plus',
            marks: [{ type: 'hyperlink', attrs: { href: 'https://docs.plus' } }]
          },
          { type: 'text', text: ' or run ' },
          { type: 'text', text: 'bun check', marks: [{ type: 'code' }] },
          { type: 'text', text: ' locally.' }
        ]
      }
    ]
  })

describe('findTextAnchorBlockPos', () => {
  it('finds a plain text quote in its containing textblock', () => {
    const doc = makeDoc()
    const pos = findTextAnchorBlockPos(doc, 'unstyled words')
    expect(pos).not.toBeNull()
    expect(doc.nodeAt(pos!)?.textContent).toBe('A plain paragraph with unstyled words.')
  })

  it('finds a quote that crosses bold, hyperlink, and inline code marks', () => {
    const doc = makeDoc()
    const quote = 'the release notes at docs.plus or run bun check locally'
    const pos = findTextAnchorBlockPos(doc, quote)
    expect(pos).not.toBeNull()
    expect(doc.nodeAt(pos!)?.textContent).toBe(
      'Read the release notes at docs.plus or run bun check locally.'
    )
  })

  it('returns null when the quote is empty or does not match any block', () => {
    const doc = makeDoc()
    expect(findTextAnchorBlockPos(doc, '   ')).toBeNull()
    expect(findTextAnchorBlockPos(doc, 'text that does not exist')).toBeNull()
  })
})
