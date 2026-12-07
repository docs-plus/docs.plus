import { ownerDocumentsPrefix } from '@components/settings/documentsQueryKey'
import { type Pages, removeDocumentFromPages } from '@components/settings/utils/documentsPageCache'
import * as toast from '@components/toast'
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { FaceSource } from '@utils/avatarFace'
import { leaveOpenDocument } from '@utils/documentAccessLifecycle'
import {
  type DocumentEffectiveRole,
  type DocumentGeneralAccess,
  type DocumentGrantRole,
  getCallerUserId
} from '@utils/documentAccessPolicy'
import type { DocumentAgentAccessPolicy } from '@utils/fetchDocument'
import { supabaseClient } from '@utils/supabase'

const OFFLINE_ERROR_MESSAGE = 'You are offline. This change was not saved.'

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
 * Enforces optional offline fail-fast, auth `token` header, and uniform house error/envelope parsing.
 */
export async function requestDocumentAccessApi<T>(
  path: string,
  options: DocumentAccessApiRequestOptions
): Promise<T> {
  if (options.requireOnline && !onlineManager.isOnline()) {
    throw new Error(OFFLINE_ERROR_MESSAGE)
  }

  const {
    data: { session }
  } = await supabaseClient.auth.getSession()
  if (!session?.access_token) {
    throw new Error('Authentication required')
  }

  const headers: Record<string, string> = { token: session.access_token }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }

  const response = await fetch(`${process.env.NEXT_PUBLIC_RESTAPI_URL}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal
  })

  if (!response.ok) {
    const errBody = await response.json().catch(() => null)
    const msg = errBody?.error?.message
    throw new Error(typeof msg === 'string' && msg.trim().length > 0 ? msg : options.fallbackError)
  }

  const json = await response.json().catch(() => null)
  if (options.requireEnvelopeData !== false) {
    if (!json?.success || json.data === undefined || json.data === null) {
      throw new Error(options.invalidResponseError ?? options.fallbackError)
    }
    return json.data as T
  }

  return (json?.data ?? json ?? { success: true }) as T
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

export interface DocumentPeopleData {
  lastEdit: DocumentLastEdit | null
  editors: DocumentEditorPerson[]
  visitorCount: number
  visitors?: DocumentVisitorPerson[]
  grants?: DocumentSharingGrant[]
  generalAccess?: DocumentGeneralAccess
  effectiveRole?: DocumentEffectiveRole
  agentAccessPolicy?: DocumentAgentAccessPolicy
  inviteLinks?: DocumentInviteLink[]
  pendingEmailInvites?: PendingEmailInvite[]
}

export const documentPeopleKey = (documentId: string | undefined) =>
  ['document-people', documentId] as const

export async function fetchDocumentPeople(
  documentId: string,
  signal?: AbortSignal
): Promise<DocumentPeopleData> {
  return requestDocumentAccessApi<DocumentPeopleData>(
    `/documents/${encodeURIComponent(documentId)}/people`,
    {
      method: 'GET',
      signal,
      fallbackError: 'Failed to load people',
      invalidResponseError: 'Invalid document people response'
    }
  )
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
 * Unified self-leave (`DELETE /documents/:documentId/grants/me`) shared by Share and Documents list.
 * Delegates open-pad teardown / live IDB wipe / public rescoping to `leaveOpenDocument`,
 * and reconciles both `documentPeople` and `ownerDocuments` React Query caches.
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
          await requestDocumentAccessApi(`/documents/${encodeURIComponent(documentId)}/grants/me`, {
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
