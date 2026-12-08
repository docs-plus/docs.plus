import { isRecord } from '../../../lib/isRecord'
import type { TiptapDocJson } from '../../document-content/types'
import { type JsonNode, mapNodes } from '../../document-conversion/domain/mapNodes'
import type { DowngradeOutsideMediaResult } from '../types'

const UPLOAD_PATH_PREFIXES = ['/api/plugins/hypermultimedia/', '/plugins/hypermultimedia/'] as const

const parseHttpUrl = (raw: string): URL | null => {
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed
  } catch {
    return null
  }
}

const parseBaseOrigin = (publicBaseUrl: string | null): string | null =>
  publicBaseUrl ? (parseHttpUrl(publicBaseUrl.trim())?.origin ?? null) : null

const isUploadTarget = (target: URL | null, baseOrigin: string | null): boolean => {
  if (!target || !baseOrigin) return false
  if (target.origin !== baseOrigin) return false
  if (target.username !== '' || target.password !== '') return false
  return UPLOAD_PATH_PREFIXES.some(
    (prefix) => target.pathname.startsWith(prefix) && target.pathname.length > prefix.length
  )
}

/**
 * Only media served from this instance's own hypermultimedia upload route is
 * trusted to auto-load on render (#695). Origin must match `publicBaseUrl`
 * strictly so an attacker cannot spoof `/plugins/hypermultimedia/` on another host.
 */
export const isDocsPlusUploadUrl = (src: unknown, publicBaseUrl: string | null): boolean => {
  if (typeof src !== 'string') return false
  const trimmed = src.trim()
  if (trimmed.length === 0) return false
  return isUploadTarget(parseHttpUrl(trimmed), parseBaseOrigin(publicBaseUrl))
}

const isLinkMark = (mark: unknown): boolean =>
  isRecord(mark) && (mark.type === 'hyperlink' || mark.type === 'link')

const buildLinkTextNode = (
  label: string,
  src: string,
  isHttpUrl: boolean,
  existingMarks?: unknown
): JsonNode => {
  const marks: unknown[] = Array.isArray(existingMarks) ? [...existingMarks] : []
  const hasLink = marks.some(isLinkMark)
  if (!hasLink && isHttpUrl) {
    marks.push({ type: 'hyperlink', attrs: { href: src } })
  }
  const node: JsonNode = { type: 'text', text: label }
  if (marks.length > 0) node.marks = marks
  return node
}

/**
 * Rewrites outside `image`, `video`, and `audio` nodes to plain links so an AI
 * write cannot cause readers' browsers to fetch arbitrary outside hosts on render (#695).
 * docs.plus uploads and known embed players (YouTube, Vimeo, Loom, X, Spotify, SoundCloud)
 * stay as they are.
 */
export const downgradeOutsideMedia = (
  doc: TiptapDocJson,
  publicBaseUrl: string | null
): DowngradeOutsideMediaResult => {
  const baseOrigin = parseBaseOrigin(publicBaseUrl)
  let downgraded = 0

  const rewritten = mapNodes(doc, (node) => {
    if (node.type !== 'image' && node.type !== 'video' && node.type !== 'audio') return null

    const attrs = isRecord(node.attrs) ? node.attrs : {}
    const src = typeof attrs.src === 'string' ? attrs.src.trim() : ''
    const target = src.length > 0 ? parseHttpUrl(src) : null
    const isUpload = isUploadTarget(target, baseOrigin)

    if (node.type === 'image') {
      if (isUpload) return null
      const alt = typeof attrs.alt === 'string' ? attrs.alt.trim() : ''
      const label = alt || src
      if (label.length === 0) return 'drop'
      if (target !== null) downgraded += 1
      return buildLinkTextNode(label, src, target !== null, node.marks)
    }

    if (isUpload) {
      if (node.type === 'video' && typeof attrs.poster === 'string') {
        const poster = attrs.poster.trim()
        if (poster.length > 0 && !isUploadTarget(parseHttpUrl(poster), baseOrigin)) {
          const cleanAttrs = { ...attrs }
          delete cleanAttrs.poster
          return { ...node, attrs: cleanAttrs }
        }
      }
      return null
    }

    const caption = typeof attrs.caption === 'string' ? attrs.caption.trim() : ''
    const label = caption || src
    if (label.length === 0) return { type: 'paragraph' }
    if (target !== null) downgraded += 1
    return { type: 'paragraph', content: [buildLinkTextNode(label, src, target !== null)] }
  })

  return { doc: rewritten, downgraded }
}
