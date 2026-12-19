import { isUsableTocId } from '@docs.plus/doc-diff'

import { hasRoleAtLeast } from '../../lib/documentAccess'
import {
  degradedTimelineReply,
  type HistorySectionReply,
  type HistorySectionRequest,
  sectionFallbackReply
} from '../../lib/historySectionTypes'
import { toValidVersion } from '../../types/document.types'
import { type VersionFailureReason, versionFailureReason } from '../document-versions/types'
import { boundedString } from './frameGuards'
import {
  type DispatchHistorySectionParams,
  HISTORY_FAILED,
  type HistoryFailure,
  type HistoryResponseEcho,
  type HistorySectionErrorEcho,
  type HistorySnapshot,
  type HistoryStatelessDeps,
  LIST_COOLDOWN_MS,
  LIST_TYPE,
  REVERT_TYPE,
  SECTION_TYPE,
  WATCH_TYPE,
  type WsStatelessConnection,
  type WsStatelessDocument
} from './types'

const MAX_ECHO_STR = 64

const boundedLogValue = (value: unknown, max = MAX_ECHO_STR): string => String(value).slice(0, max)

const toBase64 = (bytes: Buffer | Uint8Array): string =>
  (Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  ).toString('base64')

/** Hocuspocus document name === provider `name` / room id; never trust client `documentId`. */
const roomDocumentId = (document: Pick<WsStatelessDocument, 'name'>): string | null =>
  typeof document.name === 'string' && document.name.length > 0 ? document.name : null

const signedInUserId = (connection: WsStatelessConnection): string | null => {
  const user = connection.context?.user
  return typeof user?.sub === 'string' && user.sub.length > 0 && user.is_anonymous !== true
    ? user.sub
    : null
}

/**
 * Validates and bounds echo fields echoed back in `history.response` envelopes.
 * Rejects oversized `since` (> 64 chars) and invalid version numbers so untrusted
 * inbound payloads can never be amplified back over the socket.
 */
export const sanitizeHistoryEcho = (payload: {
  since?: unknown
  version?: unknown
  beforeVersion?: unknown
}): HistoryResponseEcho => {
  const since =
    typeof payload.since === 'string' && payload.since.length <= MAX_ECHO_STR
      ? payload.since
      : undefined
  const version = toValidVersion(payload.version)
  const beforeVersion = toValidVersion(payload.beforeVersion)
  return {
    ...(since !== undefined ? { since } : {}),
    ...(version !== undefined ? { version } : {}),
    ...(beforeVersion !== undefined ? { beforeVersion } : {})
  }
}

const sendSafely = (
  connection: Pick<WsStatelessConnection, 'sendStateless'>,
  frame: Record<string, unknown>
) => {
  try {
    connection.sendStateless(JSON.stringify(frame))
  } catch {
    // Closing or evicted socket — drop silently.
  }
}

const sendHistoryResponseSafely = (
  connection: Pick<WsStatelessConnection, 'sendStateless'>,
  type: string,
  response: unknown,
  failure?: HistoryFailure,
  echo: HistoryResponseEcho = {}
) => {
  sendSafely(connection, {
    msg: 'history.response',
    type,
    ...echo,
    response,
    ...(failure ? { error: failure.error, ...(failure.reason && { reason: failure.reason }) } : {})
  })
}

const buildHistorySectionResponse = (
  documentId: string,
  reply: HistorySectionReply,
  echo: { since?: string; beforeVersion?: number } = {}
): Record<string, unknown> => ({
  msg: 'history.response',
  type: SECTION_TYPE,
  documentId,
  ...(echo.since !== undefined ? { since: echo.since } : {}),
  ...(echo.beforeVersion !== undefined ? { beforeVersion: echo.beforeVersion } : {}),
  ...reply
})

const buildHistorySectionFailure = (
  echo: HistorySectionErrorEcho,
  reason?: VersionFailureReason
): Record<string, unknown> => ({
  msg: 'history.response',
  type: SECTION_TYPE,
  ...(echo.documentId !== undefined ? { documentId: echo.documentId } : {}),
  ...(echo.mode !== undefined ? { mode: echo.mode } : {}),
  ...(echo.tocId !== undefined ? { tocId: echo.tocId } : {}),
  ...(echo.beforeVersion !== undefined ? { beforeVersion: echo.beforeVersion } : {}),
  ...(echo.since !== undefined ? { since: echo.since } : {}),
  response: null,
  error: HISTORY_FAILED,
  ...(reason ? { reason } : {})
})

/**
 * Runs an async history read/write guarded by pre- and post-await eviction/seal checks
 * so an evicted socket or sealed room never receives data or confirmation.
 */
async function runGuardedAsync<T>(options: {
  isEvicted: () => boolean
  work: () => Promise<T>
  onResult: (result: T) => void
  onEvicted: () => void
  onError: (error: unknown) => void
}): Promise<void> {
  if (options.isEvicted()) {
    options.onEvicted()
    return
  }
  let result: T
  try {
    result = await options.work()
  } catch (error) {
    options.onError(error)
    return
  }
  if (options.isEvicted()) {
    options.onEvicted()
    return
  }
  options.onResult(result)
}

export async function dispatchHistorySectionStateless(
  params: DispatchHistorySectionParams
): Promise<void> {
  const {
    payload,
    connection,
    document,
    reader,
    sectionChangeLineEnabled,
    timelineCooldown,
    isRoomSealed,
    isConnectionEvicted
  } = params
  const now = params.now ?? Date.now
  const canonicalId = roomDocumentId(document)

  const baseEcho = sanitizeHistoryEcho(payload)
  const rawMode = boundedString(payload.mode, MAX_ECHO_STR)
  const usableTocId = isUsableTocId(payload.tocId) ? payload.tocId : undefined

  const errorEcho: HistorySectionErrorEcho = {
    ...(canonicalId ? { documentId: canonicalId } : {}),
    ...(rawMode !== undefined ? { mode: rawMode } : {}),
    ...(usableTocId !== undefined ? { tocId: usableTocId } : {}),
    ...(baseEcho.beforeVersion !== undefined ? { beforeVersion: baseEcho.beforeVersion } : {}),
    ...(baseEcho.since !== undefined ? { since: baseEcho.since } : {})
  }

  const isEvicted = () => isRoomSealed(document) || isConnectionEvicted(connection)
  if (isEvicted()) {
    sendSafely(connection, buildHistorySectionFailure(errorEcho, 'unauthorized'))
    return
  }

  if (!canonicalId) return

  if (
    payload.mode !== 'changed-toc' &&
    payload.mode !== 'heading-status' &&
    payload.mode !== 'section-timeline'
  ) {
    params.logger?.warn(
      { documentId: canonicalId, mode: boundedLogValue(payload.mode) },
      'Refused invalid history.section mode'
    )
    sendSafely(connection, buildHistorySectionFailure(errorEcho))
    return
  }

  const mode = payload.mode
  const responseEcho = {
    ...(baseEcho.since !== undefined ? { since: baseEcho.since } : {}),
    ...(mode === 'section-timeline' && baseEcho.beforeVersion !== undefined
      ? { beforeVersion: baseEcho.beforeVersion }
      : {})
  }

  if (payload.documentId != null && payload.documentId !== canonicalId) {
    params.logger?.warn(
      { clientDocumentId: boundedLogValue(payload.documentId), canonicalId, mode },
      'history.section documentId does not match connection room'
    )
    const fallbackReply = sectionFallbackReply(mode, usableTocId)
    sendSafely(connection, buildHistorySectionResponse(canonicalId, fallbackReply, responseEcho))
    return
  }

  const userId = signedInUserId(connection)
  const rawArrivedAt = connection.context?.occupancy?.arrivedAt ?? connection.context?.arrivedAt
  const arrivedAt =
    typeof rawArrivedAt === 'number' && Number.isFinite(rawArrivedAt) ? rawArrivedAt : null

  if (
    mode === 'section-timeline' &&
    (!usableTocId ||
      (payload.beforeVersion !== undefined && baseEcho.beforeVersion === undefined) ||
      timelineCooldown.coolingDown(connection, userId !== null, now()))
  ) {
    sendSafely(
      connection,
      buildHistorySectionResponse(
        canonicalId,
        degradedTimelineReply(usableTocId ?? ''),
        responseEcho
      )
    )
    return
  }

  const sectionRequest: HistorySectionRequest =
    mode === 'changed-toc'
      ? { mode: 'changed-toc', documentId: canonicalId, since: baseEcho.since }
      : mode === 'heading-status'
        ? {
            mode: 'heading-status',
            documentId: canonicalId,
            tocId: usableTocId,
            since: baseEcho.since
          }
        : {
            mode: 'section-timeline',
            documentId: canonicalId,
            tocId: usableTocId,
            since: baseEcho.since,
            ...(baseEcho.beforeVersion !== undefined
              ? { beforeVersion: baseEcho.beforeVersion }
              : {})
          }

  await runGuardedAsync({
    isEvicted,
    work: () =>
      reader.handle(sectionRequest, {
        connection,
        userId,
        arrivedAt,
        enabled: sectionChangeLineEnabled
      }),
    onEvicted: () => sendSafely(connection, buildHistorySectionFailure(errorEcho, 'unauthorized')),
    onError: (err) => {
      params.logger?.warn({ err, documentId: canonicalId, mode }, 'history.section dispatch failed')
      sendSafely(
        connection,
        buildHistorySectionFailure(errorEcho, isEvicted() ? 'unauthorized' : undefined)
      )
    },
    onResult: (reply) =>
      sendSafely(connection, buildHistorySectionResponse(canonicalId, reply, responseEcho))
  })
}

async function handleHistoryRevert(
  deps: HistoryStatelessDeps,
  connection: WsStatelessConnection,
  document: object,
  documentId: string,
  version: unknown
): Promise<void> {
  const { ports } = deps
  const refuse = (reason: VersionFailureReason) =>
    sendHistoryResponseSafely(connection, REVERT_TYPE, null, { error: HISTORY_FAILED, reason })

  // Both gates live here because a DirectConnection write never passes through
  // MessageReceiver, where the readOnly drop is enforced. A viewer that reached
  // this op would otherwise rewrite the whole document with full privileges.
  const actorId = signedInUserId(connection)
  if (!actorId) return refuse('unauthorized')

  const effectiveRole = connection.context?.effectiveRole
  if (connection.readOnly !== false || (effectiveRole && !hasRoleAtLeast(effectiveRole, 'edit'))) {
    return refuse('read-only')
  }

  // `Documents.version` is int4: an out-of-range number would throw out of the
  // op before its own error handling and read back as a wedged persister.
  const validVersion = toValidVersion(version)
  if (validVersion === undefined) return refuse('not-found')

  // After validation so a malformed flood cannot burn the document's only slot,
  // and before the ops so a real flood never reaches the traversals.
  if (await ports.revertCooldown.coolingDown(documentId)) return refuse('rate-limited')

  const isEvicted = () =>
    ports.roomState.isRoomSealed(document) || ports.roomState.isConnectionEvicted(connection)

  await runGuardedAsync({
    isEvicted,
    work: () => ports.revertVersion(documentId, validVersion, { actorId }),
    onEvicted: () => refuse('unauthorized'),
    onError: (error) => {
      ports.logger.error({ err: error, documentId, version: validVersion }, 'history.revert threw')
      ports.captureUnknown(error)
      refuse(isEvicted() ? 'unauthorized' : 'persist-failed')
    },
    onResult: (outcome) => {
      if (outcome.status !== 'reverted') {
        ports.logger.warn(
          { documentId, version: validVersion, status: outcome.status },
          'history.revert refused'
        )
        refuse(versionFailureReason(outcome))
        return
      }
      sendHistoryResponseSafely(connection, REVERT_TYPE, {
        restoredFrom: outcome.restoredFrom,
        backupVersion: outcome.backupVersion
      })
    }
  })
}

export async function handleHistoryStateless(
  deps: HistoryStatelessDeps,
  parsedPayload: Record<string, unknown>,
  connection: WsStatelessConnection,
  document: Pick<WsStatelessDocument, 'name'>
): Promise<void> {
  const { ports, watchBudget, listCooldown, now } = deps
  const canonicalId = roomDocumentId(document)
  const type = boundedString(parsedPayload.type, MAX_ECHO_STR)
  const echo = sanitizeHistoryEcho(parsedPayload)

  const isEvicted = () =>
    ports.roomState.isRoomSealed(document) || ports.roomState.isConnectionEvicted(connection)

  if (isEvicted()) {
    if (type) {
      sendHistoryResponseSafely(
        connection,
        type,
        null,
        { error: HISTORY_FAILED, reason: 'unauthorized' },
        echo
      )
    }
    return
  }

  if (!canonicalId || !type) {
    ports.logger.warn(
      { hasRoomName: Boolean(canonicalId), type },
      'history stateless missing room or type'
    )
    if (type) {
      sendHistoryResponseSafely(connection, type, null, { error: HISTORY_FAILED }, echo)
    }
    return
  }

  if (parsedPayload.documentId != null && parsedPayload.documentId !== canonicalId) {
    ports.logger.warn(
      { clientDocumentId: boundedLogValue(parsedPayload.documentId), canonicalId },
      'history stateless documentId does not match connection room'
    )
    sendHistoryResponseSafely(connection, type, null, { error: HISTORY_FAILED }, echo)
    return
  }

  // Revert keeps its own gates and envelope. The read ops share the rest,
  // and any other type is refused here, before dispatch.
  if (type === REVERT_TYPE) {
    await handleHistoryRevert(deps, connection, document, canonicalId, parsedPayload.version)
    return
  }

  if (type !== LIST_TYPE && type !== WATCH_TYPE) {
    sendHistoryResponseSafely(connection, type, null, { error: HISTORY_FAILED }, echo)
    return
  }

  const sendUnauthorized = () =>
    sendHistoryResponseSafely(
      connection,
      type,
      null,
      { error: HISTORY_FAILED, reason: 'unauthorized' },
      echo
    )

  const sendRateLimited = () =>
    sendHistoryResponseSafely(
      connection,
      type,
      null,
      { error: HISTORY_FAILED, reason: 'rate-limited' },
      echo
    )

  const onReadError = (error: unknown) => {
    ports.logger.error({ err: error }, 'Error handling history event')
    ports.captureUnknown(error)
    if (isEvicted()) {
      sendUnauthorized()
      return
    }
    sendHistoryResponseSafely(connection, type, null, { error: HISTORY_FAILED }, echo)
  }

  if (type === LIST_TYPE) {
    if (listCooldown.coolingDown(connection, LIST_COOLDOWN_MS, now())) {
      sendRateLimited()
      return
    }

    const viewerUserId = signedInUserId(connection)
    await runGuardedAsync({
      isEvicted,
      work: () =>
        ports.historyRead.listVersions({
          documentId: canonicalId,
          beforeVersion: echo.beforeVersion,
          since: echo.since,
          ...(viewerUserId ? { viewerUserId } : {})
        }),
      onEvicted: sendUnauthorized,
      onError: onReadError,
      onResult: (response) => sendHistoryResponseSafely(connection, type, response, undefined, echo)
    })
    return
  }

  if (watchBudget.overCountBudget(connection, now())) {
    sendRateLimited()
    return
  }

  const validVersion = echo.version
  if (validVersion === undefined) {
    sendHistoryResponseSafely(connection, type, null, undefined, echo)
    return
  }

  await runGuardedAsync({
    isEvicted,
    work: () =>
      ports.historyRead.readVersionSnapshot({
        documentId: canonicalId,
        version: validVersion
      }),
    onEvicted: sendUnauthorized,
    onError: onReadError,
    onResult: (row) => {
      if (!row) {
        sendHistoryResponseSafely(connection, type, null, undefined, echo)
        return
      }
      // Charge the base64 size synchronously after the read and BEFORE base64 encoding.
      // A gate before the read let a burst of concurrent frames all pass before any charged.
      if (!watchBudget.admitBytes(connection, now(), row.data.byteLength)) {
        sendRateLimited()
        return
      }
      const snapshot: HistorySnapshot = {
        data: toBase64(row.data),
        version: row.version,
        commitMessage: row.commitMessage,
        createdAt: row.createdAt
      }
      sendHistoryResponseSafely(connection, type, snapshot, undefined, echo)
    }
  })
}
