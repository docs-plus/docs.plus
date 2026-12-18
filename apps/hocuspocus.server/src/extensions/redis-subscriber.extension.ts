import type { Document, Extension, onConfigurePayload } from '@hocuspocus/server'

import {
  type DocumentAccessEvent,
  handleDocumentAccessEvent,
  sendToLocalConnections
} from '../lib/accessRealtime'
import { type SectionCacheEvictor, sectionCaches } from '../lib/historySectionCache'
import { isRecord } from '../lib/isRecord'
import { redisLogger } from '../lib/logger'
import { wsRedisSubscriberReconnectsTotal } from '../lib/metrics/ws'
import { getRedisSubscriber } from '../lib/redis'
import type { RedisClient, SaveConfirmation } from '../types'

/**
 * Processes one `doc:*:saved` or `doc:*:access` pub/sub message.
 * Evicts both `sectionChangeCache` and `sectionTimelineCache` on `:saved` BEFORE
 * checking whether the room is loaded on this replica so unloaded documents never
 * serve stale TOC diffs or section timelines.
 */
export function handleDocumentChannelMessage(
  instance: { documents: Map<string, Document> },
  channel: string,
  message: string,
  cache: SectionCacheEvictor = sectionCaches
): void {
  const documentId = channel.split(':')[1]
  if (!documentId) return

  if (channel.endsWith(':saved')) {
    cache.evictDocument(documentId)
  }

  const document = instance.documents.get(documentId)
  if (!document) return

  if (channel.endsWith(':saved')) {
    const parsed: unknown = JSON.parse(message)
    if (!isRecord(parsed)) {
      redisLogger.warn({ documentId, channel }, 'Ignoring non-object Redis save payload')
      return
    }
    const data = parsed as unknown as SaveConfirmation
    sendToLocalConnections(document, {
      msg: 'document:saved',
      documentId: data.documentId,
      version: data.version,
      timestamp: data.timestamp
    })
    redisLogger.info({ documentId, version: data.version }, 'Broadcasted save confirmation')
    return
  }

  if (channel.endsWith(':access')) {
    const parsed: unknown = JSON.parse(message)
    if (!isRecord(parsed)) {
      redisLogger.warn({ documentId, channel }, 'Ignoring non-object Redis access payload')
      return
    }
    handleDocumentAccessEvent(document, documentId, parsed as unknown as DocumentAccessEvent)
  }
}

export class RedisSubscriberExtension implements Extension {
  private subscriber: RedisClient | null = null
  private pmessageHandler: ((pattern: string, channel: string, message: string) => void) | null =
    null

  async onConfigure({ instance }: onConfigurePayload) {
    this.subscriber = getRedisSubscriber(() => wsRedisSubscriberReconnectsTotal.inc())

    if (!this.subscriber) {
      redisLogger.warn('Redis not available, save confirmations disabled')
      return
    }

    try {
      this.subscriber.psubscribe('doc:*:saved', 'doc:*:access', (err, count) => {
        if (err) {
          redisLogger.error({ err }, 'Failed to psubscribe to doc:* channels')
        } else {
          redisLogger.info({ count }, 'Subscribed to doc:*:saved and doc:*:access')
        }
      })

      this.pmessageHandler = (_pattern: string, channel: string, message: string) => {
        try {
          handleDocumentChannelMessage(instance, channel, message)
        } catch (err) {
          redisLogger.error({ err, channel }, 'Error processing Redis document channel message')
        }
      }
      this.subscriber.on('pmessage', this.pmessageHandler)
    } catch (err) {
      redisLogger.error({ err }, 'Failed to subscribe to document channels')
    }
  }

  async onDestroy() {
    if (!this.subscriber) return
    const subscriber = this.subscriber
    try {
      await subscriber.punsubscribe('doc:*:saved', 'doc:*:access')
      redisLogger.info('Unsubscribed from Redis document channels')
    } catch (err) {
      redisLogger.error({ err }, 'Error unsubscribing from Redis channels')
    } finally {
      if (this.pmessageHandler) {
        subscriber.off('pmessage', this.pmessageHandler)
        this.pmessageHandler = null
      }
    }
  }
}
