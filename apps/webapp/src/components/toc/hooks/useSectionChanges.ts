import { getWorkspaceMemberLastLeft } from '@api'
import type { HocuspocusProvider } from '@hocuspocus/provider'
import { selectDocumentId, useAuthStore, useStore } from '@stores'
import { trackEvent } from '@utils/analytics'
import { useEffect } from 'react'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'

export const HISTORY_SECTION_MSG = 'history.section' as const
const HISTORY_RESPONSE_MSG = 'history.response' as const
const HISTORY_ERROR = 'history_failed' as const
const MAX_TOC_ID_LENGTH = 36
const TOC_SECTION_TIMEOUT_MS = 15_000
const HEADING_STATUS_TIMEOUT_MS = 10_000
const EMPTY_STRING_SET: ReadonlySet<string> = new Set()

export type SectionChangeTocReply = { changedTocIds: string[]; degraded?: true }
export type SectionChangeHeadingReply = {
  status: 'changed' | 'unchanged' | 'unknown'
  changedAt?: string
}
export type HeadingSectionStatusEntry = {
  status: 'pending' | 'changed' | 'unchanged' | 'unknown'
  changedAt: string | null
  since: string
}
export type ParsedSectionReply<T> = { kind: 'matched'; reply: T } | { kind: 'failed' } | null
export type SectionStatelessProvider = Pick<HocuspocusProvider, 'on' | 'off' | 'sendStateless'>
type StatelessFailReason = 'reply-failed' | 'timeout' | 'destroy' | 'send-error'

export function isValidSectionTocId(tocId: unknown): tocId is string {
  if (typeof tocId !== 'string' || tocId.length < 1 || tocId.length > MAX_TOC_ID_LENGTH)
    return false
  for (let i = 0; i < tocId.length; i += 1) {
    const code = tocId.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return false
  }
  return true
}

const isValidIsoTimestamp = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value))

function parseSectionEnvelope(
  raw: string,
  expectedMode: 'changed-toc' | 'heading-status',
  expectedDocumentId: string,
  expectedSince: string,
  expectedTocId?: string
): { kind: 'data'; data: Record<string, unknown> } | { kind: 'failed' } | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const data = parsed as Record<string, unknown>
  if (data.msg !== HISTORY_RESPONSE_MSG || data.type !== HISTORY_SECTION_MSG) return null

  if (data.error === HISTORY_ERROR) {
    const modeOk = data.mode == null || data.mode === expectedMode
    const tocOk = !expectedTocId || data.tocId == null || data.tocId === expectedTocId
    return modeOk && tocOk ? { kind: 'failed' } : null
  }
  if (data.mode !== expectedMode || data.documentId !== expectedDocumentId) return null
  if (expectedTocId && data.tocId !== expectedTocId) return null
  if (typeof data.since === 'string' && data.since !== expectedSince) return null
  return { kind: 'data', data }
}

export function parseChangedTocReply(
  raw: string,
  expectedDocumentId: string,
  expectedSince: string
): ParsedSectionReply<SectionChangeTocReply> {
  const env = parseSectionEnvelope(raw, 'changed-toc', expectedDocumentId, expectedSince)
  if (!env || env.kind === 'failed') return env
  const degraded = env.data.degraded === true
  const rawIds = !degraded && Array.isArray(env.data.changedTocIds) ? env.data.changedTocIds : []
  const seen = new Set<string>()
  const changedTocIds: string[] = []
  for (const id of rawIds) {
    if (isValidSectionTocId(id) && !seen.has(id)) {
      seen.add(id)
      changedTocIds.push(id)
    }
  }
  return {
    kind: 'matched',
    reply: { changedTocIds, ...(degraded ? { degraded: true as const } : {}) }
  }
}

export function parseHeadingStatusReply(
  raw: string,
  expectedDocumentId: string,
  expectedTocId: string,
  expectedSince: string
): ParsedSectionReply<SectionChangeHeadingReply> {
  const env = parseSectionEnvelope(
    raw,
    'heading-status',
    expectedDocumentId,
    expectedSince,
    expectedTocId
  )
  if (!env || env.kind === 'failed') return env
  const { status, changedAt: rawAt } = env.data
  if (status !== 'changed' && status !== 'unchanged' && status !== 'unknown') return null
  const changedAt = status === 'changed' && isValidIsoTimestamp(rawAt) ? rawAt : undefined
  return { kind: 'matched', reply: { status, ...(changedAt ? { changedAt } : {}) } }
}

function withoutSetItem(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  if (!set.has(id)) return set
  const next = new Set(set)
  next.delete(id)
  return next.size > 0 ? next : EMPTY_STRING_SET
}

function mutateMap<V>(map: ReadonlyMap<string, V>, key: string, value?: V): ReadonlyMap<string, V> {
  if (value === undefined && !map.has(key)) return map
  const next = new Map(map)
  if (value === undefined) next.delete(key)
  else next.set(key, value)
  return next
}

interface SectionChangesStore {
  visitKey: string | null
  lastLeft: string | null
  lastLeftStatus: 'idle' | 'loading' | 'resolved'
  changedTocIds: ReadonlySet<string>
  tocFetchKey: string | null
  viewedTocIds: ReadonlySet<string>
  headingStatusByTocId: ReadonlyMap<string, HeadingSectionStatusEntry>
}

const initialState = (): SectionChangesStore => ({
  visitKey: null,
  lastLeft: null,
  lastLeftStatus: 'idle',
  changedTocIds: EMPTY_STRING_SET,
  tocFetchKey: null,
  viewedTocIds: EMPTY_STRING_SET,
  headingStatusByTocId: new Map()
})

export const useSectionChangesStore = create<SectionChangesStore>(() => initialState())

let lastLeftRequestToken = 0
const activeCleanups = new Map<string, () => void>()

const cleanupSlot = (slot: string) => {
  activeCleanups.get(slot)?.()
  activeCleanups.delete(slot)
}

function sendSectionStatelessRequest<T>(opts: {
  slot: string
  provider: SectionStatelessProvider
  payload: Record<string, unknown>
  timeoutMs: number
  parse: (raw: string) => ParsedSectionReply<T>
  onMatched: (reply: T) => void
  onFailed?: (reason: StatelessFailReason) => void
}): void {
  const { slot, provider, payload, timeoutMs, parse, onMatched, onFailed } = opts
  cleanupSlot(slot)
  let settled = false
  const cleanup = () => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    provider.off('stateless', onStateless)
    provider.off('destroy', onDestroy)
    if (activeCleanups.get(slot) === cleanup) activeCleanups.delete(slot)
  }
  const fail = (reason: StatelessFailReason) => {
    cleanup()
    onFailed?.(reason)
  }
  const onDestroy = () => fail('destroy')
  const onStateless = ({ payload: raw }: { payload: string }) => {
    const parsed = parse(raw)
    if (!parsed) return
    if (parsed.kind === 'failed') {
      fail('reply-failed')
      return
    }
    cleanup()
    onMatched(parsed.reply)
  }

  const timer = setTimeout(() => fail('timeout'), timeoutMs)
  activeCleanups.set(slot, cleanup)
  provider.on('stateless', onStateless)
  provider.on('destroy', onDestroy)
  try {
    provider.sendStateless(JSON.stringify(payload))
  } catch {
    fail('send-error')
  }
}

export function resetSectionChangesVisit(): void {
  lastLeftRequestToken += 1
  activeCleanups.forEach((fn) => fn())
  activeCleanups.clear()
  useSectionChangesStore.setState(initialState())
}

export function initSectionChangesVisit(
  documentId: string | undefined,
  userId: string | undefined
): void {
  if (!documentId || !userId) {
    if (useSectionChangesStore.getState().visitKey !== null) resetSectionChangesVisit()
    return
  }
  const nextKey = `${userId}:${documentId}`
  if (useSectionChangesStore.getState().visitKey === nextKey) return

  const token = ++lastLeftRequestToken
  activeCleanups.forEach((fn) => fn())
  activeCleanups.clear()
  useSectionChangesStore.setState({
    ...initialState(),
    visitKey: nextKey,
    lastLeftStatus: 'loading'
  })

  const settle = (lastLeft: string | null) => {
    if (token !== lastLeftRequestToken || useSectionChangesStore.getState().visitKey !== nextKey)
      return
    useSectionChangesStore.setState({ lastLeft, lastLeftStatus: 'resolved' })
  }
  void getWorkspaceMemberLastLeft({ documentId, memberId: userId })
    .then(({ data, error }) =>
      settle(
        !error && isValidIsoTimestamp(data?.last_connection_closed_at)
          ? data.last_connection_closed_at
          : null
      )
    )
    .catch(() => settle(null))
}

export function requestChangedTocForVisit(
  provider: SectionStatelessProvider,
  documentId: string,
  userId: string
): void {
  const visitKey = `${userId}:${documentId}`
  const state = useSectionChangesStore.getState()
  if (
    state.visitKey !== visitKey ||
    state.lastLeftStatus !== 'resolved' ||
    !state.lastLeft ||
    state.tocFetchKey === visitKey
  ) {
    return
  }

  const since = state.lastLeft
  useSectionChangesStore.setState({ tocFetchKey: visitKey })

  sendSectionStatelessRequest({
    slot: 'toc',
    provider,
    payload: { msg: HISTORY_SECTION_MSG, mode: 'changed-toc', documentId, since },
    timeoutMs: TOC_SECTION_TIMEOUT_MS,
    parse: (raw) => parseChangedTocReply(raw, documentId, since),
    onMatched: (reply) => {
      const current = useSectionChangesStore.getState()
      if (current.visitKey !== visitKey) return
      const filtered = reply.changedTocIds.filter((id) => !current.viewedTocIds.has(id))
      useSectionChangesStore.setState({
        changedTocIds: filtered.length > 0 ? new Set(filtered) : EMPTY_STRING_SET
      })
    },
    onFailed: (reason) => {
      if (
        (reason === 'destroy' || reason === 'send-error') &&
        useSectionChangesStore.getState().visitKey === visitKey
      ) {
        useSectionChangesStore.setState({ tocFetchKey: null })
      }
    }
  })
}

export function requestHeadingSectionStatus({
  provider,
  documentId,
  userId,
  tocId,
  since
}: {
  provider: SectionStatelessProvider
  documentId: string
  userId: string
  tocId: string
  since: string
}): void {
  if (!isValidSectionTocId(tocId) || !isValidIsoTimestamp(since)) return
  const visitKey = `${userId}:${documentId}`
  const state = useSectionChangesStore.getState()
  if (state.visitKey !== visitKey || state.viewedTocIds.has(tocId)) return
  if (state.headingStatusByTocId.get(tocId)?.since === since) return

  useSectionChangesStore.setState({
    headingStatusByTocId: mutateMap(state.headingStatusByTocId, tocId, {
      status: 'pending',
      changedAt: null,
      since
    })
  })

  sendSectionStatelessRequest({
    slot: `${visitKey}:${tocId}`,
    provider,
    payload: { msg: HISTORY_SECTION_MSG, mode: 'heading-status', documentId, tocId, since },
    timeoutMs: HEADING_STATUS_TIMEOUT_MS,
    parse: (raw) => parseHeadingStatusReply(raw, documentId, tocId, since),
    onMatched: (reply) => {
      const current = useSectionChangesStore.getState()
      if (current.visitKey !== visitKey || current.viewedTocIds.has(tocId)) return
      useSectionChangesStore.setState({
        headingStatusByTocId: mutateMap(current.headingStatusByTocId, tocId, {
          status: reply.status,
          changedAt: reply.changedAt ?? null,
          since
        }),
        changedTocIds:
          reply.status === 'unchanged'
            ? withoutSetItem(current.changedTocIds, tocId)
            : current.changedTocIds
      })
      trackEvent('section_change_line_read', { outcome: reply.status })
    },
    onFailed: () => {
      const current = useSectionChangesStore.getState()
      const entry = current.headingStatusByTocId.get(tocId)
      if (current.visitKey !== visitKey || entry?.status !== 'pending' || entry.since !== since) {
        return
      }
      useSectionChangesStore.setState({
        headingStatusByTocId: mutateMap(current.headingStatusByTocId, tocId, {
          status: 'unknown',
          changedAt: null,
          since
        })
      })
    }
  })
}

export function clearOpenHeadingSectionStatus(tocId: string): void {
  const state = useSectionChangesStore.getState()
  if (state.visitKey) cleanupSlot(`${state.visitKey}:${tocId}`)
  const next = mutateMap(state.headingStatusByTocId, tocId)
  if (next !== state.headingStatusByTocId) {
    useSectionChangesStore.setState({ headingStatusByTocId: next })
  }
}

export function markSectionChangesViewed(tocId: string): void {
  if (!tocId) return
  const state = useSectionChangesStore.getState()
  if (state.visitKey) cleanupSlot(`${state.visitKey}:${tocId}`)
  const nextViewed = new Set(state.viewedTocIds)
  nextViewed.add(tocId)
  useSectionChangesStore.setState({
    viewedTocIds: nextViewed,
    changedTocIds: withoutSetItem(state.changedTocIds, tocId),
    headingStatusByTocId: mutateMap(state.headingStatusByTocId, tocId)
  })
}

export function getFrozenVisitLastLeft(documentId: string | undefined): string | null {
  if (!documentId) return null
  const state = useSectionChangesStore.getState()
  if (!state.visitKey?.endsWith(`:${documentId}`)) return null
  return state.lastLeftStatus === 'resolved' ? state.lastLeft : null
}

export function openSectionHistoryFromToc(tocId: string): void {
  const state = useStore.getState()
  const documentId = selectDocumentId(state)
  if (!documentId || !isValidSectionTocId(tocId)) return
  const since = getFrozenVisitLastLeft(documentId)
  markSectionChangesViewed(tocId)
  state.setPendingCompareSection({ documentId, tocId, since })
  window.location.hash = 'history'
}

export function useSectionChangesSync() {
  const userId = useAuthStore((s) => s.profile?.id)
  const { documentId, provider, providerSyncing, providerOffline } = useStore(
    useShallow((s) => ({
      documentId: selectDocumentId(s),
      provider: s.settings.hocuspocusProvider,
      providerSyncing: s.settings.editor.providerSyncing,
      providerOffline: s.settings.providerStatus === 'offline'
    }))
  )
  const { lastLeftStatus, lastLeft } = useSectionChangesStore(
    useShallow((s) => ({ lastLeftStatus: s.lastLeftStatus, lastLeft: s.lastLeft }))
  )

  useEffect(() => {
    initSectionChangesVisit(documentId, userId)
  }, [documentId, userId])

  useEffect(() => {
    if (!userId || !documentId || !provider || providerSyncing || providerOffline) return
    if (lastLeftStatus !== 'resolved' || !lastLeft) return
    requestChangedTocForVisit(provider, documentId, userId)
  }, [userId, documentId, provider, providerSyncing, providerOffline, lastLeftStatus, lastLeft])

  return {
    userId,
    documentId,
    provider,
    providerSyncing,
    providerOffline,
    lastLeft,
    lastLeftStatus
  }
}

export const useIsSectionChanged = (tocId: string) =>
  useSectionChangesStore((s) => s.changedTocIds.has(tocId) && !s.viewedTocIds.has(tocId))

export const useActiveChangedTocIds = () => useSectionChangesStore((s) => s.changedTocIds)

export const useIsSectionViewed = (tocId: string | undefined) =>
  useSectionChangesStore((s) => Boolean(tocId && s.viewedTocIds.has(tocId)))

export const useHeadingSectionStatus = (tocId: string | undefined) =>
  useSectionChangesStore((s) => (tocId ? s.headingStatusByTocId.get(tocId) : undefined))
