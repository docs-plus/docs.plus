import {
  buildHubSectionOptions,
  filterHubSectionOptions,
  resolveFloatingHeadingTitle,
  stepHubOptionIndex
} from './floatingHubModel'

describe('floatingHubModel', () => {
  it('builds document chat + section options annotated with open and shaded tray state', () => {
    const options = buildHubSectionOptions({
      workspaceId: 'doc-1',
      docTitle: 'Launch Plan',
      headings: [
        { id: 'doc-1', text: 'Ignored duplicate', level: 1 },
        { id: 'h-1', text: 'Architecture', level: 2 },
        { id: 'h-2', text: '', level: 3 }
      ],
      allRooms: [
        { headingId: 'doc-1', shaded: false },
        { headingId: 'h-1', shaded: true }
      ]
    })

    expect(options).toEqual([
      { id: 'doc-1', title: 'Launch Plan', isDocumentChat: true, windowState: 'open' },
      { id: 'h-1', title: 'Architecture', isDocumentChat: false, windowState: 'shaded' },
      { id: 'h-2', title: 'Heading 3', isDocumentChat: false, windowState: null }
    ])
  })

  it('filters options case-insensitively and matches "document chat" against the workspace row', () => {
    const options = buildHubSectionOptions({
      workspaceId: 'doc-1',
      docTitle: 'Launch Plan',
      headings: [{ id: 'h-1', text: 'Architecture', level: 2 }],
      allRooms: []
    })

    expect(filterHubSectionOptions(options, 'ARCH').map((o) => o.id)).toEqual(['h-1'])
    expect(filterHubSectionOptions(options, 'document chat').map((o) => o.id)).toEqual(['doc-1'])
    expect(filterHubSectionOptions(options, '   ').map((o) => o.id)).toEqual(['doc-1', 'h-1'])
  })

  it('wraps ArrowDown/ArrowUp and jumps Home/End cleanly', () => {
    expect(stepHubOptionIndex(0, 'ArrowDown', 3)).toBe(1)
    expect(stepHubOptionIndex(2, 'ArrowDown', 3)).toBe(0)
    expect(stepHubOptionIndex(0, 'ArrowUp', 3)).toBe(2)
    expect(stepHubOptionIndex(2, 'Home', 3)).toBe(0)
    expect(stepHubOptionIndex(0, 'End', 3)).toBe(2)
    expect(stepHubOptionIndex(0, 'Escape', 3)).toBeNull()
    expect(stepHubOptionIndex(0, 'ArrowDown', 0)).toBeNull()
  })

  it('resolves document titles, fallback heading paths, and default section label without an editor', () => {
    expect(
      resolveFloatingHeadingTitle({
        editor: null,
        headingId: 'doc-1',
        fallbackPath: [],
        workspaceId: 'doc-1',
        docTitle: 'Launch Plan'
      })
    ).toBe('Launch Plan')

    expect(
      resolveFloatingHeadingTitle({
        editor: null,
        headingId: 'h-1',
        fallbackPath: [{ id: 'h-1', text: 'Cached Title' }],
        workspaceId: 'doc-1',
        docTitle: 'Launch Plan'
      })
    ).toBe('Cached Title')

    expect(
      resolveFloatingHeadingTitle({
        editor: null,
        headingId: 'h-2',
        fallbackPath: [],
        workspaceId: 'doc-1',
        docTitle: 'Launch Plan'
      })
    ).toBe('Section chat')
  })
})
