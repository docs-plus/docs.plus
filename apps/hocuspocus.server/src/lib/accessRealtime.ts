import type { Document } from '@hocuspocus/server'

import type { AgentAccessPolicy, GeneralAccess } from './documentAccess'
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
  action?:
    | 'access-changed'
    | 'access-removed'
    | 'invite-only'
    | 'settings-changed'
    | 'ownership-transferred'
  agentAccessPolicy?: AgentAccessPolicy
  disableViewerExport?: boolean
  allowVisitorCopy?: boolean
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

// Keyed on the Connection instance so evicted sockets are rejected synchronously before close drains.
const evictedConnections = new WeakSet<object>()

/** True once an access-revocation, access-change, or delete handler has begun closing this socket. */
export const isConnectionEvicted = (connection: object): boolean =>
  evictedConnections.has(connection)

type RoomConnection = ReturnType<Document['getConnections']>[number]

const ACCESS_REMOVED_FRAME = JSON.stringify({ type: 'accessRemoved' })

const trySendStateless = (conn: RoomConnection, payload: string): void => {
  try {
    conn.sendStateless(payload)
  } catch {
    // Closing or dead socket — never abort delivery or eviction for remaining room members.
  }
}

const tryCloseSocket = (conn: RoomConnection, code?: number, reason?: string): void => {
  try {
    if (code !== undefined && conn.webSocket) {
      conn.webSocket.close(code, reason)
    } else {
      conn.close()
    }
  } catch {
    // Closing or dead socket — never abort eviction for remaining room members.
  }
}

const forEachNonOwnerTarget = (
  document: Document,
  ownerId: string | null,
  targets: ReadonlySet<string> | null,
  fn: (conn: RoomConnection, sub: unknown) => void
): void => {
  for (const conn of document.getConnections()) {
    const sub = conn.context?.user?.sub
    if (ownerId != null && sub === ownerId) continue
    if (targets && (typeof sub !== 'string' || !targets.has(sub))) continue
    fn(conn, sub)
  }
}

// Send to local connections only so multi-replica rooms do not duplicate Redis frames (#758).
export const sendToLocalConnections = (
  document: Document,
  frame: Record<string, unknown>,
  userIds?: readonly string[]
) => {
  const targets = userIds ? new Set(userIds) : null
  const payload = JSON.stringify(frame)
  for (const conn of document.getConnections()) {
    if (targets) {
      const sub = conn.context?.user?.sub
      if (typeof sub !== 'string' || !targets.has(sub)) continue
    }
    trySendStateless(conn, payload)
  }
}

const evictConnection = (conn: RoomConnection): void => {
  evictedConnections.add(conn)
  conn.readOnly = true
  trySendStateless(conn, ACCESS_REMOVED_FRAME)
  tryCloseSocket(conn, ACCESS_REMOVED_CLOSE_CODE, ACCESS_REMOVED_CLOSE_REASON)
}

const reconnectConnection = (conn: RoomConnection, readOnly?: boolean): void => {
  evictedConnections.add(conn)
  if (typeof readOnly === 'boolean') conn.readOnly = readOnly
  tryCloseSocket(conn, ACCESS_CHANGED_CLOSE_CODE, ACCESS_CHANGED_CLOSE_REASON)
}

/** Applies access updates, targeted 4410 reconnects, or 4409 evictions on local sockets. */
export function handleDocumentAccessEvent(
  document: Document,
  documentId: string,
  data: DocumentAccessEvent
): void {
  if (data.deleted === true) {
    if (data.purged === true) sealedRooms.add(document)
    const deletedFrame = JSON.stringify({ type: 'deleted', state: true })
    for (const conn of document.getConnections()) {
      evictedConnections.add(conn)
      conn.readOnly = true
      trySendStateless(conn, deletedFrame)
      tryCloseSocket(conn)
    }
    redisLogger.info({ documentId, sealed: data.purged === true }, 'Closed deleted document room')
    return
  }

  if (data.deleted === false) {
    sealedRooms.delete(document)
    return
  }

  if (data.action !== undefined) {
    switch (data.action) {
      case 'settings-changed': {
        const frame: Record<string, unknown> = { type: 'settings' }
        if (data.agentAccessPolicy !== undefined) frame.agentAccessPolicy = data.agentAccessPolicy
        if (typeof data.disableViewerExport === 'boolean') {
          frame.disableViewerExport = data.disableViewerExport
        }
        if (typeof data.allowVisitorCopy === 'boolean') {
          frame.allowVisitorCopy = data.allowVisitorCopy
        }
        sendToLocalConnections(document, frame)
        redisLogger.info({ documentId }, 'Broadcast document settings update')
        return
      }

      case 'access-removed': {
        const targets = data.userIds ? new Set(data.userIds) : null
        forEachNonOwnerTarget(document, data.ownerId, targets, evictConnection)
        redisLogger.info(
          { documentId, targeted: Boolean(targets) },
          'Evicted removed document sockets'
        )
        return
      }

      case 'invite-only': {
        const kept = new Set<string>(data.keptUserIds ?? [])
        if (data.ownerId) kept.add(data.ownerId)
        const changed = data.changedUserIds ? new Set<string>(data.changedUserIds) : null

        forEachNonOwnerTarget(document, data.ownerId, null, (conn, sub) => {
          if (typeof sub !== 'string' || !kept.has(sub)) {
            evictConnection(conn)
            return
          }
          if (!changed || changed.has(sub)) reconnectConnection(conn, true)
        })
        redisLogger.info({ documentId, keptCount: kept.size }, 'Applied invite-only transition')
        return
      }

      case 'ownership-transferred': {
        // Targets both former and new owners so open tabs re-authenticate with updated ownership.
        const targets = new Set<string>(data.userIds ?? [])
        if (data.ownerId) targets.add(data.ownerId)
        if (targets.size === 0) return

        for (const conn of document.getConnections()) {
          const sub = conn.context?.user?.sub
          if (typeof sub !== 'string' || !targets.has(sub)) continue
          reconnectConnection(conn)
        }
        redisLogger.info(
          { documentId, targetCount: targets.size },
          'Closed sockets for ownership transfer'
        )
        return
      }

      case 'access-changed': {
        const targets = data.userIds ? new Set(data.userIds) : null
        forEachNonOwnerTarget(document, data.ownerId, targets, (conn) =>
          reconnectConnection(conn, data.readOnly)
        )
        redisLogger.info(
          { documentId, targeted: Boolean(targets) },
          'Closed sockets for access change'
        )
        return
      }

      default: {
        const _exhaustive: never = data.action
        return _exhaustive
      }
    }
  }

  if (typeof data.readOnly === 'boolean') {
    const readOnly = data.readOnly
    sendToLocalConnections(document, { type: 'readOnly', state: readOnly })
    for (const conn of document.getConnections()) {
      const isAffected = data.ownerId == null || conn.context?.user?.sub !== data.ownerId
      conn.readOnly = readOnly && isAffected
      if (isAffected && data.isPrivate !== true) reconnectConnection(conn)
    }
  }

  if (data.isPrivate === true) {
    const ownerId = data.ownerId
    const keptGrantees = new Set<string>(data.keptUserIds ?? [])
    const kept = new Set<string>(keptGrantees)
    if (ownerId) kept.add(ownerId)
    const privateFrame = JSON.stringify({ type: 'private', state: true, ownerId })
    for (const conn of document.getConnections()) {
      const sub = conn.context?.user?.sub
      // Never send legacy `{ type: 'private', state: true }` to kept grantees (clients evict on it).
      if (typeof sub === 'string' && keptGrantees.has(sub)) continue
      const shouldEvict = typeof sub !== 'string' || !kept.has(sub)
      if (shouldEvict) {
        evictedConnections.add(conn)
        conn.readOnly = true
      }
      trySendStateless(conn, privateFrame)
      if (shouldEvict) tryCloseSocket(conn)
    }
    redisLogger.info({ documentId }, 'Sealed private document room')
    return
  }

  if (data.isPrivate === false) {
    sendToLocalConnections(document, { type: 'private', state: false })
  }
}
