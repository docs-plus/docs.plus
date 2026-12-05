import { LEGACY_MEDIA_NODE_RENAMES } from '@docs.plus/doc-diff'

import type { PrismaClient } from '../generated/prisma/client'
import { dbLogger } from './logger'
import { ydocToPmJson } from './nested-flat-migration'
import { sanitizePlainText } from './sanitizePlainText'

type PmNode = {
  type?: string
  text?: string
  attrs?: Record<string, unknown>
  content?: PmNode[]
}

export type DocumentGridPreview = {
  heading: string | null
  lines: string[]
  list?: string[]
  imageSrc?: string
}

export const EMPTY_DOCUMENT_GRID_PREVIEW: DocumentGridPreview = {
  heading: null,
  lines: []
}

const LINE_MAX = 80
const MAX_LINES = 4
const MAX_LIST = 3

const LIST_TYPES = new Set(['bulletList', 'orderedList', 'taskList'])

const canonicalNodeType = (type: string | undefined): string =>
  type ? (LEGACY_MEDIA_NODE_RENAMES[type] ?? type) : ''

const nodeText = (node: PmNode): string => {
  if (typeof node.text === 'string') return node.text
  if (!Array.isArray(node.content)) return ''
  return node.content.map(nodeText).join('')
}

const isOwnHouseImageSrc = (src: string, documentId: string): boolean => {
  // eslint-disable-next-line no-control-regex
  const collapsed = src.replace(/[\u0000-\u0020]+/g, '')
  if (/^(javascript|data|vbscript|file|blob):/i.test(collapsed)) return false
  if (!/^https?:\/\//i.test(src)) return false
  return src.includes(`/plugins/hypermultimedia/${documentId}/`)
}

const imageSrcFromNode = (node: PmNode, documentId: string): string | undefined => {
  if (canonicalNodeType(node.type) !== 'image') return undefined
  const src = node.attrs?.src
  if (typeof src !== 'string' || !isOwnHouseImageSrc(src, documentId)) return undefined
  return src
}

const findImageSrc = (node: PmNode, documentId: string): string | undefined => {
  const own = imageSrcFromNode(node, documentId)
  if (own) return own
  if (!Array.isArray(node.content)) return undefined
  for (const child of node.content) {
    const found = findImageSrc(child, documentId)
    if (found) return found
  }
  return undefined
}

const listItems = (node: PmNode): string[] => {
  if (!Array.isArray(node.content)) return []
  const items: string[] = []
  for (const child of node.content) {
    if (items.length >= MAX_LIST) break
    const text = sanitizePlainText(nodeText(child), LINE_MAX)
    if (text) items.push(text)
  }
  return items
}

/** SQL NULL stays null (never extracted). Anything else becomes a typed preview. */
export const parseDocumentGridPreview = (value: unknown): DocumentGridPreview | null => {
  if (value == null) return null
  if (typeof value !== 'object' || Array.isArray(value)) return { ...EMPTY_DOCUMENT_GRID_PREVIEW }

  const rec = value as Record<string, unknown>
  const heading = typeof rec.heading === 'string' ? rec.heading : null
  const lines = Array.isArray(rec.lines)
    ? rec.lines.filter((line): line is string => typeof line === 'string')
    : []
  const preview: DocumentGridPreview = { heading, lines }
  if (Array.isArray(rec.list)) {
    const list = rec.list.filter((item): item is string => typeof item === 'string')
    if (list.length > 0) preview.list = list
  }
  if (typeof rec.imageSrc === 'string' && rec.imageSrc) preview.imageSrc = rec.imageSrc
  return preview
}

export const previewFromPmJson = (
  json: unknown,
  options: { documentId: string }
): DocumentGridPreview => {
  const root = json as { content?: unknown } | null
  if (!root || !Array.isArray(root.content)) return { ...EMPTY_DOCUMENT_GRID_PREVIEW }

  let heading: string | null = null
  const lines: string[] = []
  let list: string[] | undefined
  let imageSrc: string | undefined

  for (const raw of root.content) {
    if (!raw || typeof raw !== 'object') continue
    const node = raw as PmNode
    const type = node.type ?? ''

    if (type === 'heading') {
      const text = sanitizePlainText(nodeText(node), LINE_MAX)
      if (heading === null && text) heading = text
      else if (text && lines.length < MAX_LINES) lines.push(text)
      continue
    }

    if (type === 'paragraph') {
      const text = sanitizePlainText(nodeText(node), LINE_MAX)
      if (text && lines.length < MAX_LINES) lines.push(text)
      if (!imageSrc) imageSrc = findImageSrc(node, options.documentId)
      continue
    }

    if (LIST_TYPES.has(type) && !list) {
      const items = listItems(node)
      if (items.length > 0) list = items
      continue
    }

    if (!imageSrc) imageSrc = findImageSrc(node, options.documentId)
  }

  const preview: DocumentGridPreview = { heading, lines }
  if (list) preview.list = list
  if (imageSrc) preview.imageSrc = imageSrc
  return preview
}

const previewOf = (json: unknown, options: { documentId: string }): DocumentGridPreview => {
  if (json === null) return { ...EMPTY_DOCUMENT_GRID_PREVIEW }
  try {
    return previewFromPmJson(json, options)
  } catch {
    return { ...EMPTY_DOCUMENT_GRID_PREVIEW }
  }
}

export const extractDocumentGridPreview = (
  data: Buffer | Uint8Array | null | undefined,
  options: { documentId: string }
): DocumentGridPreview => {
  const decoded = data ? ydocToPmJson(data) : null
  return previewOf(decoded?.ok ? decoded.json : null, options)
}

/** Lazy-fills `preview` only when SQL NULL. Prisma `update` would stamp `@updatedAt` and rewrite Last modified. */
const persistMissingDocumentGridPreview = async (
  prisma: PrismaClient,
  documentId: string,
  preview: DocumentGridPreview
): Promise<void> => {
  const payload = JSON.stringify(preview)
  await prisma.$executeRaw`
    UPDATE "DocumentMetadata"
    SET preview = CAST(${payload}::text AS jsonb)
    WHERE "documentId" = ${documentId}
      AND preview IS NULL
  `
}

export const fillMissingDocumentPreviews = async (
  prisma: PrismaClient,
  documentIds: string[]
): Promise<Map<string, DocumentGridPreview>> => {
  const filled = new Map<string, DocumentGridPreview>()
  if (documentIds.length === 0) return filled

  let latest: { documentId: string; data: Uint8Array }[] = []
  try {
    latest = await prisma.$queryRaw<{ documentId: string; data: Uint8Array }[]>`
      SELECT DISTINCT ON ("documentId") "documentId", data
      FROM "Documents"
      WHERE "documentId" = ANY(${documentIds})
      ORDER BY "documentId", version DESC
    `
  } catch (err) {
    dbLogger.warn({ err }, 'Failed to load snapshots for document previews')
    for (const documentId of documentIds) filled.set(documentId, { ...EMPTY_DOCUMENT_GRID_PREVIEW })
    return filled
  }

  const dataMap = new Map(latest.map((row) => [row.documentId, row.data]))
  const extracted = documentIds.map((documentId) => ({
    documentId,
    preview: extractDocumentGridPreview(dataMap.get(documentId) ?? null, { documentId })
  }))

  await Promise.all(
    extracted.map(({ documentId, preview }) =>
      persistMissingDocumentGridPreview(prisma, documentId, preview).catch((err) => {
        dbLogger.warn({ err, documentId }, 'Failed to persist document preview')
      })
    )
  )

  for (const { documentId, preview } of extracted) filled.set(documentId, preview)
  return filled
}
