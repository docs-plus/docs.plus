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

function isKnownNotificationType(type: string): type is KnownNotificationType {
  return Object.hasOwn(NOTIFICATION_KIND_SPEC, type)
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
