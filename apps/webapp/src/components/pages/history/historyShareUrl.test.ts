import { useHistoryDismiss } from '@hooks/useHistoryDismiss'
import { useStore } from '@stores'
import { act, renderHook } from '@testing-library/react'
import type { HistoryItem } from '@types'

import {
  buildHistoryShareUrl,
  clearHistoryHash,
  normalizeToPlainHistoryHash,
  parseHistoryHash,
  readEffectiveHistoryVersion,
  replaceHistoryHashSection,
  replaceHistoryHashVersion,
  replaceHistoryHashVersionAsync,
  resolveHistoryListTargetVersion,
  versionQueryArrival
} from './historyShareUrl'

const item = (version: number): HistoryItem =>
  ({ version, createdAt: '2026-09-01T00:00:00.000Z' }) as HistoryItem

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

beforeEach(() => {
  window.history.replaceState(null, '', '/pad')
})

afterEach(() => {
  jest.restoreAllMocks()
})

describe('parseHistoryHash', () => {
  it('reads a bare history hash', () => {
    expect(parseHistoryHash('#history')).toEqual({
      isHistory: true,
      version: null,
      versionQueryInvalid: false,
      compareSince: false,
      since: null,
      section: null
    })
  })

  it('reads a version', () => {
    expect(parseHistoryHash('#history?version=7').version).toBe(7)
  })

  it('parses valid section params alone and alongside version', () => {
    expect(parseHistoryHash('#history?section=h-1')).toEqual({
      isHistory: true,
      version: null,
      versionQueryInvalid: false,
      compareSince: false,
      since: null,
      section: 'h-1'
    })
    expect(parseHistoryHash('#history?section=sec-a&version=12')).toEqual({
      isHistory: true,
      version: 12,
      versionQueryInvalid: false,
      compareSince: false,
      since: null,
      section: 'sec-a'
    })
  })

  it.each([
    '#history?section=',
    '#history?section=%20%20',
    `#history?section=${'a'.repeat(37)}`,
    '#history?section=bad%0Aid'
  ])('drops invalid section param in %s', (hash) => {
    expect(parseHistoryHash(hash).section).toBeNull()
  })

  it('parses #history?compare=since with and without an ISO since parameter', () => {
    expect(parseHistoryHash('#history?compare=since')).toEqual({
      isHistory: true,
      version: null,
      versionQueryInvalid: false,
      compareSince: true,
      since: null,
      section: null
    })

    const iso = '2026-12-01T10:15:00.000Z'
    expect(parseHistoryHash(`#history?compare=since&since=${encodeURIComponent(iso)}`)).toEqual({
      isHistory: true,
      version: null,
      versionQueryInvalid: false,
      compareSince: true,
      since: iso,
      section: null
    })
  })

  it('ignores malformed since values beside compare=since', () => {
    expect(parseHistoryHash('#history?compare=since&since=not-a-date')).toEqual({
      isHistory: true,
      version: null,
      versionQueryInvalid: false,
      compareSince: true,
      since: null,
      section: null
    })
  })

  // An unreadable version must not silently mean "the head": the sidebar shows a
  // different document state than the link promised, with nothing said.
  it.each(['#history?version=', '#history?version=abc'])('flags %s as invalid', (hash) => {
    const parsed = parseHistoryHash(hash)
    expect(parsed).toEqual({
      isHistory: true,
      version: null,
      versionQueryInvalid: true,
      compareSince: false,
      since: null,
      section: null
    })
  })

  it.each(['', '#', '#settings?tab=notifications', '#notifications'])(
    'reads %p as not history',
    (hash) => {
      expect(parseHistoryHash(hash).isHistory).toBe(false)
    }
  )
})

describe('resolveHistoryListTargetVersion', () => {
  const list = [item(9), item(8), item(7)]

  it('returns null on an empty list, because there is no head to fall back to', () => {
    expect(resolveHistoryListTargetVersion([], '#history?version=8')).toBeNull()
  })

  it('takes the head when the hash names no history view', () => {
    expect(resolveHistoryListTargetVersion(list, '')).toEqual({
      targetVersion: 9,
      invalidDeepLink: false
    })
  })

  it('takes a version the list holds (with or without section, including pre-adoption ?version=)', () => {
    expect(resolveHistoryListTargetVersion(list, '#history?version=7')).toEqual({
      targetVersion: 7,
      invalidDeepLink: false
    })
    expect(resolveHistoryListTargetVersion(list, '#history?section=h-1&version=7')).toEqual({
      targetVersion: 7,
      invalidDeepLink: false
    })
    // Before adoptVersionQuery() finishes Router.replace, `?version=7` is still in search.
    expect(resolveHistoryListTargetVersion(list, '#history?section=h-1', '?version=7')).toEqual({
      targetVersion: 7,
      invalidDeepLink: false
    })
  })

  // Retention thins old rows, so a shared link can outlive the version it names.
  // The reader gets the head, and the flag is what lets the caller say so.
  it.each([
    ['#history?version=3', 'a version retention has already removed'],
    ['#history?version=abc', 'an unreadable version']
  ])('falls back to the head and flags %s', (hash) => {
    expect(resolveHistoryListTargetVersion(list, hash)).toEqual({
      targetVersion: 9,
      invalidDeepLink: true
    })
  })
})

describe('the hash writers keep the router state and section scope', () => {
  // Next reads `e.state` on popstate. A null there makes Back rewrite the address
  // bar instead of routing, so the page and the URL stop agreeing.
  const routerState = { __N: true, idx: 4, as: '/pad' }
  // Next reopens `as` on a later Back, so a stale one brought History back.
  const stateAtAddress = () => {
    const { pathname, search, hash } = window.location
    return { ...routerState, as: `${pathname}${search}${hash}` }
  }

  it.each([
    ['replaceHistoryHashVersion', () => replaceHistoryHashVersion(5)],
    ['replaceHistoryHashSection', () => replaceHistoryHashSection('h-1')],
    ['clearHistoryHash', () => clearHistoryHash()],
    ['normalizeToPlainHistoryHash', () => normalizeToPlainHistoryHash()]
  ])('%s keeps it and names the new address in it', (_name, write) => {
    window.history.replaceState(routerState, '', '/pad#history?version=9')

    write()

    expect(window.history.state).toEqual(stateAtAddress())
  })

  it('still writes the URL it was asked for and preserves section across version switches', () => {
    window.history.replaceState(routerState, '', '/pad?filter=x#history?section=h-1&version=9')

    replaceHistoryHashVersion(5)
    expect(window.location.hash).toBe('#history?section=h-1&version=5')
    expect(window.location.search).toBe('?filter=x')

    replaceHistoryHashVersion(6, { preserveSection: false })
    expect(window.location.hash).toBe('#history?version=6')

    replaceHistoryHashSection('h-2')
    expect(window.location.hash).toBe('#history?section=h-2&version=6')

    replaceHistoryHashSection(null)
    expect(window.location.hash).toBe('#history?version=6')

    clearHistoryHash()
    expect(window.location.hash).toBe('')
  })

  it('normalizes #history?compare=since&since=... back to plain #history while preserving valid section by default', () => {
    window.history.replaceState(
      routerState,
      '',
      '/pad#history?compare=since&since=2026-12-01T10:15:00.000Z'
    )
    normalizeToPlainHistoryHash()
    expect(window.location.hash).toBe('#history')
    expect(window.history.state).toEqual(stateAtAddress())

    window.history.replaceState(routerState, '', '/pad#history?section=h-1&version=9')
    normalizeToPlainHistoryHash()
    expect(window.location.hash).toBe('#history?section=h-1')
    expect(window.history.state).toEqual(stateAtAddress())

    normalizeToPlainHistoryHash({ stripSection: true })
    expect(window.location.hash).toBe('#history')
    expect(window.history.state).toEqual(stateAtAddress())
  })

  it('buildHistoryShareUrl preserves current section by default and respects explicit section overrides', () => {
    window.history.replaceState(routerState, '', '/pad#history?section=h-1')
    expect(buildHistoryShareUrl(12)).toBe(
      'http://localhost/pad?version=12#history?section=h-1&version=12'
    )
    expect(buildHistoryShareUrl(12, { section: 'h-2' })).toBe(
      'http://localhost/pad?version=12#history?section=h-2&version=12'
    )
    expect(buildHistoryShareUrl(12, { section: null })).toBe(
      'http://localhost/pad?version=12#history?version=12'
    )
  })

  // #639: mobile History drawer closes via useHistoryDismiss, whose async history.back()
  // lands ~50-90ms later on Safari. replaceHistoryHashVersionAsync waits for it to settle.
  it('replaceHistoryHashVersionAsync keeps version and section when a mobile drawer closes in the same tap', async () => {
    useStore.getState().setWorkspaceEditorSetting('isMobile', true)
    window.history.replaceState(routerState, '', '/pad#history?section=h-1')

    const drawer = renderHook(({ open }) => useHistoryDismiss(open, () => {}), {
      initialProps: { open: true }
    })
    expect(window.history.state).toEqual({ historyDismiss: true })

    const back = window.history.back.bind(window.history)
    jest.spyOn(window.history, 'back').mockImplementation(() => {
      setTimeout(back, 50)
    })

    await act(async () => {
      drawer.rerender({ open: false })
      void replaceHistoryHashVersionAsync(7)
    })
    await act(() => sleep(150))

    expect(window.location.hash).toBe('#history?section=h-1&version=7')
    expect(window.history.state).toEqual(stateAtAddress())
  })

  it('replaceHistoryHashVersionAsync bails when superseded by section/normalize writes or failed shouldCommit', async () => {
    useStore.getState().setWorkspaceEditorSetting('isMobile', true)
    window.history.replaceState(routerState, '', '/pad#history?section=h-1')

    const drawer = renderHook(({ open }) => useHistoryDismiss(open, () => {}), {
      initialProps: { open: true }
    })

    const back = window.history.back.bind(window.history)
    jest.spyOn(window.history, 'back').mockImplementation(() => {
      setTimeout(back, 40)
    })

    // 1. Superseded by replaceHistoryHashSection while awaiting pop -> stale version write bails.
    await act(async () => {
      drawer.rerender({ open: false })
      void replaceHistoryHashVersionAsync(7)
      replaceHistoryHashSection(null)
    })
    await act(() => sleep(120))
    expect(parseHistoryHash(window.location.hash).version).toBeNull()

    // 2. shouldCommit returning false prevents committing stale watch version.
    window.history.replaceState(routerState, '', '/pad#history?section=h-1')
    await act(async () => {
      await replaceHistoryHashVersionAsync(8, { shouldCommit: () => false })
    })
    expect(window.location.hash).toBe('#history?section=h-1')
  })
})

describe('readEffectiveHistoryVersion', () => {
  it('prefers hash version, falls back to positive-integer search ?version=, and rejects invalid values', () => {
    expect(readEffectiveHistoryVersion('#history?version=5', '?version=9')).toBe(5)
    expect(readEffectiveHistoryVersion('#history?section=h-1', '?version=9')).toBe(9)
    expect(readEffectiveHistoryVersion('#history?section=h-1', '?version=0')).toBeNull()
    expect(readEffectiveHistoryVersion('#history?section=h-1', '?version=abc')).toBeNull()
    expect(readEffectiveHistoryVersion('#history?version=abc', '?version=9')).toBeNull()
    expect(readEffectiveHistoryVersion('#settings', '?version=9')).toBeNull()
  })
})

describe('versionQueryArrival', () => {
  it('moves a valid version into the History hash and keeps the rest', () => {
    expect(versionQueryArrival('https://docs.plus/demo?id=x&version=36#history?version=36')).toBe(
      '/demo?id=x#history?version=36'
    )
    expect(versionQueryArrival('https://docs.plus/demo?version=36')).toBe(
      '/demo#history?version=36'
    )
  })

  it('preserves a valid section param already in the #history hash and drops an invalid one', () => {
    expect(
      versionQueryArrival('https://docs.plus/demo?version=36#history?section=h-1&version=36')
    ).toBe('/demo#history?section=h-1&version=36')
    expect(versionQueryArrival('https://docs.plus/demo?version=36#history?section=h-1')).toBe(
      '/demo#history?section=h-1&version=36'
    )
    expect(versionQueryArrival('https://docs.plus/demo?version=36#history?section=bad%0Aid')).toBe(
      '/demo#history?version=36'
    )
  })

  it('strips a bad version and leaves the hash alone', () => {
    expect(versionQueryArrival('https://docs.plus/demo?version=abc#settings')).toBe(
      '/demo#settings'
    )
  })

  it('does nothing without the query', () => {
    expect(versionQueryArrival('https://docs.plus/demo#history?version=36')).toBeNull()
  })
})
