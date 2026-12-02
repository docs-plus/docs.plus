import type { HistoryItem } from '@types'

import {
  clearHistoryHash,
  normalizeToPlainHistoryHash,
  parseHistoryHash,
  replaceHistoryHashVersion,
  resolveHistoryListTargetVersion,
  versionQueryArrival
} from './historyShareUrl'

const item = (version: number): HistoryItem =>
  ({ version, createdAt: '2026-09-01T00:00:00.000Z' }) as HistoryItem

beforeEach(() => {
  window.history.replaceState(null, '', '/pad')
})

describe('parseHistoryHash', () => {
  it('reads a bare history hash', () => {
    expect(parseHistoryHash('#history')).toEqual({
      isHistory: true,
      version: null,
      versionQueryInvalid: false,
      compareSince: false,
      since: null
    })
  })

  it('reads a version', () => {
    expect(parseHistoryHash('#history?version=7').version).toBe(7)
  })

  it('parses #history?compare=since with and without an ISO since parameter', () => {
    expect(parseHistoryHash('#history?compare=since')).toEqual({
      isHistory: true,
      version: null,
      versionQueryInvalid: false,
      compareSince: true,
      since: null
    })

    const iso = '2026-12-01T10:15:00.000Z'
    expect(parseHistoryHash(`#history?compare=since&since=${encodeURIComponent(iso)}`)).toEqual({
      isHistory: true,
      version: null,
      versionQueryInvalid: false,
      compareSince: true,
      since: iso
    })
  })

  it('ignores malformed since values beside compare=since', () => {
    expect(parseHistoryHash('#history?compare=since&since=not-a-date')).toEqual({
      isHistory: true,
      version: null,
      versionQueryInvalid: false,
      compareSince: true,
      since: null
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
      since: null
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

  it('takes a version the list holds', () => {
    expect(resolveHistoryListTargetVersion(list, '#history?version=7')).toEqual({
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

describe('the hash writers keep the router state', () => {
  // Next reads `e.state` on popstate. A null there makes Back rewrite the address
  // bar instead of routing, so the page and the URL stop agreeing.
  const routerState = { __N: true, idx: 4, as: '/pad' }

  it.each([
    ['replaceHistoryHashVersion', () => replaceHistoryHashVersion(5)],
    ['clearHistoryHash', () => clearHistoryHash()],
    ['normalizeToPlainHistoryHash', () => normalizeToPlainHistoryHash()]
  ])('%s carries it forward', (_name, write) => {
    window.history.replaceState(routerState, '', '/pad#history?version=9')

    write()

    expect(window.history.state).toEqual(routerState)
  })

  it('still writes the URL it was asked for', () => {
    window.history.replaceState(routerState, '', '/pad?filter=x#history?version=9')

    replaceHistoryHashVersion(5)
    expect(window.location.hash).toBe('#history?version=5')
    expect(window.location.search).toBe('?filter=x')

    clearHistoryHash()
    expect(window.location.hash).toBe('')
  })

  it('normalizes #history?compare=since&since=... back to plain #history', () => {
    window.history.replaceState(
      routerState,
      '',
      '/pad#history?compare=since&since=2026-12-01T10:15:00.000Z'
    )
    normalizeToPlainHistoryHash()
    expect(window.location.hash).toBe('#history')
    expect(window.history.state).toEqual(routerState)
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

  it('strips a bad version and leaves the hash alone', () => {
    expect(versionQueryArrival('https://docs.plus/demo?version=abc#settings')).toBe(
      '/demo#settings'
    )
  })

  it('does nothing without the query', () => {
    expect(versionQueryArrival('https://docs.plus/demo#history?version=36')).toBeNull()
  })
})
