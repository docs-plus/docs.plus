/**
 * Records a document view per Hocuspocus connection and enqueues it to pgmq
 * (pg_cron drains the queue); view duration is patched on disconnect by id.
 */

import type { connectedPayload, Extension, onDisconnectPayload } from '@hocuspocus/server'
import { isbot } from 'isbot'

import { isRecord } from '../lib/isRecord'
import { logger } from '../lib/logger'
import { getServiceRoleClient } from '../lib/supabase'
import { drainTrackedPromises } from './document-occupancy.extension'

const viewLogger = logger.child({ service: 'document-views' })

const DURATION_DRAIN_TIMEOUT_MS = 3_000

interface ViewContext {
  viewId?: string
  connectedAt: number
  documentSlug: string
  sessionId: string
  deviceType: 'desktop' | 'mobile' | 'tablet'
}

const enqueueView = async (
  ctx: ViewContext,
  userId?: string,
  isAnonymous?: boolean
): Promise<string | null> => {
  const client = getServiceRoleClient()
  if (!client) return null

  try {
    const { data, error } = await client.rpc('enqueue_document_view', {
      p_document_slug: ctx.documentSlug,
      p_session_id: ctx.sessionId,
      p_user_id: userId || undefined,
      p_is_anonymous: isAnonymous || false,
      p_device_type: ctx.deviceType
    })

    if (error) {
      viewLogger.error({ error, slug: ctx.documentSlug }, 'Failed to enqueue view')
      return null
    }

    return isRecord(data) && typeof data.view_id === 'string' && data.view_id ? data.view_id : null
  } catch (err) {
    viewLogger.error({ err, slug: ctx.documentSlug }, 'Error enqueuing view')
    return null
  }
}

const updateDuration = async (viewId: string, durationMs: number): Promise<void> => {
  const client = getServiceRoleClient()
  if (!client || !viewId) return

  try {
    await client.rpc('update_view_duration', {
      p_view_id: viewId,
      p_duration_ms: durationMs
    })
  } catch (err) {
    viewLogger.warn({ err, viewId }, 'Failed to update duration')
  }
}

const normalizeDevice = (d?: string): 'desktop' | 'mobile' | 'tablet' => {
  const v = d?.toLowerCase()
  return v === 'mobile' || v === 'tablet' ? v : 'desktop'
}

export class DocumentViewsExtension implements Extension {
  private readonly pendingDurations = new Set<Promise<void>>()

  // `connected` runs after onAuthenticate, so context.user is populated;
  // onConnect runs pre-auth and would record every view as a guest.
  async connected({ context, requestHeaders, documentName, socketId }: connectedPayload) {
    // Crawlers/AI bots that render the page open this socket like a browser.
    // The user-agent is the standard signal to keep them out of analytics.
    const userAgent = requestHeaders.get('user-agent')
    if (!userAgent || isbot(userAgent)) return

    const userId = context?.user?.sub || null
    const isAnonymous = context?.user?.is_anonymous || false
    const sessionId = userId || `hp_${socketId}_${Date.now()}`

    const viewContext: ViewContext = {
      connectedAt: Date.now(),
      documentSlug: documentName,
      sessionId,
      deviceType: normalizeDevice(context?.deviceType)
    }

    context.viewContext = viewContext

    // Fire-and-forget so the analytics write never sits in the connection path.
    enqueueView(viewContext, userId, isAnonymous).then((viewId) => {
      if (viewId) viewContext.viewId = viewId
    })
  }

  async onDisconnect({ context }: onDisconnectPayload) {
    const ctx = context?.viewContext as ViewContext | undefined
    if (!ctx) return
    // Defensive one-shot guard: take the marker once so a duplicate disconnect call cannot run twice (#601).
    delete context.viewContext
    if (!ctx.viewId) return

    // Track detached duration writes so SIGTERM drains them cleanly within 3 s.
    let tracked: Promise<void>
    tracked = updateDuration(ctx.viewId, Date.now() - ctx.connectedAt)
      .catch(() => {})
      .finally(() => {
        this.pendingDurations.delete(tracked)
      })
    this.pendingDurations.add(tracked)
  }

  async onDestroy() {
    const drained = await drainTrackedPromises(this.pendingDurations, DURATION_DRAIN_TIMEOUT_MS)
    if (!drained) {
      viewLogger.warn(
        { remaining: this.pendingDurations.size, timeoutMs: DURATION_DRAIN_TIMEOUT_MS },
        'Timed out draining document view duration updates on shutdown'
      )
    }
  }
}

export default DocumentViewsExtension
