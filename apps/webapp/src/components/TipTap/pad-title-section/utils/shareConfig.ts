import { Icons } from '@icons'
import {
  type DocumentEffectiveRole,
  type DocumentGeneralAccess,
  type DocumentGrantRole,
  formatGeneralAccessLabel
} from '@utils/documentAccessPolicy'
import type { DocumentAgentAccessPolicy } from '@utils/fetchDocument'
import { BsReddit } from 'react-icons/bs'
import { FaFacebook } from 'react-icons/fa'
import { FaLinkedin, FaSquareXTwitter, FaWhatsapp } from 'react-icons/fa6'

import type {
  AgentAccessPolicyOption,
  DocumentInviteLink,
  DocumentSharingData,
  EmailChip,
  EmailInviteItemResult,
  GeneralAccessOption,
  GrantExpiryPresetDays,
  InviteLinkExpiryDays,
  InviteLinkExpiryOption,
  InviteLinkRole,
  InviteLinkRoleOption,
  RecentEditorChoice,
  RecentSwitchGroups,
  RecentVisitorChoice,
  ShareFooterAction,
  ShareSurfaceVariant,
  ShareTab,
  ShareTarget,
  SwitchInviteOnlyKeepEntry
} from '../types'

export const MAX_EMAIL_INVITES_PER_REQUEST = 10
export const MAX_GRANT_EXPIRY_DAYS = 365
export const DEFAULT_INVITE_LINK_EXPIRY_DAYS: InviteLinkExpiryDays = 7
export const SHARE_TABS = [{ label: 'Share' }, { label: 'Publish' }] as const

export const GRANT_EXPIRY_PRESETS: readonly { days: GrantExpiryPresetDays; label: string }[] = [
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' }
]

/** Matches the server `HOUSE_EMAIL_REGEX` so client chip checks stay in lockstep with the API. */
const HOUSE_EMAIL_REGEX = /^[\w-]+(\.[\w-]+)*@([a-z\d-]+(\.[a-z\d-]+)*\.[a-z]{2,7})$/i

const INVITE_LINK_ROLE_OPTIONS: readonly InviteLinkRoleOption[] = [
  { value: 'edit', label: 'Can edit', phrase: 'edit' },
  { value: 'comment', label: 'Can comment', phrase: 'comment' },
  { value: 'view', label: 'Can view', phrase: 'view' }
]

export const INVITE_LINK_EXPIRY_OPTIONS: readonly InviteLinkExpiryOption[] = [
  { value: 1, label: '1 day' },
  { value: 7, label: '7 days' },
  { value: 30, label: '30 days' }
]

export const GENERAL_ACCESS_OPTIONS: readonly GeneralAccessOption[] = [
  {
    value: 'invite',
    label: formatGeneralAccessLabel('invite'),
    helper: 'Only people with access can open with the link.'
  },
  {
    value: 'view',
    label: formatGeneralAccessLabel('view'),
    helper: 'Anyone on the internet with the link can read this document.'
  },
  {
    value: 'comment',
    label: formatGeneralAccessLabel('comment'),
    helper: 'Anyone on the internet with the link can read and comment.'
  },
  {
    value: 'edit',
    label: formatGeneralAccessLabel('edit'),
    helper: 'Anyone on the internet with the link can edit this document.'
  }
]

export const COLLABORATOR_ROLE_OPTIONS: readonly { value: DocumentGrantRole; label: string }[] = [
  { value: 'full', label: 'Full access' },
  { value: 'edit', label: 'Can edit' },
  { value: 'comment', label: 'Can comment' },
  { value: 'view', label: 'Can view' }
]

export const AGENT_ACCESS_POLICY_OPTIONS: readonly AgentAccessPolicyOption[] = [
  {
    value: 'owner_only',
    label: 'Only my AI apps can edit',
    description: 'Your connected AI apps can edit. Collaborators’ AI apps are read only.'
  },
  {
    value: 'collaborators_edit',
    label: 'Collaborators’ AI apps can edit',
    description: 'Anyone who can edit this document can also edit through connected AI apps.'
  },
  {
    value: 'read_only',
    label: 'Read only for all AI apps',
    description: 'Connected AI apps can read this document, but cannot make changes.'
  },
  {
    value: 'disabled',
    label: 'Block all AI apps',
    description: 'No connected AI app can read or edit this document.'
  }
]

export const DEFAULT_AGENT_ACCESS_POLICY: DocumentAgentAccessPolicy = 'owner_only'

export const RECENT_EDITOR_OPTIONS: readonly {
  value: RecentEditorChoice
  label: string
  hint?: string
}[] = [
  { value: 'edit', label: 'Keep, can edit', hint: 'Default' },
  { value: 'comment', label: 'Keep, can comment' },
  { value: 'view', label: 'Keep, can view' },
  { value: 'remove', label: 'Remove access' }
]

export const RECENT_VISITOR_OPTIONS: readonly {
  value: RecentVisitorChoice
  label: string
  hint?: string
}[] = [
  { value: 'remove', label: 'Remove access', hint: 'Default' },
  { value: 'comment', label: 'Keep, can comment' },
  { value: 'view', label: 'Keep, can view' }
]

export const SHARE_TARGETS: readonly ShareTarget[] = [
  {
    label: 'Facebook',
    icon: FaFacebook,
    color: 'text-[#1877f2]',
    href: (url) => `https://www.facebook.com/sharer.php?u=${url}`,
    newTab: true
  },
  {
    label: 'X',
    icon: FaSquareXTwitter,
    color: 'text-base-content',
    href: (url) => `https://twitter.com/intent/tweet?url=${url}`,
    newTab: true
  },
  {
    label: 'LinkedIn',
    icon: FaLinkedin,
    color: 'text-[#0a66c2]',
    href: (url) => `https://www.linkedin.com/shareArticle?url=${url}`,
    newTab: true
  },
  {
    label: 'WhatsApp',
    icon: FaWhatsapp,
    color: 'text-[#25d366]',
    href: (url) => `https://wa.me/?text=${url}`,
    newTab: true
  },
  {
    label: 'Reddit',
    icon: BsReddit,
    color: 'text-[#ff4500]',
    href: (url) => `https://reddit.com/submit?url=${url}`,
    newTab: true
  },
  {
    label: 'Email',
    icon: Icons.mail,
    color: 'text-base-content/60',
    href: (url, title) => `mailto:?subject=${title}&body=${url}`,
    newTab: false
  }
]

const ROLE_RANK: Record<DocumentEffectiveRole, number> = {
  view: 1,
  comment: 2,
  edit: 3,
  full: 4,
  owner: 5
}

const GENERAL_FLOOR_RANK: Record<DocumentGeneralAccess, number> = {
  invite: 0,
  view: 1,
  comment: 2,
  edit: 3
}

export function getGeneralAccessOption(access: DocumentGeneralAccess): GeneralAccessOption {
  return GENERAL_ACCESS_OPTIONS.find((item) => item.value === access) ?? GENERAL_ACCESS_OPTIONS[3]
}

export function getGeneralAccessIcon(access: DocumentGeneralAccess) {
  switch (access) {
    case 'invite':
      return Icons.lock
    case 'view':
      return Icons.eye
    case 'comment':
      return Icons.comment
    case 'edit':
      return Icons.pencil
  }
}

export function canUseWebShare(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function'
}

export function triggerNativeShare(args: { title: string; text?: string; url: string }): void {
  if (!canUseWebShare()) return
  navigator.share({ title: args.title, text: args.text, url: args.url }).catch(() => {})
}

/**
 * Single CTA policy for both desktop `SharePopover` and mobile `ShareSheet`:
 * - Only the Invite-only `Share` tab for access managers promotes `Copy invite link`.
 * - On desktop the inline `InviteLinkSection` holds `btn-primary`, so footer `Copy link`
 *   steps down to `'cancel'`; on mobile the footer itself renders `Copy invite link`.
 * - Open documents render an inline primary CTA on `Share`, so footer `Copy link` steps down.
 * - All other states (including the `Publish` tab on Invite-only docs) promote `Copy link`.
 */
export function resolveShareFooterAction(args: {
  copied: boolean
  surface: ShareSurfaceVariant
  visibleTab: ShareTab
  isOpenDocument: boolean
  generalAccess: DocumentGeneralAccess
  canManageAccess: boolean
}): ShareFooterAction {
  const isInviteShareManage =
    args.visibleTab === 'Share' && args.generalAccess === 'invite' && args.canManageAccess
  const primaryAction = isInviteShareManage ? 'invite-link' : 'copy-link'

  if (args.copied) {
    return { primaryAction, copyLinkVariant: 'success' }
  }
  const hasInlineOpenNoticePrimary = args.visibleTab === 'Share' && args.isOpenDocument
  const hasInlineInviteLinkPrimary = args.surface === 'popover' && isInviteShareManage
  return {
    primaryAction,
    copyLinkVariant: hasInlineOpenNoticePrimary || hasInlineInviteLinkPrimary ? 'cancel' : 'primary'
  }
}

/** True when public General access grants a higher effective role than the stored grant. */
export function hasLinkFloorOverride(
  storedRole: DocumentGrantRole,
  effectiveRole: DocumentEffectiveRole
): boolean {
  return ROLE_RANK[effectiveRole] > ROLE_RANK[storedRole]
}

/** Filters selectable invite link roles strictly above General access; Full access is never allowed. */
export function getAllowedInviteLinkRoles(
  generalAccess: DocumentGeneralAccess
): readonly InviteLinkRoleOption[] {
  const floorRank = GENERAL_FLOOR_RANK[generalAccess]
  return INVITE_LINK_ROLE_OPTIONS.filter((opt) => ROLE_RANK[opt.value] > floorRank)
}

export function getInviteLinkRolePhrase(role: InviteLinkRole): string {
  return INVITE_LINK_ROLE_OPTIONS.find((opt) => opt.value === role)?.phrase ?? 'edit'
}

/** Returns the active invite link for an exact allowed role, or null when none exists yet. */
export function findInviteLinkByRole(
  inviteLinks: readonly DocumentInviteLink[] | undefined,
  generalAccess: DocumentGeneralAccess,
  role: InviteLinkRole
): DocumentInviteLink | null {
  if (!inviteLinks?.length) return null
  const allowed = getAllowedInviteLinkRoles(generalAccess)
  if (!allowed.some((opt) => opt.value === role)) return null
  return inviteLinks.find((link) => link.role === role) ?? null
}

/** Picks the highest-role active invite link allowed above the current General access floor. */
export function pickPrimaryInviteLink(
  inviteLinks: readonly DocumentInviteLink[] | undefined,
  generalAccess: DocumentGeneralAccess
): DocumentInviteLink | null {
  if (!inviteLinks?.length) return null
  const allowed = getAllowedInviteLinkRoles(generalAccess)
  for (const option of allowed) {
    const match = inviteLinks.find((link) => link.role === option.value)
    if (match) return match
  }
  return null
}

const DAY_MS = 86_400_000

export function formatInviteLinkExpiryDays(expiresAt: string, now: Date = new Date()): string {
  const remainingMs = Date.parse(expiresAt) - now.getTime()
  const days = Number.isNaN(remainingMs)
    ? DEFAULT_INVITE_LINK_EXPIRY_DAYS
    : Math.max(1, Math.ceil(remainingMs / DAY_MS))
  return `${days} ${days === 1 ? 'day' : 'days'}`
}

export function inferInviteLinkExpiryDays(
  expiresAt: string,
  now: Date = new Date()
): InviteLinkExpiryDays {
  const remainingMs = Date.parse(expiresAt) - now.getTime()
  if (Number.isNaN(remainingMs)) return DEFAULT_INVITE_LINK_EXPIRY_DAYS
  const days = Math.ceil(remainingMs / DAY_MS)
  if (days <= 1) return 1
  if (days <= 7) return 7
  return 30
}

export function formatShortExpiryDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** Formats a grant or transfer expiry timestamp as `Expires in Nd` (or `Expires today`). */
export function formatGrantExpiryCountdown(iso: string, now: Date = new Date()): string {
  const targetMs = Date.parse(iso)
  if (Number.isNaN(targetMs)) return `Expires ${formatShortExpiryDate(iso)}`
  const remainingMs = targetMs - now.getTime()
  if (remainingMs <= 0) return 'Expires today'
  const days = Math.ceil(remainingMs / DAY_MS)
  if (days <= 0) return 'Expires today'
  return `Expires in ${days}d`
}

/** Formats a Date as local `YYYY-MM-DD` for `<input type="date" />`. */
export function formatLocalDateInputValue(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** Valid custom grant expiration bounds (`tomorrow` through `+365 days` in local time). */
export function getGrantExpiryDateBounds(now: Date = new Date()): { min: string; max: string } {
  const minDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  const maxDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + MAX_GRANT_EXPIRY_DAYS)
  return {
    min: formatLocalDateInputValue(minDate),
    max: formatLocalDateInputValue(maxDate)
  }
}

/** Builds a UTC ISO timestamp for local end-of-day (`23:59`) `days` ahead. */
export function buildPresetExpiryIso(days: GrantExpiryPresetDays, now: Date = new Date()): string {
  const target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 23, 59, 0, 0)
  return target.toISOString()
}

/**
 * Parses a `YYYY-MM-DD` date input at local `23:59:00` and validates it falls within 1..365 days.
 * Returns null when invalid or outside allowed bounds.
 */
export function buildLocalEndOfDayExpiryIso(
  dateValue: string,
  now: Date = new Date()
): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateValue.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const target = new Date(year, month - 1, day, 23, 59, 0, 0)
  if (
    target.getFullYear() !== year ||
    target.getMonth() !== month - 1 ||
    target.getDate() !== day
  ) {
    return null
  }
  const { min, max } = getGrantExpiryDateBounds(now)
  const normalized = formatLocalDateInputValue(target)
  if (normalized < min || normalized > max) return null
  if (target.getTime() <= now.getTime()) return null
  return target.toISOString()
}

export function isValidInviteEmail(email: string): boolean {
  return HOUSE_EMAIL_REGEX.test(email.trim())
}

export function parseEmailTokens(raw: string): string[] {
  return raw
    .split(/[,\s;]+/)
    .map((token) => token.trim())
    .filter(Boolean)
}

/** Adds deduplicated email chips up to `maxChips`, flagging invalid addresses for inline feedback. */
export function addEmailChips(
  existing: readonly EmailChip[],
  rawTokens: readonly string[],
  maxChips: number = MAX_EMAIL_INVITES_PER_REQUEST
): { chips: EmailChip[]; hitCap: boolean } {
  const next = [...existing]
  const seen = new Set(existing.map((chip) => chip.email.toLowerCase()))
  let hitCap = false

  for (const raw of rawTokens) {
    const normalized = raw.trim().toLowerCase()
    if (!normalized || seen.has(normalized)) continue
    if (next.length >= maxChips) {
      hitCap = true
      continue
    }
    seen.add(normalized)
    next.push({
      id: normalized,
      email: normalized,
      valid: isValidInviteEmail(normalized)
    })
  }

  return { chips: next, hitCap }
}

/** Formats a concise Simplified-English summary toast from per-address invite results. */
export function formatEmailInviteSummary(results: readonly EmailInviteItemResult[]): {
  tone: 'success' | 'warning'
  message: string
  succeededCount: number
} {
  let grantedCount = 0
  let invitedCount = 0
  let alreadyPendingCount = 0
  let skippedSelfCount = 0
  let capReachedCount = 0
  const suppressedEmails: string[] = []
  const invalidEmails: string[] = []

  for (const item of results) {
    switch (item.status) {
      case 'granted':
        grantedCount += 1
        break
      case 'invited':
        invitedCount += 1
        break
      case 'already-pending':
        alreadyPendingCount += 1
        break
      case 'skipped-self':
        skippedSelfCount += 1
        break
      case 'suppressed':
        suppressedEmails.push(item.email)
        break
      case 'invalid':
        invalidEmails.push(item.email)
        break
      case 'cap-reached':
        capReachedCount += 1
        break
    }
  }

  const succeededCount = grantedCount + invitedCount
  const successParts: string[] = []
  if (grantedCount > 0) {
    successParts.push(`Added ${grantedCount} ${grantedCount === 1 ? 'person' : 'people'}`)
  }
  if (invitedCount > 0) {
    successParts.push(`Invited ${invitedCount} ${invitedCount === 1 ? 'person' : 'people'}`)
  }

  const issueParts: string[] = []
  if (alreadyPendingCount > 0) {
    issueParts.push(`${alreadyPendingCount} already invited`)
  }
  if (skippedSelfCount > 0) {
    issueParts.push(`${skippedSelfCount} skipped`)
  }
  if (suppressedEmails.length > 0) {
    issueParts.push(
      `${suppressedEmails.length} could not be emailed (${suppressedEmails.join(', ')})`
    )
  }
  if (invalidEmails.length > 0) {
    issueParts.push(`${invalidEmails.length} invalid (${invalidEmails.join(', ')})`)
  }
  if (capReachedCount > 0) {
    issueParts.push(`${capReachedCount} skipped because the invite limit was reached`)
  }

  if (succeededCount > 0 && issueParts.length === 0) {
    return {
      tone: 'success',
      message: `${successParts.join(' and ')}.`,
      succeededCount
    }
  }

  if (succeededCount > 0) {
    return {
      tone: 'warning',
      message: `${successParts.join(' and ')}. ${issueParts.join('; ')}.`,
      succeededCount
    }
  }

  if (issueParts.length > 0) {
    return {
      tone: 'warning',
      message: `No invites sent: ${issueParts.join('; ')}.`,
      succeededCount: 0
    }
  }

  return {
    tone: 'warning',
    message: 'No invites sent.',
    succeededCount: 0
  }
}

/** Filters recent signed-in editors and visitors who do not already hold an active grant. */
export function computeRecentSwitchGroups(
  data: DocumentSharingData | undefined,
  ownerId: string | null | undefined
): RecentSwitchGroups {
  const grants = data?.grants ?? []
  const existingGrantIds = new Set(grants.map((g) => g.userId))
  if (ownerId) existingGrantIds.add(ownerId)

  const recentEditors = (data?.editors ?? []).filter(
    (editor) => !editor.isOwner && !existingGrantIds.has(editor.userId)
  )
  const editorIds = new Set(recentEditors.map((editor) => editor.userId))

  const recentVisitors = (data?.visitors ?? []).filter(
    (visitor) => !existingGrantIds.has(visitor.userId) && !editorIds.has(visitor.userId)
  )

  return {
    recentEditors,
    recentVisitors,
    existingGrantCount: grants.filter((g) => g.userId !== ownerId).length
  }
}

export function buildSwitchInviteOnlyKeepList(
  groups: RecentSwitchGroups,
  editorChoice: RecentEditorChoice,
  visitorChoice: RecentVisitorChoice
): SwitchInviteOnlyKeepEntry[] {
  const keep: SwitchInviteOnlyKeepEntry[] = []

  if (editorChoice !== 'remove') {
    for (const editor of groups.recentEditors) {
      keep.push({ userId: editor.userId, role: editorChoice })
    }
  }
  if (visitorChoice !== 'remove') {
    for (const visitor of groups.recentVisitors) {
      keep.push({ userId: visitor.userId, role: visitorChoice })
    }
  }

  return keep
}
