/**
 * Two contracts, and getting one wrong ships escaped markup or unescaped user
 * input in DKIM-signed mail. `avatar`, `button`, `footerLinks`, and
 * `renderRunsHtml` return HTML, so a template injects them raw with `<%~ %>`.
 * Every other member returns plain text and goes through `<%= %>`, which escapes it.
 */

import {
  APP_NAME,
  APP_URL,
  COLORS,
  DARK_COLORS,
  FONT_STACK,
  LEGAL_OPERATOR,
  LEGAL_POSTAL_ADDRESS,
  RADIUS,
  resolveAppUrl
} from './tokens'
import type { DigestChangeRun } from './types'

const OAUTH_AVATAR_HOST_PATTERN = /^lh\d+\.googleusercontent\.com$/i
const AVATAR_BUCKET_PREFIX = '/storage/v1/object/public/user_avatars/'
const ENCODED_TRAVERSAL_PATTERN = /%(?:2e|2f|5c|00)/i

function hasControlOrBackslash(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f || code === 0x5c) return true
  }
  return false
}

function parseAllowedStorageOrigin(supabaseOrigin?: string | null): string | null {
  if (typeof supabaseOrigin !== 'string') return null
  const trimmed = supabaseOrigin.trim()
  if (!trimmed || hasControlOrBackslash(trimmed)) return null

  try {
    const parsed = new URL(trimmed)
    if (parsed.username || parsed.password) return null
    if (parsed.protocol === 'https:') return parsed.origin
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return parsed.origin
    }
    return null
  } catch {
    return null
  }
}

function hasSafeBucketPath(rawPath: string, normalizedPath: string): boolean {
  if (!rawPath.startsWith(AVATAR_BUCKET_PREFIX)) return false
  if (!normalizedPath.startsWith(AVATAR_BUCKET_PREFIX)) return false
  if (rawPath.includes('//') || normalizedPath.includes('//')) return false
  if (rawPath.includes('..') || normalizedPath.includes('..')) return false
  if (ENCODED_TRAVERSAL_PATTERN.test(rawPath) || ENCODED_TRAVERSAL_PATTERN.test(normalizedPath)) {
    return false
  }

  const rawTail = rawPath.slice(AVATAR_BUCKET_PREFIX.length)
  const normalizedTail = normalizedPath.slice(AVATAR_BUCKET_PREFIX.length)
  if (!rawTail || !normalizedTail) return false

  if (rawTail.split('/').some((seg) => !seg || seg === '.' || seg === '..')) return false
  if (normalizedTail.split('/').some((seg) => !seg || seg === '.' || seg === '..')) return false

  try {
    const decoded = decodeURIComponent(normalizedTail)
    if (
      !decoded.trim() ||
      hasControlOrBackslash(decoded) ||
      decoded.includes('..') ||
      decoded.includes('//') ||
      ENCODED_TRAVERSAL_PATTERN.test(decoded)
    ) {
      return false
    }
    if (decoded.split('/').some((seg) => !seg.trim() || seg === '.' || seg === '..')) return false
  } catch {
    return false
  }

  return true
}

// Action links, footer links, and document URLs must be http(s) only so
// `javascript:` or malformed values can never land inside DKIM-signed mail.
export function safeHttpUrl(value: string | undefined): string | undefined {
  if (!value) return undefined
  try {
    const { protocol } = new URL(value)
    return protocol === 'http:' || protocol === 'https:' ? value : undefined
  } catch {
    return undefined
  }
}

/** Allows only Google OAuth avatars and the configured Supabase `user_avatars` bucket. */
export function safeAvatarSrc(value: unknown, supabaseOrigin?: string | null): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || hasControlOrBackslash(trimmed)) return undefined
  if (!/^https?:\/\//i.test(trimmed)) return undefined

  const schemeEnd = trimmed.indexOf('://')
  if (schemeEnd === -1) return undefined
  const afterScheme = trimmed.slice(schemeEnd + 3)
  const authorityEnd = afterScheme.search(/[/?#]/)
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd)
  if (authority.includes('@')) return undefined

  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return undefined
  }

  if (url.username || url.password) return undefined
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined

  if (
    url.protocol === 'https:' &&
    url.port === '' &&
    OAUTH_AVATAR_HOST_PATTERN.test(url.hostname)
  ) {
    return url.href
  }

  const storageOrigin = parseAllowedStorageOrigin(supabaseOrigin)
  if (!storageOrigin || url.origin !== storageOrigin) return undefined

  if (authorityEnd === -1 || afterScheme[authorityEnd] !== '/') return undefined
  const rawPathAndRest = afterScheme.slice(authorityEnd)
  const queryOrHash = rawPathAndRest.search(/[?#]/)
  const rawPath = queryOrHash === -1 ? rawPathAndRest : rawPathAndRest.slice(0, queryOrHash)

  return hasSafeBucketPath(rawPath, url.pathname) ? url.href : undefined
}

export function avatar(
  name: string,
  avatarUrl?: string,
  size: number = 40,
  supabaseOrigin?: string | null
): string {
  const src = safeAvatarSrc(avatarUrl, supabaseOrigin)
  if (src) {
    return `<img src="${escapeHtml(src)}" width="${size}" height="${size}" alt="${escapeHtml(name)}" style="display: block; width: ${size}px; height: ${size}px; border-radius: 50%; object-fit: cover; border: 0;">`
  }

  const fontSize = Math.floor(size * 0.4)
  const firstCodePoint = [...(name || '').trim()][0] || 'U'
  const initial = escapeHtml(firstCodePoint.toUpperCase())
  return `<table role="presentation" cellpadding="0" cellspacing="0" width="${size}" height="${size}" bgcolor="${COLORS.primary}" style="width: ${size}px; height: ${size}px; border-radius: 50%; background-color: ${COLORS.primary};">
    <tr>
      <td width="${size}" height="${size}" align="center" valign="middle" bgcolor="${COLORS.primary}" style="color: ${COLORS.white}; font-weight: 600; font-size: ${fontSize}px; line-height: ${size}px; font-family: ${FONT_STACK}; border-radius: 50%;">${initial}</td>
    </tr>
  </table>`
}

export function button(
  text: string,
  url: string,
  variant: 'primary' | 'secondary' = 'primary'
): string {
  const bgColor = variant === 'primary' ? COLORS.primary : COLORS.white
  const textColor = variant === 'primary' ? COLORS.white : COLORS.primaryInk
  const border = variant === 'secondary' ? `border: 1px solid ${COLORS.primary};` : ''
  const cls = variant === 'primary' ? 'dp-btn' : 'dp-btn-secondary'
  const safeUrl = safeHttpUrl(url)
  const label = escapeHtml(text)
  const content = safeUrl
    ? `<a href="${escapeHtml(safeUrl)}" class="${cls}" style="display: inline-block; color: ${textColor}; text-decoration: none; font-family: ${FONT_STACK}; font-size: 14px; font-weight: 600; line-height: 20px;">${label}</a>`
    : `<span class="${cls}" style="display: inline-block; color: ${textColor}; font-family: ${FONT_STACK}; font-size: 14px; font-weight: 600; line-height: 20px;">${label}</span>`

  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse: separate;"><tr><td align="center" valign="middle" bgcolor="${bgColor}" class="${cls}" style="background-color: ${bgColor}; border-radius: ${RADIUS.md}; padding: 10px 20px; ${border}">${content}</td></tr></table>`
}

export function notificationIcon(type: string): string {
  switch (type) {
    case 'mention':
      return '@'
    case 'reply':
      return '↩'
    case 'reaction':
      // Reaction previews already lead with the actual reaction emoji; omit a hardcoded heart.
      return ''
    case 'thread_message':
      return '💬'
    case 'message':
      return '✉'
    case 'channel_event':
      return '📢'
    default:
      return '•'
  }
}

/**
 * A resolved footer. The label and the URL arrive together, so they cannot
 * describe different scopes. Choosing which action a mail offers is the
 * sender's job, because only the sender knows what kind of mail it is.
 */
export interface EmailFooter {
  unsubscribeUrl: string
  unsubscribeText: string
  preferencesUrl: string
  unfollowDocUrl?: string
  weeklyUrl?: string
}

// Used when the signing secret is unset. The link carries no token and the
// route rejects it, which the reader can report. A silent omission cannot be.
function unsignedFooter(appUrl?: string): EmailFooter {
  const baseUrl = resolveAppUrl(appUrl)
  return {
    unsubscribeUrl: `${baseUrl}/unsubscribe`,
    unsubscribeText: 'Unsubscribe',
    preferencesUrl: `${baseUrl}/#settings?tab=notifications`
  }
}

function resolveFooterItems(
  footer?: EmailFooter,
  appUrl?: string
): Array<{ label: string; url: string }> {
  const fallback = resolveAppUrl(appUrl)
  const resolved = footer ?? unsignedFooter(appUrl)
  const safe = (url: string) => safeHttpUrl(url) ?? fallback
  const items: Array<{ label: string; url: string }> = [
    { label: 'Manage preferences', url: safe(resolved.preferencesUrl) }
  ]
  if (resolved.unfollowDocUrl) {
    items.push({ label: 'Unfollow doc', url: safe(resolved.unfollowDocUrl) })
  }
  if (resolved.weeklyUrl) {
    items.push({ label: 'Switch to weekly', url: safe(resolved.weeklyUrl) })
  }
  items.push({ label: resolved.unsubscribeText, url: safe(resolved.unsubscribeUrl) })
  return items
}

export function footerLinks(footer?: EmailFooter, appUrl?: string): string {
  const sep = `<span class="dp-meta" style="color: ${COLORS.sheetBorder}; margin: 0 6px;">&middot;</span>`
  return resolveFooterItems(footer, appUrl)
    .map(
      (item) =>
        `<a href="${escapeHtml(item.url)}" class="dp-link" style="color: ${COLORS.primaryInk}; font-weight: 600; text-decoration: none;">${escapeHtml(item.label)}</a>`
    )
    .join(sep)
}

/** The plain-text twin. Both parts of one mail must offer the same sanitized links. */
export function footerLinksText(footer?: EmailFooter, appUrl?: string): string {
  return resolveFooterItems(footer, appUrl)
    .map((item) => `${item.label}: ${item.url}`)
    .join('\n')
}

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

function formatAgo(startedAt: number, now: number): string {
  const elapsed = now - startedAt
  if (elapsed < 2 * MINUTE_MS) return 'just now'
  if (elapsed < HOUR_MS) return `${Math.max(2, Math.round(elapsed / MINUTE_MS))} minutes ago`
  if (elapsed < DAY_MS) {
    const hours = Math.round(elapsed / HOUR_MS)
    return hours === 1 ? '1 hour ago' : `${hours} hours ago`
  }
  if (elapsed < 7 * DAY_MS) {
    const days = Math.round(elapsed / DAY_MS)
    return days === 1 ? '1 day ago' : `${days} days ago`
  }
  return `on ${new Date(startedAt).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC'
  })}`
}

/**
 * The window starts at Last left, so it is often minutes and a bare date read as
 * broken. Resolved once in `walkDigest` so HTML and plain text cannot drift.
 */
export function changeWindowLine(
  since: string,
  fromLastLeft: boolean,
  frequency: 'daily' | 'weekly',
  now?: number | string
): string {
  const startedAt = Date.parse(since)
  const anchor = typeof now === 'string' ? Date.parse(now) : now
  const endedAt = anchor === undefined || Number.isNaN(anchor) ? Date.now() : anchor
  const frequencyLine =
    frequency === 'weekly' ? '✏️ Changed in the last week.' : '✏️ Changed in the last day.'
  // A carrier timestamp can be unparseable, and the seed keeps it on purpose,
  // so "NaN minutes ago" would ship. The frequency line reads no `since`.
  if (Number.isNaN(startedAt)) return frequencyLine
  const frequencyMs = frequency === 'weekly' ? 7 * DAY_MS : DAY_MS
  // Retention clamps a very old Last left. The sections then cover that wider
  // window, so "in the last day" would be false, and "since you left" would too.
  if (!fromLastLeft && endedAt - startedAt > frequencyMs + MINUTE_MS) {
    return `✏️ Changed since ${new Date(startedAt).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC'
    })}.`
  }
  if (!fromLastLeft) return frequencyLine
  return `✏️ Changed since you left, ${formatAgo(startedAt, endedAt)}.`
}

/**
 * A floor, never a census: `Documents.contributors` is per replica and editor
 * only. Resolved once in `walkDigest` so HTML and plain text cannot drift.
 */
export function contributorLine(count?: number): string {
  if (!count || count < 1) return ''
  return count === 1 ? '👤 1 person contributed.' : `👥 ${count} people contributed.`
}

/**
 * A pad url can carry `?chatroom=…` or a fragment of its own, so drop any
 * fragment and append `#notifications`. `${APP_URL}/notifications` was never a route.
 */
export function digestNotificationsUrl(
  documents: ReadonlyArray<{ url: string; notificationsUrl?: string }>,
  appUrl?: string
): string {
  const fallback = resolveAppUrl(appUrl)
  const first = documents[0]
  if (!first) return fallback
  const explicit = safeHttpUrl(first.notificationsUrl)
  if (explicit) return explicit
  const docUrl = safeHttpUrl(first.url)
  return docUrl ? `${docUrl.split('#')[0]}#notifications` : fallback
}

/** Mail cannot mix colours, so the wash is a fixed hex close to the History ground. */
export function changeRunStyle(kind: DigestChangeRun['kind']): string {
  if (kind === 'added') {
    return `background-color:${COLORS.addedWash};color:${COLORS.text};text-decoration:none;border-bottom:2px solid ${COLORS.success};border-radius:2px;padding:0 2px;`
  }
  if (kind === 'removed') {
    return `background-color:${COLORS.removedWash};color:${COLORS.removedInk};text-decoration:line-through;border-radius:2px;padding:0 2px;`
  }
  return ''
}

export function runText(run: DigestChangeRun): string {
  return run.kind === 'gap' ? ' … ' : run.text
}

/** Inserts one space between adjacent removed/added tokens when neither boundary has whitespace. */
export function needsRunSpace(prev: DigestChangeRun | undefined, curr: DigestChangeRun): boolean {
  if (!prev) return false
  const oppositeEdit =
    (prev.kind === 'removed' && curr.kind === 'added') ||
    (prev.kind === 'added' && curr.kind === 'removed')
  if (!oppositeEdit) return false
  return !/\s$/.test(prev.text) && !/^\s/.test(curr.text)
}

export function renderRunsHtml(runs: readonly DigestChangeRun[]): string {
  let out = ''
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i]!
    if (needsRunSpace(runs[i - 1], run)) out += ' '
    if (run.kind === 'added') {
      out += `<ins class="dp-added" style="${changeRunStyle('added')}">${escapeHtml(run.text)}</ins>`
    } else if (run.kind === 'removed') {
      out += `<del class="dp-removed" style="${changeRunStyle('removed')}">${escapeHtml(run.text)}</del>`
    } else if (run.kind === 'gap') {
      out += `<span class="dp-meta" style="color:${COLORS.textMeta};"> … </span>`
    } else {
      out += escapeHtml(run.text)
    }
  }
  return out
}

/** Code-point-safe truncation so emojis and non-BMP characters never split a surrogate pair. */
export function truncate(text: string, maxLength: number): string {
  if (!text) return ''
  const chars = [...text]
  return chars.length > maxLength ? `${chars.slice(0, maxLength).join('')}...` : text
}

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export const DIGEST_CHANNEL_LINES = 5
export const DIGEST_PREVIEW_CHARS = 80

/** Only what `.eta` templates reference through `it.h`. Package-internal callers import directly. */
export const templateHelpers = {
  avatar,
  button,
  notificationIcon,
  changeRunStyle,
  renderRunsHtml,
  truncate,
  DIGEST_PREVIEW_CHARS,
  COLORS,
  DARK_COLORS,
  FONT_STACK,
  RADIUS,
  APP_NAME,
  APP_URL,
  LEGAL_OPERATOR,
  LEGAL_POSTAL_ADDRESS
}

export type TemplateHelpers = typeof templateHelpers
