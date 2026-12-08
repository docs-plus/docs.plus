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

/**
 * Only media served from this instance's own hypermultimedia upload route is
 * trusted to auto-load on render (#695). Origin must match `publicBaseUrl`
 * strictly so an attacker cannot spoof `/plugins/hypermultimedia/` on another host.
 */
export const isDocsPlusUploadUrl = (
  src: unknown,
  publicBaseUrl: string | null | undefined
): boolean => {
  if (typeof src !== 'string' || !publicBaseUrl) return false
  const trimmed = src.trim()
  if (trimmed.length === 0) return false
  const base = parseHttpUrl(publicBaseUrl.trim())
  const target = parseHttpUrl(trimmed)
  if (!base || !target) return false
  if (target.origin !== base.origin) return false
  if (target.username !== '' || target.password !== '') return false
  return UPLOAD_PATH_PREFIXES.some(
    (prefix) => target.pathname.startsWith(prefix) && target.pathname.length > prefix.length
  )
}

const isLinkMark = (mark: unknown): boolean =>
  isRecord(mark) && (mark.type === 'hyperlink' || mark.type === 'link')

const buildLinkTextNode = (label: string, src: string, existingMarks?: unknown): JsonNode => {
  const marks: unknown[] = Array.isArray(existingMarks) ? [...existingMarks] : []
  const hasLink = marks.some(isLinkMark)
  if (!hasLink && parseHttpUrl(src) !== null) {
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
  publicBaseUrl: string | null | undefined
): DowngradeOutsideMediaResult => {
  let downgraded = 0

  const rewritten = mapNodes(doc, (node) => {
    if (node.type === 'image') {
      const attrs = isRecord(node.attrs) ? node.attrs : {}
      const src = typeof attrs.src === 'string' ? attrs.src.trim() : ''
      if (isDocsPlusUploadUrl(src, publicBaseUrl)) return null
      downgraded += 1
      const alt = typeof attrs.alt === 'string' ? attrs.alt.trim() : ''
      const label = alt || src
      if (label.length === 0) return 'drop'
      return buildLinkTextNode(label, src, node.marks)
    }

    if (node.type === 'video' || node.type === 'audio') {
      const attrs = isRecord(node.attrs) ? node.attrs : {}
      const src = typeof attrs.src === 'string' ? attrs.src.trim() : ''
      if (isDocsPlusUploadUrl(src, publicBaseUrl)) {
        if (
          node.type === 'video' &&
          typeof attrs.poster === 'string' &&
          attrs.poster.trim().length > 0 &&
          !isDocsPlusUploadUrl(attrs.poster, publicBaseUrl)
        ) {
          const cleanAttrs = { ...attrs }
          delete cleanAttrs.poster
          return { ...node, attrs: cleanAttrs }
        }
        return null
      }
      downgraded += 1
      const caption = typeof attrs.caption === 'string' ? attrs.caption.trim() : ''
      const label = caption || src
      if (label.length === 0) return { type: 'paragraph' }
      return { type: 'paragraph', content: [buildLinkTextNode(label, src)] }
    }

    return null
  })

  return { doc: rewritten, downgraded }
}
