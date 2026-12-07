import * as toast from '@components/toast'
import { documentPeopleKey, useDocumentPeople } from '@hooks/useDocumentPeople'
import { useStore } from '@stores'
import { onlineManager, useMutation, useQueryClient } from '@tanstack/react-query'
import type { DocumentAgentAccessPolicy, DocumentMetadata } from '@utils/fetchDocument'
import type { DocumentGeneralAccess, DocumentGrantRole } from '@utils/isDocumentOwner'
import { supabaseClient } from '@utils/supabase'

import type { DocumentSharingData, SwitchInviteOnlyKeepEntry } from '../types'

export const OFFLINE_ERROR_MESSAGE = 'You are offline. This change was not saved.'

/** Security and sharing writes fail fast offline so stale access flips never queue silently. */
export function refuseOfflineShareMutation(): boolean {
  if (onlineManager.isOnline()) return false
  toast.Error(OFFLINE_ERROR_MESSAGE)
  return true
}

export async function getAuthHeaders(): Promise<Record<string, string>> {
  const {
    data: { session }
  } = await supabaseClient.auth.getSession()
  if (!session?.access_token) {
    throw new Error('Authentication required')
  }
  return {
    'Content-Type': 'application/json',
    token: session.access_token
  }
}

export async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null)
  const msg = body?.error?.message
  return typeof msg === 'string' && msg.trim().length > 0 ? msg : fallback
}

function patchOpenDocumentMetadata(documentId: string, patch: Partial<DocumentMetadata>): void {
  const { settings, setWorkspaceSetting } = useStore.getState()
  if (settings.metadata?.documentId !== documentId) return
  setWorkspaceSetting('metadata', { ...settings.metadata, ...patch })
}

/** Reads `GET /api/documents/:documentId/people`, sharing cache with DocumentPeopleSection. */
export function useDocumentSharing(documentId: string | undefined, enabled: boolean) {
  return useDocumentPeople(documentId, enabled)
}

export function useDocumentSharingMutations(documentId: string | undefined, slug?: string) {
  const queryClient = useQueryClient()

  const invalidatePeople = () => {
    if (!documentId) return
    void queryClient.invalidateQueries({ queryKey: documentPeopleKey(documentId) })
  }

  const generalAccessMutation = useMutation({
    mutationKey: ['documentSharing', 'generalAccess', documentId],
    networkMode: 'always',
    mutationFn: async (generalAccess: DocumentGeneralAccess) => {
      if (!documentId) throw new Error('Missing document ID')
      if (!onlineManager.isOnline()) throw new Error(OFFLINE_ERROR_MESSAGE)
      const headers = await getAuthHeaders()
      const url = `${process.env.NEXT_PUBLIC_RESTAPI_URL}/documents/${encodeURIComponent(documentId)}/general-access`
      const body: Record<string, unknown> = { generalAccess }
      if (slug) body.slug = slug
      const response = await fetch(url, {
        method: 'PUT',
        headers,
        body: JSON.stringify(body)
      })
      if (!response.ok) {
        throw new Error(await readErrorMessage(response, 'Couldn’t update General access'))
      }
      const json = await response.json().catch(() => null)
      const data = json?.data as
        | { generalAccess?: DocumentGeneralAccess; isPrivate?: boolean; readOnly?: boolean }
        | undefined
      return {
        generalAccess: data?.generalAccess ?? generalAccess,
        isPrivate: data?.isPrivate ?? generalAccess === 'invite',
        readOnly: data?.readOnly ?? (generalAccess === 'view' || generalAccess === 'comment')
      }
    },
    onSuccess: (data) => {
      if (documentId) {
        patchOpenDocumentMetadata(documentId, {
          generalAccess: data.generalAccess,
          isPrivate: data.isPrivate,
          readOnly: data.readOnly
        })
      }
      invalidatePeople()
      toast.Success('General access updated')
    },
    onError: (error) => {
      toast.Error(error instanceof Error ? error.message : 'Couldn’t update General access')
    }
  })

  const switchToInviteOnlyMutation = useMutation({
    mutationKey: ['documentSharing', 'inviteOnly', documentId],
    networkMode: 'always',
    mutationFn: async (keep: SwitchInviteOnlyKeepEntry[]) => {
      if (!documentId) throw new Error('Missing document ID')
      if (!onlineManager.isOnline()) throw new Error(OFFLINE_ERROR_MESSAGE)
      const headers = await getAuthHeaders()
      const url = `${process.env.NEXT_PUBLIC_RESTAPI_URL}/documents/${encodeURIComponent(documentId)}/invite-only`
      const body: Record<string, unknown> = { keep }
      if (slug) body.slug = slug
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body)
      })
      if (!response.ok) {
        throw new Error(await readErrorMessage(response, 'Couldn’t switch to Invite only'))
      }
      return response.json().catch(() => ({ success: true }))
    },
    onSuccess: () => {
      if (documentId) {
        patchOpenDocumentMetadata(documentId, {
          generalAccess: 'invite',
          isPrivate: true,
          readOnly: false
        })
      }
      invalidatePeople()
      toast.Success('Document is now Invite only')
    },
    onError: (error) => {
      toast.Error(error instanceof Error ? error.message : 'Couldn’t switch to Invite only')
    }
  })

  const updateGrantMutation = useMutation({
    mutationKey: ['documentSharing', 'updateGrant', documentId],
    networkMode: 'always',
    mutationFn: async ({ userId, role }: { userId: string; role: DocumentGrantRole }) => {
      if (!documentId) throw new Error('Missing document ID')
      if (!onlineManager.isOnline()) throw new Error(OFFLINE_ERROR_MESSAGE)
      const headers = await getAuthHeaders()
      const url = `${process.env.NEXT_PUBLIC_RESTAPI_URL}/documents/${encodeURIComponent(documentId)}/grants/${encodeURIComponent(userId)}`
      const response = await fetch(url, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ role })
      })
      if (!response.ok) {
        throw new Error(await readErrorMessage(response, 'Couldn’t update access'))
      }
      return response.json().catch(() => ({ success: true }))
    },
    onSuccess: () => {
      invalidatePeople()
      toast.Success('Access updated')
    },
    onError: (error) => {
      toast.Error(error instanceof Error ? error.message : 'Couldn’t update access')
    }
  })

  const removeGrantMutation = useMutation({
    mutationKey: ['documentSharing', 'removeGrant', documentId],
    networkMode: 'always',
    mutationFn: async (userId: string) => {
      if (!documentId) throw new Error('Missing document ID')
      if (!onlineManager.isOnline()) throw new Error(OFFLINE_ERROR_MESSAGE)
      const headers = await getAuthHeaders()
      const url = `${process.env.NEXT_PUBLIC_RESTAPI_URL}/documents/${encodeURIComponent(documentId)}/grants/${encodeURIComponent(userId)}`
      const response = await fetch(url, { method: 'DELETE', headers })
      if (!response.ok) {
        throw new Error(await readErrorMessage(response, 'Couldn’t remove access'))
      }
      return response.json().catch(() => ({ success: true }))
    },
    onSuccess: () => {
      invalidatePeople()
      toast.Success('Access removed')
    },
    onError: (error) => {
      toast.Error(error instanceof Error ? error.message : 'Couldn’t remove access')
    }
  })

  const leaveDocumentMutation = useMutation({
    mutationKey: ['documentSharing', 'leave', documentId],
    networkMode: 'always',
    mutationFn: async () => {
      if (!documentId) throw new Error('Missing document ID')
      if (!onlineManager.isOnline()) throw new Error(OFFLINE_ERROR_MESSAGE)
      const headers = await getAuthHeaders()
      const url = `${process.env.NEXT_PUBLIC_RESTAPI_URL}/documents/${encodeURIComponent(documentId)}/grants/me`
      const response = await fetch(url, { method: 'DELETE', headers })
      if (!response.ok) {
        throw new Error(await readErrorMessage(response, 'Couldn’t leave document'))
      }
      return response.json().catch(() => ({ success: true }))
    },
    onSuccess: () => {
      if (documentId) {
        const meta = useStore.getState().settings.metadata
        const fallbackRole =
          meta.generalAccess && meta.generalAccess !== 'invite' ? meta.generalAccess : 'view'
        patchOpenDocumentMetadata(documentId, {
          storedGrantRole: null,
          effectiveRole: fallbackRole
        })
      }
      invalidatePeople()
      toast.Success('You left this document')
    },
    onError: (error) => {
      toast.Error(error instanceof Error ? error.message : 'Couldn’t leave document')
    }
  })

  const agentPolicyMutation = useMutation({
    mutationKey: ['documentSharing', 'agentAccessPolicy', documentId],
    networkMode: 'always',
    mutationFn: async (agentAccessPolicy: DocumentAgentAccessPolicy) => {
      if (!documentId) throw new Error('Missing document ID')
      if (!onlineManager.isOnline()) throw new Error(OFFLINE_ERROR_MESSAGE)
      const headers = await getAuthHeaders()
      const url = `${process.env.NEXT_PUBLIC_RESTAPI_URL}/documents/${encodeURIComponent(documentId)}/settings`
      const response = await fetch(url, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ agentAccessPolicy })
      })
      if (!response.ok) {
        throw new Error(await readErrorMessage(response, 'Couldn’t update Connected AI apps'))
      }
      return agentAccessPolicy
    },
    onSuccess: (agentAccessPolicy) => {
      if (documentId) {
        patchOpenDocumentMetadata(documentId, { agentAccessPolicy })
        queryClient.setQueryData<DocumentSharingData | undefined>(
          documentPeopleKey(documentId),
          (prev) => (prev ? { ...prev, agentAccessPolicy } : prev)
        )
      }
      toast.Success('Connected AI apps setting updated')
    },
    onError: (error) => {
      toast.Error(error instanceof Error ? error.message : 'Couldn’t update Connected AI apps')
    }
  })

  return {
    updateGeneralAccess: async (generalAccess: DocumentGeneralAccess) => {
      if (refuseOfflineShareMutation()) return null
      return generalAccessMutation.mutateAsync(generalAccess)
    },
    switchToInviteOnly: async (keep: SwitchInviteOnlyKeepEntry[]) => {
      if (refuseOfflineShareMutation()) return null
      return switchToInviteOnlyMutation.mutateAsync(keep)
    },
    updateGrantRole: async (userId: string, role: DocumentGrantRole) => {
      if (refuseOfflineShareMutation()) return null
      return updateGrantMutation.mutateAsync({ userId, role })
    },
    removeGrant: async (userId: string) => {
      if (refuseOfflineShareMutation()) return null
      return removeGrantMutation.mutateAsync(userId)
    },
    leaveDocument: async () => {
      if (refuseOfflineShareMutation()) return null
      return leaveDocumentMutation.mutateAsync()
    },
    updateAgentAccessPolicy: async (agentAccessPolicy: DocumentAgentAccessPolicy) => {
      if (refuseOfflineShareMutation()) return null
      return agentPolicyMutation.mutateAsync(agentAccessPolicy)
    },
    isUpdatingGeneralAccess: generalAccessMutation.isPending,
    isSwitchingToInviteOnly: switchToInviteOnlyMutation.isPending,
    isUpdatingGrant: updateGrantMutation.isPending,
    isRemovingGrant: removeGrantMutation.isPending,
    isLeaving: leaveDocumentMutation.isPending,
    isUpdatingAgentPolicy: agentPolicyMutation.isPending
  }
}
