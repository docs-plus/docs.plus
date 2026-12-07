/**
 * Two contracts, and getting one wrong ships escaped markup or unescaped user
 * input in DKIM-signed mail. `avatar`, `button`, `footerLinks`, and
 * `renderRunsHtml` return HTML, so a template injects them raw with `<%~ %>`.
 * Every other member returns plain text and goes through `<%= %>`, which escapes it.
 */

import { trustedAvatarUrl } from '@docs.plus/pad-url'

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
  return trustedAvatarUrl(value, supabaseOrigin) ?? undefined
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

export function button(text: string, url: string): string {
  const bgColor = COLORS.primary
  const textColor = COLORS.white
  const cls = 'dp-btn'
  const safeUrl = safeHttpUrl(url)
  const label = escapeHtml(text)
  const content = safeUrl
    ? `<a href="${escapeHtml(safeUrl)}" class="${cls}" style="display: inline-block; color: ${textColor}; text-decoration: none; font-family: ${FONT_STACK}; font-size: 14px; font-weight: 600; line-height: 20px;">${label}</a>`
    : `<span class="${cls}" style="display: inline-block; color: ${textColor}; font-family: ${FONT_STACK}; font-size: 14px; font-weight: 600; line-height: 20px;">${label}</span>`

  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse: separate;"><tr><td align="center" valign="middle" bgcolor="${bgColor}" class="${cls}" style="background-color: ${bgColor}; border-radius: ${RADIUS.md}; padding: 10px 20px;">${content}</td></tr></table>`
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
    return `background-color:${COLORS.addedWash};color:${COLORS.addedInk};text-decoration:none;border-radius:2px;padding:0 2px;`
  }
  if (kind === 'removed') {
    return `background-color:${COLORS.removedWash};color:${COLORS.removedInk};text-decoration:line-through;border-radius:2px;padding:0 2px;`
  }
  return ''
}

/** Splits runs on `gap` markers and drops whitespace-only groups so HTML and plain text stay aligned. */
export function splitRunGroups(runs: readonly DigestChangeRun[]): DigestChangeRun[][] {
  const groups: DigestChangeRun[][] = []
  let current: DigestChangeRun[] = []
  const flush = () => {
    if (current.some((r) => r.text.trim().length > 0)) groups.push(current)
    current = []
  }
  for (const run of runs) {
    if (run.kind === 'gap') {
      if (current.length > 0) flush()
      continue
    }
    if (run.text.length > 0) current.push(run)
  }
  if (current.length > 0) flush()
  return groups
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

function renderInlineGroupHtml(group: readonly DigestChangeRun[]): string {
  let out = ''
  for (let i = 0; i < group.length; i++) {
    const run = group[i]!
    if (needsRunSpace(group[i - 1], run)) out += ' '
    if (run.kind === 'added') {
      out += `<ins class="dp-added" style="${changeRunStyle('added')}">${escapeHtml(run.text)}</ins>`
    } else if (run.kind === 'removed') {
      out += `<del class="dp-removed" style="${changeRunStyle('removed')}">${escapeHtml(run.text)}</del>`
    } else {
      out += escapeHtml(run.text)
    }
  }
  return out
}

/** Renders inline diff runs as one `<p>` or an Outlook-safe multi-row table split on `gap`. */
export function renderRunsHtml(runs: readonly DigestChangeRun[]): string {
  const groups = splitRunGroups(runs)
  if (groups.length === 0) return ''
  if (groups.length === 1) {
    return `<p dir="auto" class="dp-text" style="margin:10px 0 0;color:${COLORS.text};font-size:15px;line-height:1.55;">${renderInlineGroupHtml(groups[0]!)}</p>`
  }
  const rows = groups
    .map((group, idx) => {
      const isFirst = idx === 0
      const isLast = idx === groups.length - 1
      const pad = isFirst ? '10px 0 8px' : isLast ? '8px 0 0' : '8px 0 8px'
      const sepClass = isFirst ? 'dp-text' : 'dp-text dp-snippet-sep'
      const border = isFirst ? '' : `border-top:1px dashed ${COLORS.sheetBorder};`
      return `<tr><td dir="auto" class="${sepClass}" style="padding:${pad};${border}color:${COLORS.text};font-size:15px;line-height:1.55;">${renderInlineGroupHtml(group)}</td></tr>`
    })
    .join('')
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows}</table>`
}

/** Renders a whole added or removed section preview inside a left-accent callout table. */
export function renderSectionCalloutHtml(
  runs: readonly DigestChangeRun[],
  mode: 'added' | 'removed'
): string {
  const groups = splitRunGroups(runs)
  if (groups.length === 0) return ''
  const isAdded = mode === 'added'
  const bg = isAdded ? COLORS.addedCalloutBg : COLORS.removedCalloutBg
  const border = isAdded ? COLORS.success : COLORS.error
  const ink = isAdded ? COLORS.text : COLORS.textMuted
  const cls = isAdded ? 'dp-callout-added' : 'dp-callout-removed'

  const content =
    groups.length === 1
      ? escapeHtml(groups[0]!.map((r) => r.text).join(''))
      : groups
          .map((group, idx) => {
            const margin = idx === 0 ? '0' : '8px 0 0'
            return `<p dir="auto" style="margin:${margin};color:inherit;">${escapeHtml(group.map((r) => r.text).join(''))}</p>`
          })
          .join('')

  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding-top:8px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td dir="auto" bgcolor="${bg}" class="${cls}" style="background-color:${bg};border-left:3px solid ${border};border-radius:0 6px 6px 0;padding:10px 14px;color:${ink};font-size:14.5px;line-height:1.55;">${content}</td></tr></table></td></tr></table>`
}

/** Renders a compact status pill beside a digest heading. */
export function renderPillHtml(tone: 'added' | 'removed' | 'neutral', label: string): string {
  const styles =
    tone === 'added'
      ? { cls: 'dp-pill-added', bg: COLORS.addedPillBg, ink: COLORS.addedPillInk }
      : tone === 'removed'
        ? { cls: 'dp-pill-removed', bg: COLORS.removedWash, ink: COLORS.removedPillInk }
        : { cls: 'dp-pill-neutral', bg: COLORS.padWell, ink: COLORS.textMuted }
  return `<span class="${styles.cls}" style="display:inline-block;margin-left:4px;padding:1px 7px;border:1px solid transparent;border-radius:999px;background-color:${styles.bg};color:${styles.ink};font-size:11px;font-weight:600;line-height:16px;vertical-align:2px;">${escapeHtml(label)}</span>`
}

interface DarkCssRule {
  frame: 'both' | 'card' | 'sheet'
  selectors: readonly string[]
  outlookAttrs: readonly ('ogsc' | 'ogsb')[]
  bodyRoot?: boolean
  decls: string
}

const DARK_CSS_RULES: readonly DarkCssRule[] = [
  {
    frame: 'both',
    selectors: ['.dp-well'],
    outlookAttrs: ['ogsb'],
    bodyRoot: true,
    decls: `background-color: ${DARK_COLORS.well} !important;`
  },
  {
    frame: 'both',
    selectors: ['.dp-sheet'],
    outlookAttrs: ['ogsc', 'ogsb'],
    decls: `background-color: ${DARK_COLORS.sheet} !important; border-color: ${DARK_COLORS.border} !important;`
  },
  {
    frame: 'card',
    selectors: ['.dp-subcard'],
    outlookAttrs: ['ogsc', 'ogsb'],
    decls: `background-color: ${DARK_COLORS.subcard} !important; border-color: ${DARK_COLORS.border} !important;`
  },
  {
    frame: 'both',
    selectors: ['.dp-divider'],
    outlookAttrs: ['ogsc', 'ogsb'],
    decls: `border-color: ${DARK_COLORS.border} !important;`
  },
  {
    frame: 'both',
    selectors: ['.dp-text'],
    outlookAttrs: ['ogsc', 'ogsb'],
    decls: `color: ${DARK_COLORS.text} !important;`
  },
  {
    frame: 'both',
    selectors: ['.dp-muted', '.dp-meta'],
    outlookAttrs: ['ogsc', 'ogsb'],
    decls: `color: ${DARK_COLORS.muted} !important;`
  },
  {
    frame: 'both',
    selectors: ['.dp-link'],
    outlookAttrs: ['ogsc', 'ogsb'],
    decls: `color: ${DARK_COLORS.primary} !important;`
  },
  {
    frame: 'card',
    selectors: ['.dp-btn'],
    outlookAttrs: ['ogsc', 'ogsb'],
    decls: `background-color: ${DARK_COLORS.primary} !important; color: ${DARK_COLORS.primaryContent} !important;`
  },
  {
    frame: 'card',
    selectors: ['.dp-code'],
    outlookAttrs: ['ogsc', 'ogsb'],
    decls: `background-color: ${DARK_COLORS.codeBg} !important; color: ${DARK_COLORS.codeInk} !important;`
  },
  {
    frame: 'card',
    selectors: ['.dp-tag'],
    outlookAttrs: ['ogsc', 'ogsb'],
    decls: `background-color: ${DARK_COLORS.codeBg} !important; color: ${DARK_COLORS.muted} !important; border-color: ${DARK_COLORS.border} !important;`
  },
  {
    frame: 'sheet',
    selectors: ['.dp-snippet-sep'],
    outlookAttrs: ['ogsc', 'ogsb'],
    decls: `border-top-color: ${DARK_COLORS.border} !important;`
  },
  {
    frame: 'sheet',
    selectors: ['.dp-added'],
    outlookAttrs: ['ogsc', 'ogsb'],
    decls: `background-color: ${DARK_COLORS.addedBg} !important; color: ${DARK_COLORS.addedInk} !important;`
  },
  {
    frame: 'sheet',
    selectors: ['.dp-removed'],
    outlookAttrs: ['ogsc', 'ogsb'],
    decls: `background-color: ${DARK_COLORS.removedBg} !important; color: ${DARK_COLORS.removedInk} !important;`
  },
  {
    frame: 'sheet',
    selectors: ['.dp-callout-added'],
    outlookAttrs: ['ogsc', 'ogsb'],
    decls: `background-color: ${DARK_COLORS.addedCalloutBg} !important; border-left-color: ${DARK_COLORS.addedBorder} !important; color: ${DARK_COLORS.text} !important;`
  },
  {
    frame: 'sheet',
    selectors: ['.dp-callout-removed'],
    outlookAttrs: ['ogsc', 'ogsb'],
    decls: `background-color: ${DARK_COLORS.removedCalloutBg} !important; border-left-color: ${DARK_COLORS.removedBorder} !important; color: ${DARK_COLORS.removedCalloutInk} !important;`
  },
  {
    frame: 'sheet',
    selectors: ['.dp-pill-added'],
    outlookAttrs: ['ogsc', 'ogsb'],
    decls: `background-color: ${DARK_COLORS.addedBg} !important; color: ${DARK_COLORS.addedInk} !important;`
  },
  {
    frame: 'sheet',
    selectors: ['.dp-pill-removed'],
    outlookAttrs: ['ogsc', 'ogsb'],
    decls: `background-color: ${DARK_COLORS.removedBg} !important; color: ${DARK_COLORS.removedInk} !important;`
  },
  {
    frame: 'sheet',
    selectors: ['.dp-pill-neutral'],
    outlookAttrs: ['ogsc', 'ogsb'],
    decls: `background-color: ${DARK_COLORS.codeBg} !important; color: ${DARK_COLORS.codeInk} !important;`
  }
]

/** Builds both `@media (prefers-color-scheme: dark)` and Outlook `[data-ogsc]/[data-ogsb]` CSS from one table. */
export function renderDarkThemeCss(frame: 'card' | 'sheet'): {
  mediaDark: string
  outlookDark: string
} {
  const active = DARK_CSS_RULES.filter((r) => r.frame === 'both' || r.frame === frame)
  const mediaDark = active
    .map((rule) => {
      const sel = rule.bodyRoot ? `body, ${rule.selectors.join(', ')}` : rule.selectors.join(', ')
      return `      ${sel} { ${rule.decls} }`
    })
    .join('\n')
  const outlookDark = active
    .map((rule) => {
      const sels: string[] = []
      for (const attr of rule.outlookAttrs) {
        if (rule.bodyRoot) sels.push(`body[data-${attr}]`)
        for (const s of rule.selectors) {
          if (rule.bodyRoot) sels.push(`[data-${attr}]${s}`)
          sels.push(`[data-${attr}] ${s}`)
        }
      }
      return `    ${sels.join(', ')} { ${rule.decls} }`
    })
    .join('\n')
  return { mediaDark, outlookDark }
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
  renderSectionCalloutHtml,
  renderPillHtml,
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
