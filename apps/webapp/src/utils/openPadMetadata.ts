import { authStore, useStore } from '@stores'
import type { DocumentMetadata } from '@utils/fetchDocument'

import { getCallerUserId } from './documentAccessPolicy'

/**
 * Single `documentId`-guarded writer for in-place transitions on the currently open pad's
 * metadata. No-ops when another document (or none) is mounted in `settings.metadata`.
 */
export function patchOpenPadMetadata(
  documentId: string,
  patch: Partial<DocumentMetadata>
): boolean {
  const { settings, setWorkspaceSetting } = useStore.getState()
  const metadata = settings.metadata
  if (metadata?.documentId !== documentId) return false
  setWorkspaceSetting('metadata', { ...metadata, ...patch })
  return true
}

/**
 * Make `ownerId` the open pad's owner so owner controls update without a reload.
 * Populates `ownerProfile` from the viewer's own profile on self-adoption and clears
 * any previous owner's profile to `null` when a peer takes ownership.
 */
export function adoptOwner(documentId: string, ownerId: string): boolean {
  const { settings, setWorkspaceSetting } = useStore.getState()
  const metadata = settings.metadata
  if (metadata?.documentId !== documentId || metadata.ownerId === ownerId) return false

  const callerId = getCallerUserId()
  const profile = authStore.getState().profile
  const isSelf = callerId === ownerId
  setWorkspaceSetting('metadata', {
    ...metadata,
    ownerId,
    ownerProfile: profile?.id === ownerId ? profile : null,
    ...(isSelf ? { effectiveRole: 'owner' as const, storedGrantRole: null } : {})
  })
  return true
}

/** Update the open pad's slug in place after a rename or suffixed open-draft allocation. */
export function adoptDocumentSlug(documentId: string, nextSlug: string): boolean {
  const normalized = nextSlug.trim()
  if (!normalized) return false
  const { settings, setWorkspaceSetting } = useStore.getState()
  const metadata = settings.metadata
  if (metadata?.documentId !== documentId || metadata.slug === normalized) return false
  setWorkspaceSetting('metadata', { ...metadata, slug: normalized })
  return true
}
