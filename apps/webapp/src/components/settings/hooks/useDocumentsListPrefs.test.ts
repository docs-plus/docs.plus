import { act, renderHook } from '@testing-library/react'

import { useDocumentsListPrefs } from './useDocumentsListPrefs'

describe('useDocumentsListPrefs', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
    const { result, unmount } = renderHook(() => useDocumentsListPrefs())
    act(() => {
      result.current.setListScope('all')
      result.current.setSortKey('updatedAt_desc')
    })
    unmount()
  })

  it('offers all four document scopes in order', () => {
    const { result } = renderHook(() => useDocumentsListPrefs())

    expect(result.current.scopeOptions).toEqual([
      { value: 'all', label: 'All documents' },
      { value: 'owned', label: 'Owned by me' },
      { value: 'shared', label: 'Shared with me' },
      { value: 'joined', label: 'Joined' }
    ])
  })

  it('falls back from Last opened and hides that sort option on Shared with me and Joined', () => {
    const { result } = renderHook(() => useDocumentsListPrefs())

    act(() => {
      result.current.setSortKey('lastOpenedAt_desc')
    })
    expect(result.current.sortKey).toBe('lastOpenedAt_desc')
    expect(result.current.sortOptions.some((o) => o.value === 'lastOpenedAt_desc')).toBe(true)

    act(() => {
      result.current.setListScope('shared')
    })
    expect(result.current.sortKey).toBe('updatedAt_desc')
    expect(result.current.sortOptions.some((o) => o.value === 'lastOpenedAt_desc')).toBe(false)

    act(() => {
      result.current.setListScope('joined')
    })
    expect(result.current.sortKey).toBe('updatedAt_desc')
    expect(result.current.sortOptions.some((o) => o.value === 'lastOpenedAt_desc')).toBe(false)

    // Stored Last opened preference returns once the scope supports it again.
    act(() => {
      result.current.setListScope('owned')
    })
    expect(result.current.sortKey).toBe('lastOpenedAt_desc')
    expect(result.current.sortOptions.some((o) => o.value === 'lastOpenedAt_desc')).toBe(true)
  })
})
