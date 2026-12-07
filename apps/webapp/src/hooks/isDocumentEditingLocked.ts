import { authStore, useStore, type Workspace } from '@stores'
import {
  canCommentInDocument as canRoleCommentInDocument,
  type DocumentEffectiveRole,
  isDocumentAccessReadOnly,
  resolveEffectiveRole
} from '@utils/isDocumentOwner'

/** Resolve the current user's effective access role from workspace settings. */
export const selectDocumentEffectiveRole = (
  settings: Workspace,
  profileId?: string | null
): DocumentEffectiveRole =>
  resolveEffectiveRole(settings.metadata, profileId, settings.authorizedScope)

/**
 * Durable editing lock: content-fork freeze, access removal, mirrored WS
 * `authorizedScope`, or non-editable role (`comment` / `view`).
 */
export const selectDocumentEditingLocked = (
  settings: Workspace,
  profileId?: string | null
): boolean =>
  settings.providerStatus === 'error' ||
  Boolean(settings.accessRemoved) ||
  isDocumentAccessReadOnly(settings, profileId)

export const isDocumentEditingLocked = (): boolean =>
  selectDocumentEditingLocked(useStore.getState().settings, authStore.getState().profile?.id)

/**
 * Whether the desktop pad editor is allowed to return to editable mode (e.g. after a
 * sash drag). Single gate for Axis 1 (durable editing lock) and future Axis 2 (Viewing mode).
 */
export const canDesktopEditorBeEditable = (): boolean => !isDocumentEditingLocked()

/**
 * Whether the current user can post comments or chat messages on the open document.
 * False for `Can view`, during an unrecoverable provider error, or after access removal.
 */
export const selectCanComment = (settings: Workspace, profileId?: string | null): boolean => {
  if (settings.providerStatus === 'error' || settings.accessRemoved) return false
  return canRoleCommentInDocument(selectDocumentEffectiveRole(settings, profileId))
}

export const canCommentInDocument = (): boolean =>
  selectCanComment(useStore.getState().settings, authStore.getState().profile?.id)
