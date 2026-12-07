import type { Document } from '@hocuspocus/server'

import type { GeneralAccess } from './documentAccess'
import { redisLogger } from './logger'
import { getRedisPublisher } from './redis'

export const documentAccessChannel = (documentId: string) => `doc:${documentId}:access`

export type DocumentAccessEvent = {
  documentId: string
  generalAccess?: GeneralAccess
  isPrivate?: boolean
  readOnly?: boolean
  deleted?: boolean
  // Set only by purgeDocumentFootprint so soft-delete rooms still flush edits on close.
  purged?: boolean
  ownerId: string | null
  action?: 'access-changed' | 'access-removed' | 'invite-only'
  userIds?: string[]
  keptUserIds?: string[]
  changedUserIds?: string[]
  timestamp: string
}

export const ACCESS_REMOVED_CLOSE_CODE = 4409
export const ACCESS_REMOVED_CLOSE_REASON = 'Document access removed'
export const ACCESS_CHANGED_CLOSE_CODE = 4410
export const ACCESS_CHANGED_CLOSE_REASON = 'Document access changed'

export type AccessEventPublisher = {
  publish: (channel: string, message: string) => Promise<unknown>
}

/** REST to WS access channel. Logs a warning and returns delivery status on Redis errors. */
export async function publishDocumentAccessEvent(
  event: DocumentAccessEvent,
  publisher: AccessEventPublisher | null = getRedisPublisher()
): Promise<{ delivered: boolean }> {
  if (!publisher) {
    redisLogger.warn(
      { documentId: event.documentId },
      'Redis publisher unavailable; document access event not broadcast'
    )
    return { delivered: false }
  }

  try {
    await publisher.publish(documentAccessChannel(event.documentId), JSON.stringify(event))
    return { delivered: true }
  } catch (err) {
    redisLogger.warn(
      { err, documentId: event.documentId },
      'Failed to publish document access event'
    )
    return { delivered: false }
  }
}

// Keyed on the Document instance so entries die automatically when the room unloads.
const sealedRooms = new WeakSet<object>()

/** A purged room whose forced close-time flush must not recreate the metadata row. */
export const isRoomSealed = (document: object): boolean => sealedRooms.has(document)

// Send to local connections only so multi-replica rooms do not duplicate Redis frames (#758).
export const sendToLocalConnections = (
  document: Document,
  frame: Record<string, unknown>,
  userIds?: readonly string[]
) => {
  const targets = userIds ? new Set(userIds) : null
  const payload = JSON.stringify(frame)
  for (const connection of document.getConnections()) {
    if (targets) {
      const sub = connection.context?.user?.sub
      if (typeof sub !== 'string' || !targets.has(sub)) continue
    }
    connection.sendStateless(payload)
  }
}

const closeSocketWithCode = (
  connection: ReturnType<Document['getConnections']>[number],
  code: number,
  reason: string
) => {
  if (connection.webSocket) {
    connection.webSocket.close(code, reason)
  } else {
    connection.close()
  }
}

const evictConnection = (connection: ReturnType<Document['getConnections']>[number]) => {
  connection.readOnly = true
  connection.sendStateless(JSON.stringify({ type: 'accessRemoved' }))
  closeSocketWithCode(connection, ACCESS_REMOVED_CLOSE_CODE, ACCESS_REMOVED_CLOSE_REASON)
}

/** Applies access updates, targeted 4410 reconnects, or 4409 evictions on local sockets. */
export function handleDocumentAccessEvent(
  document: Document,
  documentId: string,
  data: DocumentAccessEvent
): void {
  if (data.deleted === true) {
    if (data.purged === true) sealedRooms.add(document)
    sendToLocalConnections(document, { type: 'deleted', state: true })
    for (const connection of document.getConnections()) connection.close()
    redisLogger.info({ documentId, sealed: data.purged === true }, 'Closed deleted document room')
    return
  }

  if (data.deleted === false) {
    sealedRooms.delete(document)
    return
  }

  if (data.action === 'access-removed') {
    const targets = data.userIds ? new Set(data.userIds) : null
    for (const connection of document.getConnections()) {
      const sub = connection.context?.user?.sub
      if (data.ownerId != null && sub === data.ownerId) continue
      if (targets && (typeof sub !== 'string' || !targets.has(sub))) continue
      evictConnection(connection)
    }
    redisLogger.info({ documentId, targeted: Boolean(targets) }, 'Evicted removed document sockets')
    return
  }

  if (data.action === 'invite-only') {
    const kept = new Set<string>(data.keptUserIds ?? [])
    if (data.ownerId) kept.add(data.ownerId)
    const changed = data.changedUserIds ? new Set<string>(data.changedUserIds) : null

    for (const connection of document.getConnections()) {
      const sub = connection.context?.user?.sub
      if (data.ownerId != null && sub === data.ownerId) continue
      if (typeof sub !== 'string' || !kept.has(sub)) {
        evictConnection(connection)
        continue
      }
      if (!changed || changed.has(sub)) {
        connection.readOnly = true
        closeSocketWithCode(connection, ACCESS_CHANGED_CLOSE_CODE, ACCESS_CHANGED_CLOSE_REASON)
      }
    }
    redisLogger.info({ documentId, keptCount: kept.size }, 'Applied invite-only transition')
    return
  }

  if (data.action === 'access-changed') {
    const targets = data.userIds ? new Set(data.userIds) : null
    for (const connection of document.getConnections()) {
      const sub = connection.context?.user?.sub
      if (data.ownerId != null && sub === data.ownerId) continue
      if (targets && (typeof sub !== 'string' || !targets.has(sub))) continue
      if (typeof data.readOnly === 'boolean') connection.readOnly = data.readOnly
      closeSocketWithCode(connection, ACCESS_CHANGED_CLOSE_CODE, ACCESS_CHANGED_CLOSE_REASON)
    }
    redisLogger.info({ documentId, targeted: Boolean(targets) }, 'Closed sockets for access change')
    return
  }

  if (typeof data.readOnly === 'boolean') {
    const readOnly = data.readOnly
    sendToLocalConnections(document, { type: 'readOnly', state: readOnly })
    for (const connection of document.getConnections()) {
      const isAffected = data.ownerId == null || connection.context?.user?.sub !== data.ownerId
      connection.readOnly = readOnly && isAffected
      if (isAffected && data.isPrivate !== true) {
        closeSocketWithCode(connection, ACCESS_CHANGED_CLOSE_CODE, ACCESS_CHANGED_CLOSE_REASON)
      }
    }
  }

  if (data.isPrivate === true) {
    const ownerId = data.ownerId
    const keptGrantees = new Set<string>(data.keptUserIds ?? [])
    const kept = new Set<string>(keptGrantees)
    if (ownerId) kept.add(ownerId)
    const privateFrame = JSON.stringify({ type: 'private', state: true, ownerId })
    for (const connection of document.getConnections()) {
      const sub = connection.context?.user?.sub
      // Never send legacy `{ type: 'private', state: true }` to kept grantees (clients evict on it).
      if (typeof sub === 'string' && keptGrantees.has(sub)) continue
      connection.sendStateless(privateFrame)
      if (typeof sub !== 'string' || !kept.has(sub)) {
        connection.close()
      }
    }
    redisLogger.info({ documentId }, 'Sealed private document room')
    return
  }

  if (data.isPrivate === false) {
    sendToLocalConnections(document, { type: 'private', state: false })
  }
}
