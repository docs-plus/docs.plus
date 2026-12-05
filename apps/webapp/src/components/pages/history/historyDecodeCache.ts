import { collectBlockClientIds } from '@docs.plus/doc-diff'
import { ProsemirrorTransformer } from '@hocuspocus/transformer'
import { registerHistorySignOutCleanup } from '@stores'
import type { JSONContent } from '@tiptap/core'
import * as Y from 'yjs'

const decodeHistoryYdoc = (content: string | undefined): Y.Doc | null => {
  if (content == null || content === '') return null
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

export const HISTORY_DECODE_CACHE_MAX_BYTES = 16 * 1024 * 1024
const DEFAULT_MAX_ENTRIES = 24

export interface DecodedHistoryVersion {
  readonly doc: JSONContent
  readonly clientIds: readonly (readonly number[])[] | null
  readonly blockTypes: readonly string[] | null
}

interface CacheEntry extends DecodedHistoryVersion {
  readonly bytes: number
}

export interface HistoryDecodeCache {
  bindDocument(documentId: string | undefined): void
  decode(version: number, data: string | undefined): DecodedHistoryVersion | null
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

/** Heap-size estimate for per-block Yjs clientID arrays (`32 + sum(32 + row.length * 8)`). */
export function estimateClientIdsBytes(clientIds: readonly (readonly number[])[] | null): number {
  if (!clientIds) return 0
  let bytes = 32
  for (let i = 0; i < clientIds.length; i += 1) {
    bytes += 32 + clientIds[i].length * 8
  }
  return bytes
}

/**
 * Single-pass LRU decode cache for `#history` snapshots.
 * Extracts `{ doc, clientIds, blockTypes }` inside ONE `Y.Doc` lifecycle (1 `Y.applyUpdate`
 * across editor apply, Compare, and Authors) with strict byte accounting including `clientIds`.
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

  const touch = (version: number, entry: CacheEntry): CacheEntry => {
    cache.delete(version)
    cache.set(version, entry)
    return entry
  }

  const storeEntry = (version: number, decoded: DecodedHistoryVersion, bytes: number): void => {
    const existing = cache.get(version)
    if (existing) {
      totalBytes -= existing.bytes
      cache.delete(version)
    }

    // Oversized check runs BEFORE evicting other entries so siblings stay cached.
    if (bytes > maxBytes) return

    while (cache.size > 0 && (cache.size >= maxEntries || totalBytes + bytes > maxBytes)) {
      const oldestKey = cache.keys().next().value
      if (oldestKey === undefined) break
      const oldest = cache.get(oldestKey)
      if (oldest) totalBytes -= oldest.bytes
      cache.delete(oldestKey)
    }

    cache.set(version, { ...decoded, bytes })
    totalBytes += bytes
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
      if (hit) {
        const entry = touch(version, hit)
        return { doc: entry.doc, clientIds: entry.clientIds, blockTypes: entry.blockTypes }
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
        const bytes = estimateDecodedDocBytes(doc, data.length) + estimateClientIdsBytes(clientIds)
        storeEntry(version, decoded, bytes)
        return decoded
      } catch {
        return null
      } finally {
        ydoc.destroy()
      }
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
