import { ownerDocumentsPrefix } from '@components/settings/documentsQueryKey'
import { type Pages, removeDocumentFromPages } from '@components/settings/utils/documentsPageCache'
import * as toast from '@components/toast'
import {
  documentRestPath,
  OFFLINE_ERROR_MESSAGE,
  RestApiError,
  restApiRequest
} from '@services/restApi'
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { FaceSource } from '@utils/avatarFace'
import { leaveOpenDocument } from '@utils/documentAccessLifecycle'
import {
  type DocumentEffectiveRole,
  type DocumentGeneralAccess,
  type DocumentGrantRole,
  getCallerUserId
} from '@utils/documentAccessPolicy'
import type { DocumentAccessRequestRole, DocumentAgentAccessPolicy } from '@utils/fetchDocument'

/** Security and sharing writes fail fast offline so stale access flips never queue silently. */
export function refuseOfflineShareMutation(): boolean {
  if (onlineManager.isOnline()) return false
  toast.Error(OFFLINE_ERROR_MESSAGE)
  return true
}

export interface DocumentAccessApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  signal?: AbortSignal
  requireOnline?: boolean
  /** When true (default), verifies `{ success: true, data }` envelope and returns `data`. */
  requireEnvelopeData?: boolean
  fallbackError: string
  invalidResponseError?: string
}

/**
 * Shared authenticated `rest-api` transport for document-access, people, sharing, invites, and leave.
 * Thin adapter over `restApiRequest` with auth required and server error message surfacing.
 */
export async function requestDocumentAccessApi<T>(
  path: string,
  options: DocumentAccessApiRequestOptions
): Promise<T> {
  return restApiRequest<T>(path, {
    method: options.method,
    body: options.body,
    signal: options.signal,
    requireAuth: true,
    requireOnline: options.requireOnline,
    envelope: options.requireEnvelopeData === false ? 'optional' : 'strict',
    fallbackError: options.fallbackError,
    invalidResponseError: options.invalidResponseError,
    useServerErrorMessage: true
  })
}

export type DocumentPersonProfile = Pick<
  FaceSource,
  'id' | 'avatar_url' | 'avatar_updated_at' | 'full_name' | 'display_name'
>

export interface DocumentLastEdit {
  userId: string
  profile: DocumentPersonProfile | null
  lastEditAt: string
}

export interface DocumentEditorPerson {
  userId: string
  profile: DocumentPersonProfile | null
  lastEditAt: string | null
  isOwner: boolean
}

export interface DocumentVisitorPerson {
  userId: string
  profile: DocumentPersonProfile | null
  lastSeenAt: string
}

export type DocumentInviteLinkRole = 'edit' | 'comment' | 'view'

export interface DocumentInviteLink {
  id: string
  role: DocumentInviteLinkRole
  expiresAt: string
  url: string
  useCount: number
}

export interface PendingEmailInvite {
  id: string
  email: string
  role: DocumentGrantRole
  note: string | null
  expiresAt: string
  createdAt: string
}

export interface DocumentSharingGrant {
  userId: string
  role: DocumentGrantRole
  email?: string | null
  profile: DocumentPersonProfile | null
  grantedBy: string
  createdAt: string
  expiresAt?: string | null
  effectiveRole: DocumentEffectiveRole
}

export interface DocumentChatBan {
  userId: string
  bannedBy: string | null
  createdAt: string
  profile: DocumentPersonProfile | null
}

export interface DocumentAccessRequest {
  id: string
  requesterUserId: string
  requestedRole: DocumentAccessRequestRole
  message: string | null
  createdAt: string
  profile: DocumentPersonProfile | null
  email?: string | null
}

export interface DocumentOwnershipTransfer {
  id: string
  fromOwnerId: string
  toUserId: string | null
  toEmail: string
  expiresAt: string
  createdAt: string
  fromOwnerProfile?: DocumentPersonProfile | null
  toProfile?: DocumentPersonProfile | null
  isRecipient?: boolean
}

export interface DocumentPeopleData {
  lastEdit: DocumentLastEdit | null
  editors: DocumentEditorPerson[]
  visitorCount: number
  visitors?: DocumentVisitorPerson[]
  grants?: DocumentSharingGrant[]
  generalAccess?: DocumentGeneralAccess
  effectiveRole?: DocumentEffectiveRole
  agentAccessPolicy?: DocumentAgentAccessPolicy
  disableViewerExport?: boolean
  allowVisitorCopy?: boolean
  inviteLinks?: DocumentInviteLink[]
  pendingEmailInvites?: PendingEmailInvite[]
  chatBans?: DocumentChatBan[]
  accessRequests?: DocumentAccessRequest[]
  pendingTransfer?: DocumentOwnershipTransfer | null
}

export const documentPeopleKey = (documentId: string | undefined) =>
  ['document-people', documentId] as const

export async function fetchDocumentPeople(
  documentId: string,
  signal?: AbortSignal
): Promise<DocumentPeopleData> {
  return requestDocumentAccessApi<DocumentPeopleData>(documentRestPath(documentId, '/people'), {
    method: 'GET',
    signal,
    fallbackError: 'Failed to load people',
    invalidResponseError: 'Invalid document people response'
  })
}

/** Fetches editors, visitors, grants, and manager invites for a signed-in reader. */
export function useDocumentPeople(documentId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: documentPeopleKey(documentId),
    enabled: Boolean(documentId && enabled),
    staleTime: 0,
    refetchOnMount: 'always',
    queryFn: ({ signal }) => fetchDocumentPeople(documentId!, signal)
  })
}

/** Bans a non-owner chatter from a public document's chat (`POST /documents/:id/chat-bans/:userId`). */
export async function banDocumentChatUser(documentId: string, userId: string): Promise<void> {
  await requestDocumentAccessApi(
    documentRestPath(documentId, `/chat-bans/${encodeURIComponent(userId)}`),
    {
      method: 'POST',
      requireOnline: true,
      requireEnvelopeData: false,
      fallbackError: 'Couldn’t remove user from chat'
    }
  )
}

/** Restores a banned chatter to a document's chat (`DELETE /documents/:id/chat-bans/:userId`). */
export async function unbanDocumentChatUser(documentId: string, userId: string): Promise<void> {
  await requestDocumentAccessApi(
    documentRestPath(documentId, `/chat-bans/${encodeURIComponent(userId)}`),
    {
      method: 'DELETE',
      requireOnline: true,
      requireEnvelopeData: false,
      fallbackError: 'Couldn’t restore user to chat'
    }
  )
}

export interface SubmitDocumentAccessRequestInput {
  slug: string
  requestedRole: DocumentAccessRequestRole
  message?: string
}

export interface SubmitDocumentAccessRequestResult {
  id: string
  status: 'pending'
  requestedRole: DocumentAccessRequestRole
  createdAt?: string
}

/** Submits a slug-based access request (`POST /documents/access-requests`; never sends `documentId`). */
export async function submitDocumentAccessRequest(
  input: SubmitDocumentAccessRequestInput
): Promise<SubmitDocumentAccessRequestResult> {
  const body: Record<string, unknown> = {
    slug: input.slug,
    requestedRole: input.requestedRole
  }
  const trimmedMessage = input.message?.trim()
  if (trimmedMessage) body.message = trimmedMessage
  return requestDocumentAccessApi<SubmitDocumentAccessRequestResult>('/documents/access-requests', {
    method: 'POST',
    body,
    requireOnline: true,
    fallbackError: 'Couldn’t send access request',
    invalidResponseError: 'Invalid access request response'
  })
}

/** Extracts an ISO cooldown timestamp from a `RestApiError` (`429 COOLDOWN_ACTIVE`) or `Retry-After`. */
export function extractAccessRequestCooldown(error: unknown): string | null {
  if (!(error instanceof RestApiError)) return null
  const nested =
    error.details?.details && typeof error.details.details === 'object'
      ? (error.details.details as Record<string, unknown>)
      : null
  const fromDetails = error.details?.cooldownUntil ?? nested?.cooldownUntil
  if (typeof fromDetails === 'string' && !Number.isNaN(Date.parse(fromDetails))) {
    return fromDetails
  }
  if (error.status === 429 && error.retryAfter) {
    const seconds = Number(error.retryAfter)
    if (Number.isFinite(seconds) && seconds > 0) {
      return new Date(Date.now() + seconds * 1000).toISOString()
    }
    const parsed = Date.parse(error.retryAfter)
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString()
  }
  return null
}

export type ClassifiedAccessRequestError =
  | { kind: 'already-pending' }
  | { kind: 'already-has-access' }
  | { kind: 'cooldown'; cooldownUntil: string | null }
  | { kind: 'error'; message: string }

/** Decodes `POST /documents/access-requests` failures into a single discriminated outcome. */
export function classifyAccessRequestError(error: unknown): ClassifiedAccessRequestError {
  if (error instanceof RestApiError) {
    if (error.code === 'REQUEST_ALREADY_PENDING') return { kind: 'already-pending' }
    if (error.code === 'ALREADY_HAS_ACCESS') return { kind: 'already-has-access' }
    const cooldownUntil = extractAccessRequestCooldown(error)
    if (error.code === 'COOLDOWN_ACTIVE' || (error.status === 429 && cooldownUntil)) {
      return { kind: 'cooldown', cooldownUntil }
    }
  }
  return {
    kind: 'error',
    message: error instanceof Error ? error.message : 'Couldn’t send access request'
  }
}

/** True when a decline cooldown timestamp lies in the future. */
export function isCooldownActive(
  cooldownUntil: string | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!cooldownUntil) return false
  const ts = Date.parse(cooldownUntil)
  return !Number.isNaN(ts) && ts > nowMs
}

/** Formats a cooldown expiration timestamp as a readable date for gate/dialog notices. */
export function formatCooldownDate(cooldownUntil: string): string {
  const date = new Date(cooldownUntil)
  if (Number.isNaN(date.getTime())) return cooldownUntil
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

export interface LeaveDocumentGrantVariables {
  documentId: string
  isInviteOnly: boolean
  /** When provided (e.g. Documents list), toast reads `Left “${name}”`; otherwise `You left this document`. */
  name?: string
}

export interface LeaveDocumentGrantResult {
  wasOpen: boolean
  lostOpenAccess: boolean
}

/**
 * Self-leave (`DELETE /documents/:documentId/grants/me`) shared by Share and Documents list.
 * Delegates open-pad teardown to `leaveOpenDocument` and reconciles people + documents caches.
 */
export function useLeaveDocumentGrant(userId?: string) {
  const queryClient = useQueryClient()

  const mutation = useMutation<LeaveDocumentGrantResult, Error, LeaveDocumentGrantVariables>({
    mutationKey: ['documentSharing', 'leave'],
    networkMode: 'always',
    mutationFn: async ({ documentId, isInviteOnly }) => {
      if (!documentId) throw new Error('Missing document ID')
      if (!onlineManager.isOnline()) throw new Error(OFFLINE_ERROR_MESSAGE)

      return leaveOpenDocument({
        documentId,
        isInviteOnly,
        revokeGrant: async () => {
          await requestDocumentAccessApi(documentRestPath(documentId, '/grants/me'), {
            method: 'DELETE',
            requireOnline: true,
            requireEnvelopeData: false,
            fallbackError: 'Couldn’t leave document'
          })
        }
      })
    },
    onSuccess: async (_result, { documentId, name }) => {
      void queryClient.invalidateQueries({ queryKey: documentPeopleKey(documentId) })

      const effectiveUserId = userId || getCallerUserId() || ''
      if (effectiveUserId) {
        const filter = { queryKey: ownerDocumentsPrefix(effectiveUserId) }
        await queryClient.cancelQueries({
          ...filter,
          predicate: (q) => q.state.data !== undefined
        })
        const entries = queryClient.getQueriesData<Pages>(filter)
        for (const [key, pages] of entries) {
          if (!pages) continue
          const outcome = removeDocumentFromPages(pages, documentId)
          if (outcome) queryClient.setQueryData(key, outcome.pages)
        }
        void queryClient.invalidateQueries(filter)
      }

      toast.Success(name ? `Left “${name}”` : 'You left this document')
    },
    onError: (error) => {
      toast.Error(error instanceof Error ? error.message : 'Couldn’t leave document')
    }
  })

  return {
    leaveDocument: mutation.mutateAsync,
    isLeaving: mutation.isPending
  }
}
