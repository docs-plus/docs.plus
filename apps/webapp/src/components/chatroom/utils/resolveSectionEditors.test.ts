import {
  findHeadingIdForPos,
  formatSectionEditorsLabel,
  formatSectionEditorsTooltip,
  type SectionRange
} from './resolveSectionEditors'

const OUTLINE: SectionRange[] = [
  { id: 'h-title', pos: 0, sectionTo: 500 },
  { id: 'h-intro', pos: 20, sectionTo: 200 },
  { id: 'h-nested', pos: 80, sectionTo: 150 },
  { id: 'h-wrap', pos: 201, sectionTo: 500 }
]

describe('findHeadingIdForPos', () => {
  it('maps a position to its innermost owning heading', () => {
    expect(findHeadingIdForPos(OUTLINE, 5)).toBe('h-title')
    expect(findHeadingIdForPos(OUTLINE, 45)).toBe('h-intro')
    expect(findHeadingIdForPos(OUTLINE, 100)).toBe('h-nested')
    expect(findHeadingIdForPos(OUTLINE, 180)).toBe('h-intro')
    expect(findHeadingIdForPos(OUTLINE, 250)).toBe('h-wrap')
  })

  it('handles heading boundary positions and invalid offsets', () => {
    expect(findHeadingIdForPos(OUTLINE, 80)).toBe('h-nested')
    expect(findHeadingIdForPos(OUTLINE, 150)).toBe('h-nested')
    expect(findHeadingIdForPos(OUTLINE, 151)).toBe('h-intro')
    expect(findHeadingIdForPos(OUTLINE, -1)).toBeNull()
    expect(findHeadingIdForPos(OUTLINE, Number.NaN)).toBeNull()
    expect(findHeadingIdForPos(OUTLINE, 600)).toBeNull()
  })
})

describe('section editor label formatting', () => {
  it('formats 0, 1, 2, and 3+ editors concisely', () => {
    expect(formatSectionEditorsLabel([])).toBe('')
    expect(formatSectionEditorsLabel([{ id: '1', name: 'Alice', color: '#111' }])).toBe(
      'Alice editing'
    )
    expect(
      formatSectionEditorsLabel([
        { id: '1', name: 'Alice', color: '#111' },
        { id: '2', name: 'Bob', color: '#222' }
      ])
    ).toBe('Alice, Bob editing')
    expect(
      formatSectionEditorsLabel([
        { id: '1', name: 'Alice', color: '#111' },
        { id: '2', name: 'Bob', color: '#222' },
        { id: '3', name: 'Carol', color: '#333' }
      ])
    ).toBe('Alice +2 editing')
  })

  it('formats full tooltip copy', () => {
    expect(formatSectionEditorsTooltip([{ id: '1', name: 'Alice', color: '#111' }])).toBe(
      'Alice is editing this section'
    )
    expect(
      formatSectionEditorsTooltip([
        { id: '1', name: 'Alice', color: '#111' },
        { id: '2', name: 'Bob', color: '#222' }
      ])
    ).toBe('Alice and Bob are editing this section')
    expect(
      formatSectionEditorsTooltip([
        { id: '1', name: 'Alice', color: '#111' },
        { id: '2', name: 'Bob', color: '#222' },
        { id: '3', name: 'Carol', color: '#333' }
      ])
    ).toBe('Alice, Bob, Carol are editing this section')
  })
})
