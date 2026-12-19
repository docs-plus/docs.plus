import { padUrlCore } from '@docs.plus/pad-url'
import { padUrl } from '@services/padUrl'
import { armCompareSince, useAuthStore, useStore } from '@stores'
import type { QueryClient } from '@tanstack/react-query'
import type { TNotification } from '@types'
import Router from 'next/router'

import { resolveNotificationWorkspaceId } from './keys'
import {
  isAccessRequestReviewUrl,
  type NotificationKindSpec,
  resolveNotificationKind
} from './kinds'
import { markNotificationReadById } from './mutations'

export { isAccessRequestReviewUrl }

export interface PushClickPayload {
  type?: string
  url?: string
  notification_id?: string
  channel_id?: string
}

/** `action_url` is usually absolute; pass a synthetic base so relative paths still parse cleanly. */
export function actionUrlSlug(actionUrl: string | null | undefined): string {
  if (!actionUrl) return ''
  const base = actionUrl.startsWith('/') ? 'http://pad.invalid' : actionUrl
  return padUrlCore.parse(actionUrl, base)?.slug || ''
}

function parseSameOriginUrl(url: string): URL | null {
  if (typeof window === 'undefined') return null
  try {
    const parsed = new URL(url, window.location.origin)
    return parsed.origin === window.location.origin ? parsed : null
  } catch {
    return null
  }
}

async function openHeadingChatLink(linkId: string, messageId?: string | null): Promise<void> {
  const { headingChat } = await import('@services/headingChat')
  void headingChat.open({
    kind: 'link',
    linkId,
    fetchMsgsFromId: messageId ?? undefined,
    scrollToHeading: true
  })
}

function navigateIfChanged(nextHref: string): void {
  const currentHref = `${window.location.pathname}${window.location.search}${window.location.hash}`
  if (nextHref !== currentHref) {
    void Router.push(nextHref)
  }
}

export function buildNotificationCopyUrl(
  notification: TNotification,
  resolvedSlug: string | null,
  kind: NotificationKindSpec
): string | null {
  if (!kind.allowCopyLink) return null
  if (kind.navigation === 'compare-since') {
    if (notification.action_url) return notification.action_url
    return resolvedSlug ? padUrl.link({ kind: 'document', slug: resolvedSlug }) : null
  }
  if (notification.channel_id && notification.message_id) {
    if (resolvedSlug) {
      return padUrlCore.format(
        { kind: 'chat', linkId: notification.channel_id, messageId: notification.message_id },
        {
          origin: typeof window !== 'undefined' ? window.location.origin : undefined,
          slug: resolvedSlug
        }
      )
    }
    return (
      notification.action_url ||
      padUrl.link({
        kind: 'chat',
        linkId: notification.channel_id,
        messageId: notification.message_id
      })
    )
  }
  if (notification.action_url) {
    return parseSameOriginUrl(notification.action_url)?.href ?? notification.action_url
  }
  return null
}

export async function openNotificationTarget(params: {
  notification: TNotification
  resolvedSlug?: string | null
  beforeNavigate?: () => Promise<void>
  push: (href: string) => void
}): Promise<void> {
  const { notification, resolvedSlug, beforeNavigate, push } = params
  const kind = resolveNotificationKind(notification)
  const slug = resolvedSlug || actionUrlSlug(notification.action_url) || null

  if (kind.navigation === 'compare-since') {
    const targetDocId = resolveNotificationWorkspaceId(notification)
    const memberId = useAuthStore.getState().profile?.id
    if (slug && typeof targetDocId === 'string') {
      void armCompareSince({
        documentId: targetDocId,
        memberId,
        baselineAt: notification.baseline_at,
        origin: 'notification'
      })
    }
    await beforeNavigate?.()
    if (!slug) return

    const compareHash = notification.baseline_at
      ? `history?compare=since&since=${encodeURIComponent(notification.baseline_at)}`
      : 'history?compare=since'

    // Compare slugs, not paths: the live address may carry the reader's filter terms.
    if (slug !== padUrl.read()?.slug) {
      push(`${padUrl.link({ kind: 'document', slug }, 'path')}#${compareHash}`)
      return
    }
    // Lazy import keeps history URL helpers out of the Home `/` bundle.
    const { normalizeToPlainHistoryHash, parseHistoryHash } =
      await import('@components/pages/history/historyShareUrl')
    const historyHash = parseHistoryHash(window.location.hash)
    if (!historyHash.isHistory) {
      window.location.hash = compareHash
      return
    }
    if (historyHash.version != null || historyHash.section != null) {
      normalizeToPlainHistoryHash({ stripSection: true })
    }
    return
  }

  if (kind.navigation === 'settings') {
    await beforeNavigate?.()
    const { openOverlayHash } = await import('@hooks/useHashOverlay')
    openOverlayHash('settings', 'notifications')
    return
  }

  await beforeNavigate?.()

  if (kind.navigation === 'action-url') {
    const sameOrigin = notification.action_url ? parseSameOriginUrl(notification.action_url) : null
    if (
      notification.type === 'access_request' &&
      sameOrigin?.searchParams.has('share') &&
      slug &&
      slug === padUrl.read()?.slug
    ) {
      const { openPadSurface } = await import('@services/padSurfaceOpener')
      if (openPadSurface('share')) return
    }
    if (notification.action_url) {
      if (sameOrigin?.searchParams.has('share')) {
        push(`${sameOrigin.pathname}${sameOrigin.search}${sameOrigin.hash}`)
        return
      }
      const parsed = padUrl.read(notification.action_url)
      if (parsed?.path) {
        push(parsed.path)
        return
      }
      if (sameOrigin) {
        push(`${sameOrigin.pathname}${sameOrigin.search}${sameOrigin.hash}`)
        return
      }
    }
    if (slug) push(padUrl.link({ kind: 'document', slug }, 'path'))
    return
  }

  const currentWorkspaceId = useStore.getState().settings.metadata.documentId || null
  const targetWorkspaceId = notification.workspace_id
  const isDifferentPad =
    !currentWorkspaceId || (Boolean(targetWorkspaceId) && targetWorkspaceId !== currentWorkspaceId)
  if (isDifferentPad && notification.channel_id && slug) {
    push(
      padUrlCore.format(
        {
          kind: 'chat',
          linkId: notification.channel_id,
          messageId: notification.message_id ?? undefined
        },
        { origin: window.location.origin, slug },
        'path'
      )
    )
    return
  }
  if (isDifferentPad && notification.action_url) {
    const parsed = padUrl.read(notification.action_url)
    if (parsed?.path) {
      push(parsed.path)
      return
    }
  }

  if (notification.channel_id) {
    await openHeadingChatLink(notification.channel_id, notification.message_id)
  }
}

export async function openNotificationFromPush(
  queryClient: QueryClient,
  payload: PushClickPayload
): Promise<void> {
  if (payload.type && payload.type !== 'NOTIFICATION_CLICK') return
  const { url, notification_id, channel_id } = payload

  if (notification_id) {
    try {
      await markNotificationReadById(queryClient, notification_id)
    } catch (err) {
      console.error('Failed to mark notification as read:', err)
    }
  }
  if (channel_id) {
    void import('@utils/push-notifications').then((m) => m.closeChannelOSNotifications(channel_id))
  }

  if (!url) return
  const target = parseSameOriginUrl(url)
  if (!target) return

  const { openOverlayHash, parseOverlayHash } = await import('@hooks/useHashOverlay')
  const overlayHash = parseOverlayHash(target.hash)
  const samePathAndSearch =
    target.pathname === window.location.pathname && target.search === window.location.search

  if (overlayHash.overlay && samePathAndSearch) {
    openOverlayHash(overlayHash.overlay, overlayHash.settingsTab ?? undefined)
    return
  }

  const pad = padUrl.read(target.href)
  if (pad) {
    if (pad.chat && pad.slug === padUrl.read()?.slug && !target.hash) {
      // Stays in-app, same as NotificationItem. The id is resolved against this pad.
      await openHeadingChatLink(pad.chat.linkId, pad.chat.messageId)
      return
    }
    if (target.searchParams.has('share') && pad.slug === padUrl.read()?.slug && !target.hash) {
      const { openPadSurface } = await import('@services/padSurfaceOpener')
      if (openPadSurface('share')) return
    }
    navigateIfChanged(
      pad.chat ? `${pad.path}${target.hash}` : `${target.pathname}${target.search}${target.hash}`
    )
    return
  }

  navigateIfChanged(`${target.pathname}${target.search}${target.hash}`)
}
