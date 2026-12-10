import type { SupabaseUser } from '../../lib/auth'
import { isRecord } from '../../lib/isRecord'
import { decodeJwtClaims } from '../../lib/jwtClaims'
import { resolveWsDocumentAccess, type WsDocumentAccessState } from '../../lib/wsAccess'
import { documentIdField } from '../../schemas/document.schema'
import {
  beforeHandleMessage,
  createConnectionCooldown,
  createSectionTimelineCooldown,
  createWatchBudget,
  decideStatelessRelay
} from './frameGuards'
import { dispatchHistorySectionStateless, handleHistoryStateless } from './historyStateless'
import {
  MAX_STATELESS_RELAY_BYTES,
  READING_MSG,
  SECTION_TYPE,
  type WsAuthContext,
  type WsAuthenticatePayload,
  type WsBeforeHandleMessagePayload,
  type WsRoomProtocol,
  type WsRoomProtocolPorts,
  type WsStatelessPayload
} from './types'

export function createWsRoomProtocol(ports: WsRoomProtocolPorts): WsRoomProtocol {
  const now = ports.now ?? Date.now
  const watchBudget = createWatchBudget()
  const listCooldown = createConnectionCooldown()
  const sectionTimelineCooldown = createSectionTimelineCooldown()
  const historyDeps = { ports, watchBudget, listCooldown, now }

  return {
    async onAuthenticate({
      token,
      documentName,
      connectionConfig
    }: WsAuthenticatePayload): Promise<WsAuthContext> {
      // The first edit writes a row under this name, and a purge later deletes media by it.
      if (!documentIdField.safeParse(documentName).success) {
        ports.metrics.wsAuthRejectionsTotal.inc({ reason: 'invalid-document-id' })
        throw new Error('Invalid document ID')
      }

      // Expired/invalid Supabase tokens on (re)connect are expected and high-volume:
      // reject them in production so the client refreshes, but don't capture them as errors.
      // Outside production the caller falls back to anonymous instead.
      const refuseInvalidToken = (): void => {
        if (!ports.isProduction) return
        ports.logger.info({ documentName }, 'Rejecting invalid/expired token')
        ports.metrics.wsAuthRejectionsTotal.inc({ reason: 'invalid-token' })
        throw new Error('Invalid authentication token')
      }

      const resolveToken = async (): Promise<{
        user: SupabaseUser | null
        slug: string
        deviceType: string
        tokenExp: number | undefined
      }> => {
        const anonymous = { user: null, slug: '', deviceType: 'desktop', tokenExp: undefined }
        if (!token) {
          ports.logger.debug({ documentName }, 'No token provided - anonymous')
          return anonymous
        }

        let tokenData: { slug?: unknown; deviceType?: unknown; accessToken?: unknown }
        try {
          const parsed: unknown = JSON.parse(token)
          if (!isRecord(parsed)) throw new Error('Token payload must be a JSON object')
          tokenData = parsed
        } catch (error) {
          // Malformed client tokens are client noise, not server faults — count without alerting.
          ports.logger.warn({ err: error, documentName }, 'Malformed WS auth token')
          refuseInvalidToken()
          return anonymous
        }

        const slug = typeof tokenData.slug === 'string' ? tokenData.slug : ''
        const deviceType =
          typeof tokenData.deviceType === 'string' ? tokenData.deviceType : 'desktop'
        const accessToken = tokenData.accessToken
        if (!accessToken) return { user: null, slug, deviceType, tokenExp: undefined }

        if (typeof accessToken !== 'string') {
          ports.logger.warn({ documentName }, 'Malformed WS accessToken field')
          refuseInvalidToken()
          return { user: null, slug, deviceType, tokenExp: undefined }
        }

        const outcome = await ports.verifyToken(accessToken)
        switch (outcome.kind) {
          case 'user': {
            const claims = decodeJwtClaims(accessToken)
            // In every environment: the dev fallback below would admit it as anonymous.
            if (claims?.client_id !== undefined) {
              ports.metrics.wsAuthRejectionsTotal.inc({ reason: 'connected-app' })
              throw new Error('Connected apps cannot open documents over WebSocket')
            }
            // The verify cache can return a token past its exp. Admitting it would arm
            // a zero-delay expiry close, and the tab would reconnect in a loop.
            const exp = typeof claims?.exp === 'number' ? claims.exp : undefined
            if (exp !== undefined && exp * 1000 <= now()) {
              refuseInvalidToken()
              ports.logger.warn({ documentName }, 'Token already expired - allowing in dev')
              return { user: null, slug, deviceType, tokenExp: undefined }
            }
            ports.logger.debug({ userId: outcome.user.sub, documentName }, 'Token verified')
            return { user: outcome.user, slug, deviceType, tokenExp: exp }
          }
          case 'unavailable':
            // Keep slug/deviceType — only identity degrades to anonymous so a
            // transient auth outage cannot mint the wrong first-save slug.
            ports.logger.warn({ documentName }, 'Transient auth failure - degrading to anonymous')
            return { user: null, slug, deviceType, tokenExp: undefined }
          case 'invalid':
            refuseInvalidToken()
            ports.logger.warn({ documentName }, 'Token verification failed - allowing in dev')
            return { user: null, slug, deviceType, tokenExp: undefined }
          default: {
            const _exhaustive: never = outcome
            return _exhaustive
          }
        }
      }

      const { user, slug, deviceType, tokenExp } = await resolveToken()

      // Access is read authoritatively from DB in one query (metadata, tombstone, and
      // caller grant) to protect DB_POOL_SIZE=5. Failed lookups fail closed.
      let access: WsDocumentAccessState | null = null
      const authUserId = user?.sub && user.is_anonymous !== true ? user.sub : null
      try {
        access = await ports.loadDocumentAccess(documentName, authUserId)
      } catch (error) {
        ports.logger.warn(
          { err: error, documentName },
          'Document access lookup failed; denying connection'
        )
      }

      const lookupFailed = access === null
      const wsDecision = resolveWsDocumentAccess({
        generalAccess: access?.generalAccess ?? 'edit',
        isPrivate: access?.isPrivate ?? false,
        readOnly: access?.readOnly ?? false,
        ownerId: access?.ownerId ?? null,
        user,
        grant: access?.grant ?? null,
        lookupFailed,
        deleted: access?.deleted ?? false,
        purged: access?.purged ?? false,
        now: new Date(now())
      })
      if (wsDecision.access === 'deny') {
        ports.metrics.wsAuthRejectionsTotal.inc({ reason: wsDecision.reason })
        ports.logger.info(
          {
            documentName,
            hasUser: Boolean(user),
            lookupFailed,
            deleted: access?.deleted ?? false,
            purged: access?.purged ?? false
          },
          'Denying WS connection to private/deleted/uncertain document'
        )
        throw new Error('Access denied for private document')
      }

      // Keep authorizedScope binary: read-write for owner|full|edit, readonly for comment|view.
      if (wsDecision.readOnly) {
        connectionConfig.readOnly = true
      }

      return {
        user,
        slug,
        documentId: documentName,
        deviceType,
        tokenExp,
        effectiveRole: wsDecision.effectiveRole,
        arrivedAt: now()
      }
    },

    beforeHandleMessage: (payload: WsBeforeHandleMessagePayload) =>
      beforeHandleMessage(payload, { metrics: ports.metrics, logger: ports.logger }),

    async onStateless({ payload, connection, document }: WsStatelessPayload) {
      ports.metrics.wsMessagesTotal.inc({ type: 'stateless' })

      let parsedPayload: Record<string, unknown>
      try {
        const parsed: unknown = JSON.parse(payload)
        if (!isRecord(parsed)) return
        parsedPayload = parsed
      } catch {
        return
      }

      if (
        parsedPayload.msg === SECTION_TYPE ||
        (parsedPayload.msg === 'history' && parsedPayload.type === SECTION_TYPE)
      ) {
        await dispatchHistorySectionStateless({
          payload: parsedPayload,
          connection,
          document,
          reader: ports.sectionReader,
          sectionChangeLineEnabled: ports.sectionChangeLineEnabled,
          timelineCooldown: sectionTimelineCooldown,
          isRoomSealed: ports.roomState.isRoomSealed,
          isConnectionEvicted: ports.roomState.isConnectionEvicted,
          logger: ports.logger,
          now
        })
        return
      }

      if (parsedPayload.msg === 'history') {
        await handleHistoryStateless(historyDeps, parsedPayload, connection, document)
        return
      }

      // DocumentOccupancyExtension reads it; it is never relayed to the room.
      if (parsedPayload.msg === READING_MSG) return

      // Evicted sockets and sealed rooms must never broadcast relay frames.
      if (
        ports.roomState.isRoomSealed(document) ||
        ports.roomState.isConnectionEvicted(connection)
      ) {
        return
      }

      const verdict = decideStatelessRelay(parsedPayload)
      if (!verdict.relay) {
        ports.metrics.statelessRelayDroppedTotal.inc({ reason: verdict.reason })
        ports.logger.warn(
          {
            documentName: document.name,
            // Attacker-controlled, and this arm exists to stop an amplifier.
            type: String(parsedPayload.type).slice(0, 64),
            ...(verdict.reason === 'oversized'
              ? { relayBytes: verdict.bytes, limit: MAX_STATELESS_RELAY_BYTES }
              : {})
          },
          'Refused stateless relay'
        )
        return
      }

      document.broadcastStateless(verdict.body)
    }
  }
}
