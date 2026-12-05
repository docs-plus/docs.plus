import { HISTORY_ERROR, HISTORY_RESPONSE } from '@components/pages/history/historyStatelessWire'
import type { HocuspocusProvider } from '@hocuspocus/provider'
import { trackEvent } from '@utils/analytics'
import { adaptHocuspocusProvider, type ProviderStatelessPort } from '@utils/providerStatelessRouter'
import { useEffect, useMemo } from 'react'
import { create, type StoreApi, type UseBoundStore } from 'zustand'
import { useShallow } from 'zustand/react/shallow'

import { useAuthStore } from '../stores/authStore'
import { useStore } from '../stores/useStore'
import { selectDocumentId } from '../stores/workspace'

export const HISTORY_SECTION_MSG = 'history.section' as const
const MAX_TOC_ID_LENGTH = 36
const TOC_SECTION_TIMEOUT_MS = 15_000
const HEADING_STATUS_TIMEOUT_MS = 10_000
const EMPTY_STRING_SET: ReadonlySet<string> = new Set()

export type LastLeftResult = { lastLeft: string | null; error: boolean }

export type LastLeftLoader = (documentId: string, memberId: string) => Promise<LastLeftResult>

export type SectionChangeTocReply = { changedTocIds: string[]; degraded?: true }

export type SectionChangeHeadingReply = {
  status: 'changed' | 'unchanged' | 'unknown'
  changedAt?: string
}

export type HeadingSectionStatusEntry = {
  readonly status: 'pending' | 'changed' | 'unchanged' | 'unknown'
  readonly changedAt: string | null
  readonly since: string
}

export type ParsedSectionReply<T> = { kind: 'matched'; reply: T } | { kind: 'failed' } | null

type StatelessFailReason = 'reply-failed' | 'timeout' | 'destroy' | 'send-error'

export interface SectionChangesState {
  readonly visitKey: string | null
  readonly lastLeft: string | null
  readonly lastLeftStatus: 'idle' | 'loading' | 'resolved'
  /** Always excludes `viewedTocIds`; O(1) `.has(tocId)` for TOC rows. */
  readonly changedTocIds: ReadonlySet<string>
  readonly viewedTocIds: ReadonlySet<string>
  readonly headingStatusByTocId: ReadonlyMap<string, HeadingSectionStatusEntry>
}

export interface SectionChangesController {
  /** Single-flight per `(memberId, documentId)`: returns frozen visit `Last left` or joins in-flight RPC (3 -> 1 RPC). */
  resolveLastLeft(documentId: string, memberId: string): Promise<LastLeftResult>
  probeHeading(tocId: string): void
  clearHeading(tocId: string): void
  markViewed(tocId: string): void
  reset(): void
}

export function isValidSectionTocId(tocId: unknown): tocId is string {
  if (typeof tocId !== 'string' || tocId.length < 1 || tocId.length > MAX_TOC_ID_LENGTH) {
    return false
  }
  for (let i = 0; i < tocId.length; i += 1) {
    const code = tocId.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return false
  }
  return true
}

export const isValidIsoTimestamp = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value))

function parseSectionEnvelope(
  data: Record<string, unknown>,
  expectedMode: 'changed-toc' | 'heading-status',
  expectedDocumentId: string,
  expectedSince: string,
  expectedTocId?: string
): { kind: 'data'; data: Record<string, unknown> } | { kind: 'failed' } | null {
  if (data.msg !== HISTORY_RESPONSE || data.type !== HISTORY_SECTION_MSG) return null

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
  data: Record<string, unknown>,
  expectedDocumentId: string,
  expectedSince: string
): ParsedSectionReply<SectionChangeTocReply> {
  const env = parseSectionEnvelope(data, 'changed-toc', expectedDocumentId, expectedSince)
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
  data: Record<string, unknown>,
  expectedDocumentId: string,
  expectedTocId: string,
  expectedSince: string
): ParsedSectionReply<SectionChangeHeadingReply> {
  const env = parseSectionEnvelope(
    data,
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

const initialState = (): SectionChangesState => ({
  visitKey: null,
  lastLeft: null,
  lastLeftStatus: 'idle',
  changedTocIds: EMPTY_STRING_SET,
  viewedTocIds: EMPTY_STRING_SET,
  headingStatusByTocId: new Map()
})

type ActiveSyncContext = {
  documentId: string | null
  userId: string | null
  provider: ProviderStatelessPort | null
  ready: boolean
}

export function createSectionChangesController(deps: {
  lastLeftLoader: LastLeftLoader
  onHeadingStatusRead?: (outcome: SectionChangeHeadingReply['status']) => void
}): {
  store: UseBoundStore<StoreApi<SectionChangesState>>
  controller: SectionChangesController
  sync(params: {
    documentId: string | null
    userId: string | null
    provider: ProviderStatelessPort | null
    ready?: boolean
  }): () => void
} {
  const {
    lastLeftLoader,
    onHeadingStatusRead = (outcome) => trackEvent('section_change_line_read', { outcome })
  } = deps
  const store = create<SectionChangesState>(() => initialState())

  let visitToken = 0
  let tocFetchKey: string | null = null
  let lastLeftHadError = false
  let boundProvider: ProviderStatelessPort | null = null
  let syncCtx: ActiveSyncContext = { documentId: null, userId: null, provider: null, ready: false }
  const activeCleanups = new Map<string, () => void>()
  const inFlightLastLeft = new Map<string, Promise<LastLeftResult>>()

  const cleanupSlot = (slot: string): void => {
    activeCleanups.get(slot)?.()
    activeCleanups.delete(slot)
  }

  const cleanupAllSlots = (): void => {
    activeCleanups.forEach((fn) => fn())
    activeCleanups.clear()
  }

  function sendSectionRequest<T>(opts: {
    slot: string
    provider: ProviderStatelessPort
    payload: Record<string, unknown>
    timeoutMs: number
    parse: (data: Record<string, unknown>) => ParsedSectionReply<T>
    onMatched: (reply: T) => void
    onFailed?: (reason: StatelessFailReason) => void
  }): void {
    const { slot, provider, payload, timeoutMs, parse, onMatched, onFailed } = opts
    cleanupSlot(slot)
    let settled = false
    let unsubMessage: (() => void) | null = null
    let unsubLifecycle: (() => void) | null = null

    const cleanup = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      unsubMessage?.()
      unsubLifecycle?.()
      unsubMessage = null
      unsubLifecycle = null
      if (activeCleanups.get(slot) === cleanup) activeCleanups.delete(slot)
    }

    const fail = (reason: StatelessFailReason) => {
      cleanup()
      onFailed?.(reason)
    }

    const timer = setTimeout(() => fail('timeout'), timeoutMs)
    activeCleanups.set(slot, cleanup)

    unsubMessage = provider.onMessage((data) => {
      const parsed = parse(data)
      if (!parsed) return
      if (parsed.kind === 'failed') {
        fail('reply-failed')
        return
      }
      cleanup()
      onMatched(parsed.reply)
    })

    unsubLifecycle = provider.onLifecycle({
      onDestroy: () => fail('destroy')
    })

    try {
      provider.sendStateless(JSON.stringify(payload))
    } catch {
      fail('send-error')
    }
  }

  const maybeRequestChangedToc = (): void => {
    const { documentId, userId, provider, ready } = syncCtx
    if (!documentId || !userId || !provider || !ready) return
    const visitKey = `${userId}:${documentId}`
    const state = store.getState()
    if (
      state.visitKey !== visitKey ||
      state.lastLeftStatus !== 'resolved' ||
      !state.lastLeft ||
      tocFetchKey === visitKey
    ) {
      return
    }

    const since = state.lastLeft
    tocFetchKey = visitKey

    sendSectionRequest({
      slot: 'toc',
      provider,
      payload: { msg: HISTORY_SECTION_MSG, mode: 'changed-toc', documentId, since },
      timeoutMs: TOC_SECTION_TIMEOUT_MS,
      parse: (data) => parseChangedTocReply(data, documentId, since),
      onMatched: (reply) => {
        const current = store.getState()
        if (current.visitKey !== visitKey) return
        const filtered = reply.changedTocIds.filter((id) => !current.viewedTocIds.has(id))
        store.setState({
          changedTocIds: filtered.length > 0 ? new Set(filtered) : EMPTY_STRING_SET
        })
      },
      onFailed: (reason) => {
        if (
          (reason === 'destroy' || reason === 'send-error') &&
          store.getState().visitKey === visitKey
        ) {
          tocFetchKey = null
        }
      }
    })
  }

  const resolveLastLeft = (documentId: string, memberId: string): Promise<LastLeftResult> => {
    const key = `${memberId}:${documentId}`
    const state = store.getState()
    if (state.visitKey === key && state.lastLeftStatus === 'resolved' && !lastLeftHadError) {
      return Promise.resolve({ lastLeft: state.lastLeft, error: false })
    }

    const existing = inFlightLastLeft.get(key)
    if (existing) return existing

    let rawPromise: Promise<LastLeftResult>
    try {
      rawPromise = lastLeftLoader(documentId, memberId)
    } catch {
      rawPromise = Promise.resolve({ lastLeft: null, error: true })
    }

    const request = rawPromise.then(
      (res): LastLeftResult => ({
        lastLeft: !res.error && isValidIsoTimestamp(res.lastLeft) ? res.lastLeft : null,
        error: Boolean(res.error)
      }),
      (): LastLeftResult => ({ lastLeft: null, error: true })
    )

    inFlightLastLeft.set(key, request)
    void request.finally(() => {
      if (inFlightLastLeft.get(key) === request) {
        inFlightLastLeft.delete(key)
      }
    })
    return request
  }

  const reset = (): void => {
    visitToken += 1
    tocFetchKey = null
    lastLeftHadError = false
    boundProvider = null
    cleanupAllSlots()
    inFlightLastLeft.clear()
    store.setState(initialState())
  }

  const initVisit = (documentId: string | null, userId: string | null): void => {
    if (!documentId || !userId) {
      if (store.getState().visitKey !== null) reset()
      return
    }

    const nextKey = `${userId}:${documentId}`
    if (store.getState().visitKey === nextKey) return

    const token = ++visitToken
    tocFetchKey = null
    lastLeftHadError = false
    cleanupAllSlots()
    store.setState({
      ...initialState(),
      visitKey: nextKey,
      lastLeftStatus: 'loading'
    })

    void resolveLastLeft(documentId, userId).then((res) => {
      if (token !== visitToken || store.getState().visitKey !== nextKey) return
      lastLeftHadError = res.error
      store.setState({ lastLeft: res.lastLeft, lastLeftStatus: 'resolved' })
      maybeRequestChangedToc()
    })
  }

  const probeHeading = (tocId: string): void => {
    const { documentId, userId, provider, ready } = syncCtx
    if (!documentId || !userId || !provider || !ready) return
    if (tocId === documentId || !isValidSectionTocId(tocId)) return

    const visitKey = `${userId}:${documentId}`
    const state = store.getState()
    if (
      state.visitKey !== visitKey ||
      state.lastLeftStatus !== 'resolved' ||
      !state.lastLeft ||
      state.viewedTocIds.has(tocId)
    ) {
      return
    }

    const since = state.lastLeft
    if (!isValidIsoTimestamp(since)) return
    if (state.headingStatusByTocId.get(tocId)?.since === since) return

    store.setState({
      headingStatusByTocId: mutateMap(state.headingStatusByTocId, tocId, {
        status: 'pending',
        changedAt: null,
        since
      })
    })

    sendSectionRequest({
      slot: `${visitKey}:${tocId}`,
      provider,
      payload: { msg: HISTORY_SECTION_MSG, mode: 'heading-status', documentId, tocId, since },
      timeoutMs: HEADING_STATUS_TIMEOUT_MS,
      parse: (data) => parseHeadingStatusReply(data, documentId, tocId, since),
      onMatched: (reply) => {
        const current = store.getState()
        if (current.visitKey !== visitKey || current.viewedTocIds.has(tocId)) return
        store.setState({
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
        onHeadingStatusRead(reply.status)
      },
      onFailed: () => {
        const current = store.getState()
        const entry = current.headingStatusByTocId.get(tocId)
        if (current.visitKey !== visitKey || entry?.status !== 'pending' || entry.since !== since) {
          return
        }
        store.setState({
          headingStatusByTocId: mutateMap(current.headingStatusByTocId, tocId, {
            status: 'unknown',
            changedAt: null,
            since
          })
        })
      }
    })
  }

  const clearHeading = (tocId: string): void => {
    const state = store.getState()
    if (state.visitKey) cleanupSlot(`${state.visitKey}:${tocId}`)
    const next = mutateMap(state.headingStatusByTocId, tocId)
    if (next !== state.headingStatusByTocId) {
      store.setState({ headingStatusByTocId: next })
    }
  }

  const markViewed = (tocId: string): void => {
    if (!tocId) return
    const state = store.getState()
    if (state.visitKey) cleanupSlot(`${state.visitKey}:${tocId}`)
    if (
      state.viewedTocIds.has(tocId) &&
      !state.changedTocIds.has(tocId) &&
      !state.headingStatusByTocId.has(tocId)
    ) {
      return
    }
    const nextViewed = new Set(state.viewedTocIds)
    nextViewed.add(tocId)
    store.setState({
      viewedTocIds: nextViewed,
      changedTocIds: withoutSetItem(state.changedTocIds, tocId),
      headingStatusByTocId: mutateMap(state.headingStatusByTocId, tocId)
    })
  }

  const sync = (params: {
    documentId: string | null
    userId: string | null
    provider: ProviderStatelessPort | null
    ready?: boolean
  }): (() => void) => {
    const nextCtx: ActiveSyncContext = {
      documentId: params.documentId,
      userId: params.userId,
      provider: params.provider,
      ready: params.ready ?? true
    }
    if (params.provider !== boundProvider) {
      if (activeCleanups.has('toc')) tocFetchKey = null
      cleanupAllSlots()
      boundProvider = params.provider
    }
    syncCtx = nextCtx
    initVisit(nextCtx.documentId, nextCtx.userId)
    maybeRequestChangedToc()

    return () => {
      if (syncCtx === nextCtx) {
        syncCtx = { documentId: null, userId: null, provider: null, ready: false }
      }
    }
  }

  return {
    store,
    controller: {
      resolveLastLeft,
      probeHeading,
      clearHeading,
      markViewed,
      reset
    },
    sync
  }
}

const prodLastLeftLoader: LastLeftLoader = async (documentId, memberId) => {
  try {
    const { getWorkspaceMemberLastLeft } = await import('@api')
    const { data, error } = await getWorkspaceMemberLastLeft({ documentId, memberId })
    if (error) return { lastLeft: null, error: true }
    const raw = data?.last_connection_closed_at
    return { lastLeft: isValidIsoTimestamp(raw) ? raw : null, error: false }
  } catch {
    return { lastLeft: null, error: true }
  }
}

const defaultInstance = createSectionChangesController({
  lastLeftLoader: prodLastLeftLoader
})

export const useSectionChanges: UseBoundStore<StoreApi<SectionChangesState>> = defaultInstance.store

export const sectionChanges: SectionChangesController = defaultInstance.controller

/** Mounted ONCE in `DocumentLayouts.tsx` so it survives `#history` & Wide TOC <-> Tick rail. */
export function useSectionChangesSync(provider: HocuspocusProvider | null): void {
  const userId = useAuthStore((s) => s.profile?.id ?? null)
  const { documentId, providerSyncing, providerOffline } = useStore(
    useShallow((s) => ({
      documentId: selectDocumentId(s) ?? null,
      providerSyncing: s.settings.editor.providerSyncing,
      providerOffline: s.settings.providerStatus === 'offline'
    }))
  )

  const port = useMemo(() => (provider ? adaptHocuspocusProvider(provider) : null), [provider])

  useEffect(() => {
    return defaultInstance.sync({
      documentId,
      userId,
      provider: port,
      ready: !providerSyncing && !providerOffline
    })
  }, [documentId, userId, port, providerSyncing, providerOffline])
}
