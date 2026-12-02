import { collectBlockClientIds } from '@docs.plus/doc-diff'
import { ProsemirrorTransformer } from '@hocuspocus/transformer'

import { decodeHistoryYdoc, tryGetProsemirrorFromHistoryYdoc } from './helpers'

export const HISTORY_DECODE_CACHE_MAX_BYTES = 16 * 1024 * 1024
const MAX_ENTRIES = 24

interface CacheEntry {
  doc: unknown
  bytes: number
  clientIds?: number[][] | null
}

let scopedDocumentId: string | undefined
let totalBytes = 0
const cache = new Map<number, CacheEntry>()

function touch(version: number, entry: CacheEntry): CacheEntry {
  cache.delete(version)
  cache.set(version, entry)
  return entry
}

export function isPmDocWithContent(doc: unknown): doc is { content: { type?: string }[] } {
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

function storeEntry(version: number, doc: unknown, bytes: number, clientIds?: number[][] | null) {
  const existing = cache.get(version)
  if (existing) {
    totalBytes -= existing.bytes
    cache.delete(version)
  }

  // Never exceed the 16 MB byte cap even for a single giant version: return it
  // uncached rather than retaining > 16 MB in module memory.
  if (bytes > HISTORY_DECODE_CACHE_MAX_BYTES) return

  while (
    cache.size > 0 &&
    (cache.size >= MAX_ENTRIES || totalBytes + bytes > HISTORY_DECODE_CACHE_MAX_BYTES)
  ) {
    const oldestKey = cache.keys().next().value
    if (oldestKey === undefined) break
    const oldest = cache.get(oldestKey)
    if (oldest) totalBytes -= oldest.bytes
    cache.delete(oldestKey)
  }

  cache.set(version, { doc, bytes, clientIds })
  totalBytes += bytes
}

export function bindHistoryDecodeCache(documentId: string | undefined): void {
  if (scopedDocumentId === documentId) return
  scopedDocumentId = documentId
  cache.clear()
  totalBytes = 0
}

export function getCachedProsemirrorFromHistoryYdoc(
  version: number,
  data: string | undefined
): unknown | null {
  if (data == null || data === '') return null

  const hit = cache.get(version)
  if (hit) {
    return touch(version, hit).doc ?? null
  }

  const doc = tryGetProsemirrorFromHistoryYdoc(data)
  if (doc == null) return null

  const bytes = estimateDecodedDocBytes(doc, data.length)
  storeEntry(version, doc, bytes)
  return doc
}

/**
 * Decodes Yjs at most once to produce both the ProseMirror JSON and per-block
 * live Yjs clientIDs (destroying the temporary `Y.Doc` in `finally`).
 */
export function getCachedProsemirrorAndBlockClientIds(
  version: number,
  data: string | undefined
): { doc: unknown; clientIds: number[][] | null } | null {
  if (data == null || data === '') return null

  const hit = cache.get(version)
  if (hit && hit.clientIds !== undefined) {
    touch(version, hit)
    return { doc: hit.doc, clientIds: hit.clientIds }
  }

  const ydoc = decodeHistoryYdoc(data)
  if (!ydoc) return null

  try {
    const doc = hit ? hit.doc : ProsemirrorTransformer.fromYdoc(ydoc).default
    if (!isPmDocWithContent(doc)) return null

    const clientIds = collectBlockClientIds(ydoc, doc.content.length)
    const bytes = hit ? hit.bytes : estimateDecodedDocBytes(doc, data.length)
    storeEntry(version, doc, bytes, clientIds)
    return { doc, clientIds }
  } catch {
    return null
  } finally {
    ydoc.destroy()
  }
}

export function clearHistoryDecodeCache(): void {
  cache.clear()
  totalBytes = 0
}

export function getHistoryDecodeCacheStats(): {
  entries: number
  bytes: number
  documentId: string | undefined
} {
  return { entries: cache.size, bytes: totalBytes, documentId: scopedDocumentId }
}
