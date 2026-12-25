import { useOpenPadMembership } from '@hooks/useOpenPadMembership'
import { selectDocumentId, useAuthStore, useStore } from '@stores'
import { QueryClientContext } from '@tanstack/react-query'
import { canFavoriteDocument, selectCallerUserId } from '@utils/documentAccessPolicy'
import { useContext } from 'react'

import { buildDocumentActions, type BuildDocumentActionsContext } from '../documentActions'

type UseDocumentActionsOptions = Pick<
  BuildDocumentActionsContext,
  'surface' | 'isMobile' | 'headerCollapsed' | 'onRename'
> & {
  /** Command jump searches the Merged list, so it reads it even when Favorite is not offered. */
  listDocs?: boolean
  /** False where there is no live pad: no rows, and no Follow read. */
  enabled?: boolean
}

/** The document actions and the open-pad membership behind them, for every host of the rows. */
export function useDocumentActions({
  listDocs,
  enabled = true,
  ...host
}: UseDocumentActionsOptions) {
  const queryClient = useContext(QueryClientContext)
  const callerUserId = useAuthStore(selectCallerUserId)
  const documentId = useStore(selectDocumentId) ?? ''
  const metadata = useStore((state) => state.settings.metadata)
  const isAuthServiceAvailable = useStore((state) => state.settings.isAuthServiceAvailable)
  const workspaceJoin = useStore((state) => state.settings.workspaceJoin)
  // The builder reads these through `getState`, so a change must render the host again.
  useAuthStore((state) => state.loading)
  useStore((state) => state.settings.padMode)
  useStore((state) => state.settings.providerStatus)
  useStore((state) => state.settings.accessRemoved)
  useStore((state) => state.settings.authorizedScope)
  useStore((state) => state.settings.editor.instance)

  const membership = useOpenPadMembership({
    documentId,
    userId: callerUserId,
    listEnabled:
      listDocs ?? canFavoriteDocument({ isAuthServiceAvailable, metadata }, callerUserId),
    followEnabled:
      enabled &&
      Boolean(isAuthServiceAvailable && callerUserId && documentId) &&
      workspaceJoin === 'joined'
  })

  const actions = enabled
    ? buildDocumentActions({
        ...host,
        settings: useStore.getState().settings,
        callerUserId,
        queryClient,
        isFavorite: membership.isFavorite,
        favoriteDisabled: membership.favoritePending,
        onToggleFavorite: () => void membership.toggleFavorite(),
        isFollowing: membership.isFollowing,
        canToggleFollow: workspaceJoin === 'joined' && membership.canToggleFollow,
        onToggleFollow: () => void membership.toggleFollow()
      })
    : []

  return { actions, membership }
}
