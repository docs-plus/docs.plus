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

/** Shared offline-guarded TanStack mutation helper for sharing and invite writes. */
export function useShareMutation<TData, TVariables>(options: {
  mutationKey: readonly unknown[]
  mutationFn: (variables: TVariables) => Promise<TData>
  fallbackError: string
  onSuccess?: (data: TData, variables: TVariables) => void
}) {
  const mutation = useMutation({
    mutationKey: options.mutationKey,
    networkMode: 'always',
    mutationFn: options.mutationFn,
    onSuccess: options.onSuccess,
    onError: (error) => {
      toast.Error(error instanceof Error ? error.message : options.fallbackError)
    }
  })

  return {
    run: async (variables: TVariables): Promise<TData | null> => {
      if (refuseOfflineShareMutation()) return null
      return mutation.mutateAsync(variables)
    },
    isPending: mutation.isPending
  }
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

  const generalAccess = useShareMutation({
    mutationKey: ['documentSharing', 'generalAccess', documentId],
    fallbackError: 'Couldn’t update General access',
    mutationFn: async (nextAccess: DocumentGeneralAccess) => {
      const encodedId = requireDocumentId()
      const body: Record<string, unknown> = { generalAccess: nextAccess }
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
        generalAccess: data?.generalAccess ?? nextAccess,
        isPrivate: data?.isPrivate ?? nextAccess === 'invite',
        readOnly: data?.readOnly ?? (nextAccess === 'view' || nextAccess === 'comment')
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
    }
  })

  const switchToInviteOnly = useShareMutation({
    mutationKey: ['documentSharing', 'inviteOnly', documentId],
    fallbackError: 'Couldn’t switch to Invite only',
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
    }
  })

  const updateGrant = useShareMutation({
    mutationKey: ['documentSharing', 'updateGrant', documentId],
    fallbackError: 'Couldn’t update access',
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
    }
  })

  const removeGrant = useShareMutation({
    mutationKey: ['documentSharing', 'removeGrant', documentId],
    fallbackError: 'Couldn’t remove access',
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
    }
  })

  const agentPolicy = useShareMutation({
    mutationKey: ['documentSharing', 'agentAccessPolicy', documentId],
    fallbackError: 'Couldn’t update Connected AI apps',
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
    }
  })

  return {
    updateGeneralAccess: generalAccess.run,
    switchToInviteOnly: switchToInviteOnly.run,
    updateGrantRole: (userId: string, role: DocumentGrantRole) => updateGrant.run({ userId, role }),
    removeGrant: removeGrant.run,
    updateAgentAccessPolicy: agentPolicy.run,
    isUpdatingGeneralAccess: generalAccess.isPending,
    isSwitchingToInviteOnly: switchToInviteOnly.isPending,
    isUpdatingGrant: updateGrant.isPending,
    isRemovingGrant: removeGrant.isPending,
    isUpdatingAgentPolicy: agentPolicy.isPending
  }
}
