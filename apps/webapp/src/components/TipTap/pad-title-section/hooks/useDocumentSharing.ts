import * as toast from '@components/toast'
import {
  documentPeopleKey,
  refuseOfflineShareMutation,
  requestDocumentAccessApi
} from '@hooks/useDocumentPeople'
import { useStore } from '@stores'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { DocumentGeneralAccess, DocumentGrantRole } from '@utils/documentAccessPolicy'
import type { DocumentAgentAccessPolicy, DocumentMetadata } from '@utils/fetchDocument'

import type { DocumentSharingData, SwitchInviteOnlyKeepEntry } from '../types'

function patchOpenDocumentMetadata(documentId: string, patch: Partial<DocumentMetadata>): void {
  const { settings, setWorkspaceSetting } = useStore.getState()
  if (settings.metadata?.documentId !== documentId) return
  setWorkspaceSetting('metadata', { ...settings.metadata, ...patch })
}

/** Offline-guarded mutations for general access, grants, Invite only switch, and AI policy. */
export function useDocumentSharingMutations(documentId: string | undefined, slug?: string) {
  const queryClient = useQueryClient()

  const invalidatePeople = () => {
    if (!documentId) return
    void queryClient.invalidateQueries({ queryKey: documentPeopleKey(documentId) })
  }

  const requireDocumentId = () => {
    if (!documentId) throw new Error('Missing document ID')
    return encodeURIComponent(documentId)
  }

  const generalAccessMutation = useMutation({
    mutationKey: ['documentSharing', 'generalAccess', documentId],
    networkMode: 'always',
    mutationFn: async (generalAccess: DocumentGeneralAccess) => {
      const encodedId = requireDocumentId()
      const body: Record<string, unknown> = { generalAccess }
      if (slug) body.slug = slug
      const data = await requestDocumentAccessApi<{
        generalAccess?: DocumentGeneralAccess
        isPrivate?: boolean
        readOnly?: boolean
      }>(`/documents/${encodedId}/general-access`, {
        method: 'PUT',
        body,
        requireOnline: true,
        requireEnvelopeData: false,
        fallbackError: 'Couldn’t update General access'
      })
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
      const encodedId = requireDocumentId()
      const body: Record<string, unknown> = { keep }
      if (slug) body.slug = slug
      return requestDocumentAccessApi(`/documents/${encodedId}/invite-only`, {
        method: 'POST',
        body,
        requireOnline: true,
        requireEnvelopeData: false,
        fallbackError: 'Couldn’t switch to Invite only'
      })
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
      const encodedId = requireDocumentId()
      return requestDocumentAccessApi(
        `/documents/${encodedId}/grants/${encodeURIComponent(userId)}`,
        {
          method: 'PATCH',
          body: { role },
          requireOnline: true,
          requireEnvelopeData: false,
          fallbackError: 'Couldn’t update access'
        }
      )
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
      const encodedId = requireDocumentId()
      return requestDocumentAccessApi(
        `/documents/${encodedId}/grants/${encodeURIComponent(userId)}`,
        {
          method: 'DELETE',
          requireOnline: true,
          requireEnvelopeData: false,
          fallbackError: 'Couldn’t remove access'
        }
      )
    },
    onSuccess: () => {
      invalidatePeople()
      toast.Success('Access removed')
    },
    onError: (error) => {
      toast.Error(error instanceof Error ? error.message : 'Couldn’t remove access')
    }
  })

  const agentPolicyMutation = useMutation({
    mutationKey: ['documentSharing', 'agentAccessPolicy', documentId],
    networkMode: 'always',
    mutationFn: async (agentAccessPolicy: DocumentAgentAccessPolicy) => {
      const encodedId = requireDocumentId()
      await requestDocumentAccessApi(`/documents/${encodedId}/settings`, {
        method: 'PUT',
        body: { agentAccessPolicy },
        requireOnline: true,
        requireEnvelopeData: false,
        fallbackError: 'Couldn’t update Connected AI apps'
      })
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
    updateAgentAccessPolicy: async (agentAccessPolicy: DocumentAgentAccessPolicy) => {
      if (refuseOfflineShareMutation()) return null
      return agentPolicyMutation.mutateAsync(agentAccessPolicy)
    },
    isUpdatingGeneralAccess: generalAccessMutation.isPending,
    isSwitchingToInviteOnly: switchToInviteOnlyMutation.isPending,
    isUpdatingGrant: updateGrantMutation.isPending,
    isRemovingGrant: removeGrantMutation.isPending,
    isUpdatingAgentPolicy: agentPolicyMutation.isPending
  }
}
