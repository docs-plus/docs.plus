import { useQuery } from '@tanstack/react-query'
import type { FaceSource } from '@utils/avatarFace'
import type { DocumentAgentAccessPolicy } from '@utils/fetchDocument'
import type {
  DocumentEffectiveRole,
  DocumentGeneralAccess,
  DocumentGrantRole
} from '@utils/isDocumentOwner'
import { supabaseClient } from '@utils/supabase'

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
  const {
    data: { session }
  } = await supabaseClient.auth.getSession()
  if (!session?.access_token) {
    throw new Error('Authentication required')
  }

  const url = `${process.env.NEXT_PUBLIC_RESTAPI_URL}/documents/${encodeURIComponent(documentId)}/people`
  const response = await fetch(url, {
    method: 'GET',
    headers: { token: session.access_token },
    signal
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    const message = body?.error?.message
    throw new Error(
      typeof message === 'string' && message.trim().length > 0
        ? message
        : `Failed to load people (${response.status})`
    )
  }

  const json = await response.json()
  if (!json?.success || !json?.data) {
    throw new Error('Invalid document people response')
  }
  return json.data as DocumentPeopleData
}

/** Fetches editors and visitors while Details is open for a signed-in reader. */
export function useDocumentPeople(documentId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: documentPeopleKey(documentId),
    enabled: Boolean(documentId && enabled),
    staleTime: 0,
    refetchOnMount: 'always',
    queryFn: ({ signal }) => fetchDocumentPeople(documentId!, signal)
  })
}
