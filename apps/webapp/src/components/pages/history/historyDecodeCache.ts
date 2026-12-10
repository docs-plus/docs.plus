import { collectBlockClientIds } from '@docs.plus/doc-diff'
import { ProsemirrorTransformer } from '@hocuspocus/transformer'
import { registerHistorySignOutCleanup } from '@stores'
import type { JSONContent } from '@tiptap/core'
import type { HistoryItem } from '@types'
import * as Y from 'yjs'

const decodeHistoryYdoc = (content: string): Y.Doc | null => {
  const ydoc = new Y.Doc()
  try {
    const bin = atob(content)
    const update = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) {
      update[i] = bin.charCodeAt(i)
    }
    Y.applyUpdate(ydoc, update)
    return ydoc
  } catch {
    ydoc.destroy()
    return null
  }
}

const HISTORY_DECODE_CACHE_MAX_BYTES = 16 * 1024 * 1024
const DEFAULT_MAX_ENTRIES = 24

export interface DecodedHistoryVersion {
  readonly doc: JSONContent
  readonly clientIds: readonly (readonly number[])[] | null
  readonly blockTypes: readonly string[] | null
}

interface CacheEntry {
  readonly decoded: DecodedHistoryVersion | null
  readonly watchItem: HistoryItem | null
  readonly decodedBytes: number
  readonly watchItemBytes: number
  readonly bytes: number
}

export interface HistoryDecodeCache {
  bindDocument(documentId: string | undefined): void
  decode(version: number, data: string | undefined): DecodedHistoryVersion | null
  cacheWatchItem(item: HistoryItem): void
  getWatchItem(version: number): HistoryItem | null
  evict(version: number): void
  clear(): void
  stats(): { entries: number; bytes: number; documentId: string | undefined }
}

function isPmDocWithContent(doc: unknown): doc is { content: { type?: string }[] } {
  return typeof doc === 'object' && doc !== null && 'content' in doc && Array.isArray(doc.content)
}

/** Fast approximate heap-size estimate for a decoded ProseMirror JSON tree. */
export function estimateDecodedDocBytes(value: unknown, base64Length = 0): number {
  let bytes = 0
  const stack: unknown[] = [value]

  while (stack.length > 0) {
    const current = stack.pop()
    if (current == null) {
      bytes += 8
      continue
    }
    if (typeof current === 'string') {
      bytes += current.length * 2 + 16
      continue
    }
    if (typeof current === 'number' || typeof current === 'boolean') {
      bytes += 8
      continue
    }
    if (Array.isArray(current)) {
      bytes += 32
      for (let i = 0; i < current.length; i += 1) stack.push(current[i])
      continue
    }
    if (typeof current === 'object') {
      bytes += 48
      const record = current as Record<string, unknown>
      for (const key in record) {
        if (!Object.prototype.hasOwnProperty.call(record, key)) continue
        bytes += key.length * 2 + 16
        stack.push(record[key])
      }
    }
  }

  return Math.max(bytes, Math.ceil(base64Length * 0.75))
}

export function estimateClientIdsBytes(clientIds: readonly (readonly number[])[] | null): number {
  if (!clientIds) return 0
  let bytes = 32
  for (let i = 0; i < clientIds.length; i += 1) {
    bytes += 32 + clientIds[i].length * 8
  }
  return bytes
}

export function estimateWatchItemBytes(item: HistoryItem): number {
  let bytes = 64
  if (item.data) bytes += item.data.length * 2 + 16
  if (item.createdAt) bytes += item.createdAt.length * 2 + 16
  if (item.commitMessage) bytes += item.commitMessage.length * 2 + 16
  return bytes
}

function compactWatchItem(item: HistoryItem): HistoryItem {
  return {
    version: item.version,
    createdAt: item.createdAt,
    ...(item.commitMessage !== undefined ? { commitMessage: item.commitMessage } : {}),
    data: item.data
  }
}

function makeCacheEntry(
  decoded: DecodedHistoryVersion | null,
  decodedBytes: number,
  watchItem: HistoryItem | null,
  watchItemBytes: number
): CacheEntry {
  return {
    decoded,
    watchItem,
    decodedBytes,
    watchItemBytes,
    bytes: decodedBytes + watchItemBytes
  }
}

/**
 * Single-pass LRU decode cache for `#history` snapshots.
 * Extracts `{ doc, clientIds, blockTypes }` inside ONE `Y.Doc` lifecycle (1 `Y.applyUpdate`
 * across editor apply, Compare, and Authors) and caches compact `history.watch` snapshots
 * within the same 16 MB / 24-entry LRU budget so revisiting a version sends 0 watch frames.
 */
export function createHistoryDecodeCache(options?: {
  maxBytes?: number
  maxEntries?: number
}): HistoryDecodeCache {
  const maxBytes = options?.maxBytes ?? HISTORY_DECODE_CACHE_MAX_BYTES
  const maxEntries = options?.maxEntries ?? DEFAULT_MAX_ENTRIES

  let scopedDocumentId: string | undefined
  let totalBytes = 0
  const cache = new Map<number, CacheEntry>()

  const touch = (version: number, entry: CacheEntry): void => {
    cache.delete(version)
    cache.set(version, entry)
  }

  const storeEntry = (version: number, entry: CacheEntry): void => {
    // Oversized check runs BEFORE mutating or evicting any entry (including this version's watchItem).
    if (entry.bytes > maxBytes) return

    const existing = cache.get(version)
    if (existing) {
      totalBytes -= existing.bytes
      cache.delete(version)
    }

    while (cache.size > 0 && (cache.size >= maxEntries || totalBytes + entry.bytes > maxBytes)) {
      const oldestKey = cache.keys().next().value
      if (oldestKey === undefined) break
      const oldest = cache.get(oldestKey)
      if (oldest) totalBytes -= oldest.bytes
      cache.delete(oldestKey)
    }

    cache.set(version, entry)
    totalBytes += entry.bytes
  }

  return {
    bindDocument(documentId: string | undefined) {
      if (scopedDocumentId === documentId) return
      scopedDocumentId = documentId
      cache.clear()
      totalBytes = 0
    },

    decode(version: number, data: string | undefined): DecodedHistoryVersion | null {
      if (data == null || data === '') return null

      const hit = cache.get(version)
      if (hit?.decoded) {
        touch(version, hit)
        return hit.decoded
      }

      const ydoc = decodeHistoryYdoc(data)
      if (!ydoc) return null

      try {
        const doc = ProsemirrorTransformer.fromYdoc(ydoc).default
        if (doc == null) return null

        const hasBlocks = isPmDocWithContent(doc)
        const clientIds = hasBlocks ? collectBlockClientIds(ydoc, doc.content.length) : null
        const blockTypes = hasBlocks ? doc.content.map((node) => node?.type ?? '') : null
        const decoded: DecodedHistoryVersion = { doc, clientIds, blockTypes }
        const decodedBytes =
          estimateDecodedDocBytes(doc, data.length) + estimateClientIdsBytes(clientIds)

        const retainedWatch =
          hit?.watchItem && decodedBytes + hit.watchItemBytes <= maxBytes ? hit : null
        storeEntry(
          version,
          makeCacheEntry(
            decoded,
            decodedBytes,
            retainedWatch?.watchItem ?? null,
            retainedWatch?.watchItemBytes ?? 0
          )
        )
        return decoded
      } catch {
        return null
      } finally {
        ydoc.destroy()
      }
    },

    cacheWatchItem(item: HistoryItem): void {
      if (!item.data) return
      const snapshot = compactWatchItem(item)
      const watchItemBytes = estimateWatchItemBytes(snapshot)
      const existing = cache.get(snapshot.version)
      storeEntry(
        snapshot.version,
        makeCacheEntry(
          existing?.decoded ?? null,
          existing?.decodedBytes ?? 0,
          snapshot,
          watchItemBytes
        )
      )
    },

    getWatchItem(version: number): HistoryItem | null {
      const hit = cache.get(version)
      if (!hit?.watchItem?.data) return null
      touch(version, hit)
      return hit.watchItem
    },

    evict(version: number): void {
      const existing = cache.get(version)
      if (!existing) return
      totalBytes -= existing.bytes
      cache.delete(version)
    },

    clear() {
      cache.clear()
      totalBytes = 0
    },

    stats() {
      return { entries: cache.size, bytes: totalBytes, documentId: scopedDocumentId }
    }
  }
}

const defaultCache = createHistoryDecodeCache()

registerHistorySignOutCleanup(() => {
  defaultCache.clear()
  defaultCache.bindDocument(undefined)
})

export function bindHistoryDecodeCache(documentId: string | undefined): void {
  defaultCache.bindDocument(documentId)
}

export function decodeHistorySnapshot(
  version: number,
  data: string | undefined
): DecodedHistoryVersion | null {
  return defaultCache.decode(version, data)
}

export function cacheHistoryWatchItem(item: HistoryItem): void {
  defaultCache.cacheWatchItem(item)
}

export function getCachedHistoryWatchItem(version: number): HistoryItem | null {
  return defaultCache.getWatchItem(version)
}

export function evictHistoryDecodeCacheEntry(version: number): void {
  defaultCache.evict(version)
}

export function clearHistoryDecodeCache(): void {
  defaultCache.clear()
}

export function getHistoryDecodeCacheStats(): {
  entries: number
  bytes: number
  documentId: string | undefined
} {
  return defaultCache.stats()
}
