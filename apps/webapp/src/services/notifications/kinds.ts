import type { TNotification } from '@types'

export type NotificationSalience = 'direct' | 'passive'
export type NotificationScopeKind = 'chat' | 'document' | 'account'
export type NotificationNavigationKind =
  'chat-message' | 'compare-since' | 'settings' | 'action-url'

export interface NotificationKindSpec {
  readonly salience: NotificationSalience
  readonly scope: NotificationScopeKind
  readonly navigation: NotificationNavigationKind
  readonly ctaLabel: string
  readonly allowCopyLink: boolean
}

export const KNOWN_NOTIFICATION_TYPES = [
  'mention',
  'reply',
  'channel_event',
  'direct_message',
  'invitation',
  'access_request',
  'system_alert',
  'content_change',
  'reaction',
  'message',
  'thread_message'
] as const

export type KnownNotificationType = (typeof KNOWN_NOTIFICATION_TYPES)[number]

/**
 * Single declarative table for notification salience, scope, navigation, CTA, and copy-link rules.
 * Adding a new server notification type updates this table once instead of branching across UI & cache.
 */
export const NOTIFICATION_KIND_SPEC: Record<KnownNotificationType, NotificationKindSpec> = {
  mention: {
    salience: 'direct',
    scope: 'chat',
    navigation: 'chat-message',
    ctaLabel: 'View',
    allowCopyLink: true
  },
  reply: {
    salience: 'direct',
    scope: 'chat',
    navigation: 'chat-message',
    ctaLabel: 'View',
    allowCopyLink: true
  },
  channel_event: {
    salience: 'direct',
    scope: 'chat',
    navigation: 'chat-message',
    ctaLabel: 'View',
    allowCopyLink: true
  },
  direct_message: {
    salience: 'direct',
    scope: 'chat',
    navigation: 'chat-message',
    ctaLabel: 'View',
    allowCopyLink: true
  },
  invitation: {
    salience: 'direct',
    scope: 'document',
    navigation: 'action-url',
    ctaLabel: 'View',
    allowCopyLink: true
  },
  access_request: {
    salience: 'direct',
    scope: 'document',
    navigation: 'action-url',
    ctaLabel: 'Review',
    allowCopyLink: true
  },
  system_alert: {
    salience: 'direct',
    scope: 'account',
    navigation: 'settings',
    ctaLabel: 'Review',
    allowCopyLink: false
  },
  content_change: {
    salience: 'passive',
    scope: 'document',
    navigation: 'compare-since',
    ctaLabel: 'Review changes',
    allowCopyLink: true
  },
  reaction: {
    salience: 'passive',
    scope: 'chat',
    navigation: 'chat-message',
    ctaLabel: 'View',
    allowCopyLink: true
  },
  message: {
    salience: 'passive',
    scope: 'chat',
    navigation: 'chat-message',
    ctaLabel: 'View',
    allowCopyLink: true
  },
  thread_message: {
    salience: 'passive',
    scope: 'chat',
    navigation: 'chat-message',
    ctaLabel: 'View',
    allowCopyLink: true
  }
}

export const FALLBACK_NOTIFICATION_KIND: NotificationKindSpec = {
  salience: 'passive',
  scope: 'account',
  navigation: 'action-url',
  ctaLabel: 'View',
  allowCopyLink: true
}

export interface NotificationPresentation {
  readonly verb: string
  readonly ctaLabel: string
}

export function isKnownNotificationType(type: string): type is KnownNotificationType {
  return Object.hasOwn(NOTIFICATION_KIND_SPEC, type)
}

/** True when an `action_url` points to the Share access-requests review flow (`?share=requests`). */
export function isAccessRequestReviewUrl(actionUrl: string | null | undefined): boolean {
  if (!actionUrl) return false
  try {
    const parsed = new URL(actionUrl, 'http://pad.invalid')
    return parsed.searchParams.get('share') === 'requests'
  } catch {
    return false
  }
}

type PresentationContext = {
  hasContext: boolean
  isAccessRequestApproval: boolean
}

const NOTIFICATION_PRESENTATION: Record<
  KnownNotificationType,
  (ctx: PresentationContext) => { verb: string; ctaLabel?: string }
> = {
  mention: ({ hasContext }) => ({
    verb: hasContext ? 'mentioned you in' : 'mentioned you'
  }),
  reply: ({ hasContext }) => ({
    verb: hasContext ? 'replied in' : 'replied'
  }),
  channel_event: ({ hasContext }) => ({
    verb: hasContext ? 'posted in' : 'posted an update'
  }),
  direct_message: ({ hasContext }) => ({
    verb: hasContext ? 'commented in' : 'commented'
  }),
  invitation: () => ({
    verb: 'invited you'
  }),
  access_request: ({ hasContext, isAccessRequestApproval }) =>
    isAccessRequestApproval
      ? {
          verb: hasContext ? 'approved your access to' : 'approved your access',
          ctaLabel: 'Open'
        }
      : {
          verb: hasContext ? 'requested access to' : 'requested access'
        },
  system_alert: () => ({
    verb: ''
  }),
  content_change: () => ({
    verb: 'changed since you left'
  }),
  reaction: ({ hasContext }) => ({
    verb: hasContext ? 'reacted in' : 'reacted'
  }),
  message: ({ hasContext }) => ({
    verb: hasContext ? 'commented in' : 'commented'
  }),
  thread_message: ({ hasContext }) => ({
    verb: hasContext ? 'commented in' : 'commented'
  })
}

export function getNotificationKindSpec(type: string | null | undefined): NotificationKindSpec {
  if (!type || !isKnownNotificationType(type)) return FALLBACK_NOTIFICATION_KIND
  return NOTIFICATION_KIND_SPEC[type]
}

export function isDirectNotificationType(type: string | null | undefined): boolean {
  return getNotificationKindSpec(type).salience === 'direct'
}

export function resolveNotificationKind(
  notification: Pick<TNotification, 'type' | 'sender' | 'channel_id'>
): NotificationKindSpec {
  const base = getNotificationKindSpec(notification.type)
  // Legacy system rows without a sender or channel route to settings as account alerts.
  if (base.scope === 'chat' && !notification.sender?.id && !notification.channel_id) {
    return NOTIFICATION_KIND_SPEC.system_alert
  }
  return base
}

/** Exhaustive notification copy & CTA resolver (zero JSX/icon imports; shared by inbox rows). */
export function resolveNotificationPresentation(
  notification: Pick<TNotification, 'type' | 'sender' | 'channel_id' | 'action_url'>,
  hasContext: boolean
): NotificationPresentation {
  const kind = resolveNotificationKind(notification)
  const isAccessRequestApproval =
    notification.type === 'access_request' && !isAccessRequestReviewUrl(notification.action_url)
  const resolver = isKnownNotificationType(notification.type)
    ? NOTIFICATION_PRESENTATION[notification.type]
    : null
  const resolved = resolver
    ? resolver({ hasContext, isAccessRequestApproval })
    : { verb: hasContext ? 'commented in' : 'commented' }
  return {
    verb: resolved.verb,
    ctaLabel: resolved.ctaLabel ?? kind.ctaLabel
  }
}
