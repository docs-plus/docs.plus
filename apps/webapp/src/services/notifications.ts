import type { QueryClient } from '@tanstack/react-query'

import { bindNotificationAppBadge, writeMemoizedAppBadge } from './notifications/appBadge'
import { clearAllLocalMutations } from './notifications/cache'
import {
  type NotificationCountsBucket,
  type NotificationCountsMode,
  type NotificationFeedScope,
  notificationKeys
} from './notifications/keys'
import {
  getNotificationKindSpec,
  isAccessRequestReviewUrl,
  isDirectNotificationType,
  isKnownNotificationType,
  type KnownNotificationType,
  NOTIFICATION_KIND_SPEC,
  type NotificationKindSpec,
  type NotificationPresentation,
  resolveNotificationPresentation
} from './notifications/kinds'
import { markNotificationReadById } from './notifications/mutations'
import {
  actionUrlSlug,
  openNotificationFromPush,
  openNotificationTarget,
  type PushClickPayload
} from './notifications/navigation'
import { useNotificationCounts, useWorkspaceNotificationCounts } from './notifications/queries'
import { teardownAllNotificationSync } from './notifications/realtime'
import {
  type DocumentTitleFetcher,
  documentTitleKeys,
  resetDocumentTitleBatcher
} from './notifications/titleCache'
import {
  type NotificationInboxAction,
  type ResolvedNotificationContext,
  useNotificationInbox
} from './notifications/useNotificationInbox'

export {
  actionUrlSlug,
  type DocumentTitleFetcher,
  documentTitleKeys,
  getNotificationKindSpec,
  isAccessRequestReviewUrl,
  isDirectNotificationType,
  isKnownNotificationType,
  type KnownNotificationType,
  NOTIFICATION_KIND_SPEC,
  type NotificationCountsBucket,
  type NotificationCountsMode,
  type NotificationFeedScope,
  type NotificationInboxAction,
  notificationKeys,
  type NotificationKindSpec,
  type NotificationPresentation,
  openNotificationTarget,
  type PushClickPayload,
  resetDocumentTitleBatcher,
  type ResolvedNotificationContext,
  resolveNotificationPresentation,
  useNotificationCounts,
  useNotificationInbox,
  useWorkspaceNotificationCounts
}

export const notifications = {
  markReadById: markNotificationReadById,
  openFromPush: openNotificationFromPush,
  bindAppBadge: bindNotificationAppBadge,

  /** Tears down ref-counted realtime & poll bindings, resets title batcher epoch, clears local mutations, writes app badge 0. */
  reset(queryClient: QueryClient): void {
    clearAllLocalMutations()
    teardownAllNotificationSync()
    resetDocumentTitleBatcher()
    queryClient.removeQueries({ queryKey: notificationKeys.all })
    queryClient.removeQueries({ queryKey: documentTitleKeys.all })
    writeMemoizedAppBadge(0)
  }
}
