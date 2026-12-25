import { blockStyleOf } from './blockStyle'

describe('blockStyleOf', () => {
  it('treats the first line as Title even when the node is a heading', () => {
    expect(blockStyleOf(true, 'heading', { level: 1 })).toEqual({ kind: 'title' })
  })

  it('reads Normal from a paragraph, not a leftover heading attr', () => {
    expect(blockStyleOf(false, 'paragraph', { level: 3 })).toEqual({ kind: 'normal' })
  })

  it('reads Subtitle from the paragraph, not heading attrs', () => {
    expect(blockStyleOf(false, 'paragraph', { paragraphStyle: 'subtitle', level: 3 })).toEqual({
      kind: 'subtitle'
    })
  })

  it('reads a body heading', () => {
    expect(blockStyleOf(false, 'heading', { level: 2 })).toEqual({ kind: 'heading', level: 2 })
  })
})
