import * as toast from '@components/toast'
import { padUrl } from '@services/padUrl'
import { documentRestPath, restApiRequest } from '@services/restApi'
import { useStore } from '@stores'
import { onlineManager, useMutation } from '@tanstack/react-query'
import type { DocumentMetadata } from '@utils/fetchDocument'
import { adoptDocumentSlug, adoptOwner, patchOpenPadMetadata } from '@utils/openPadMetadata'
import { plainTitle, sendDocTitleStateless } from '@utils/titleWrite'

export interface UpdateDocMetadataParams {
  title?: string
  description?: string
  keywords?: string[]
  documentId: string
  // URL slug — lets the backend anchor a never-persisted draft under the slug
  // reload resolves by, instead of slugify(title). Consumed only on row create.
  slug?: string
}

export interface UpdateDocMetadataResponse {
  documentId: string
  slug?: string | null
  ownerId?: string | null
  title?: string | null
  description?: string | null
  keywords?: string[] | string | null
}

/** PUT /documents/:documentId for title, description, and keywords writes. */
export async function putDocumentMetadata({
  title,
  description,
  keywords,
  documentId,
  slug
}: UpdateDocMetadataParams): Promise<UpdateDocMetadataResponse> {
  const body: Partial<UpdateDocMetadataParams> = {}
  if (title !== undefined) body.title = title
  if (description !== undefined) body.description = description
  if (keywords !== undefined) body.keywords = keywords
  if (slug !== undefined) body.slug = slug

  return restApiRequest<UpdateDocMetadataResponse>(documentRestPath(documentId), {
    method: 'PUT',
    body,
    fallbackError: 'Failed to update document metadata',
    invalidResponseError: 'Invalid update response'
  })
}

export interface UseUpdateDocMetadataOptions {
  /** Skip the offline warning toast when the caller shows inline paused status. */
  silentOfflineToast?: boolean
}

const normalizeKeywords = (
  raw: UpdateDocMetadataResponse['keywords'],
  fallback: string[]
): string[] => {
  if (Array.isArray(raw)) return raw
  if (typeof raw === 'string') {
    return raw
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
  }
  return fallback
}

const useUpdateDocMetadata = (options: UseUpdateDocMetadataOptions = {}) => {
  const { isPending, isPaused, isSuccess, isError, error, mutate, mutateAsync, reset, data } =
    useMutation<UpdateDocMetadataResponse, Error, UpdateDocMetadataParams>({
      mutationKey: ['updateDocumentMetadata'],
      // Offline saves pause and resume on reconnect. One scope runs them in order,
      // so the last title typed is the last one saved.
      scope: { id: 'updateDocumentMetadata' },
      onMutate: () => {
        if (!options.silentOfflineToast && !onlineManager.isOnline()) {
          toast.Warning(
            'You are offline. This change will save when you reconnect. Keep this page open.'
          )
        }
      },
      mutationFn: putDocumentMetadata,
      // Hook-level, so a save queued offline still relays after its dialog unmounts.
      // Documents list uses optimistic updates — do NOT invalidate here (avoids flash).
      onSuccess: (responseData, { documentId, title, description, keywords }) => {
        // A PUT that creates a draft's row makes a signed-in caller its owner. The
        // first edit then cedes and broadcasts nothing, so the pad learns it here.
        if (responseData.ownerId) adoptOwner(documentId, responseData.ownerId)
        if (
          typeof responseData.slug === 'string' &&
          adoptDocumentSlug(documentId, responseData.slug)
        ) {
          void padUrl.go({ kind: 'slugRenamed', slug: responseData.slug })
        }

        if (title === undefined && description === undefined && keywords === undefined) return
        const patch: Partial<DocumentMetadata> = {}
        if (title !== undefined) {
          patch.title = plainTitle(responseData.title ?? '')
        }
        if (description !== undefined) {
          patch.description = responseData.description ?? ''
        }
        if (keywords !== undefined) {
          patch.keywords = normalizeKeywords(responseData.keywords, keywords)
        }
        if (!patchOpenPadMetadata(documentId, patch)) return

        if (title !== undefined) {
          sendDocTitleStateless(useStore.getState().settings.hocuspocusProvider)
        }
      }
    })

  return {
    isPending,
    isPaused,
    isSuccess,
    isError,
    error,
    mutate,
    mutateAsync,
    reset,
    data
  }
}

export default useUpdateDocMetadata
