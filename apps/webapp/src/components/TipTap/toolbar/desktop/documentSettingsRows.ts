import type { FaceSource } from '@utils/avatarFace'
import {
  type DocumentGeneralAccess,
  type DocumentOwnerFields,
  resolveGeneralAccess
} from '@utils/documentAccessPolicy'

type DocumentSettingsRowsArgs = {
  userId?: string
  isAuthServiceAvailable?: boolean
  metadata: DocumentOwnerFields & {
    isPrivate?: boolean
    readOnly?: boolean
    generalAccess?: DocumentGeneralAccess | null
    ownerProfile?: (FaceSource & { default_avatar_url?: string | null }) | null
  }
}

/** The visitor's follow intent survives sign-in as this query param; `usePadSession` consumes it. */
export const FOLLOW_INTENT_PARAM = 'follow'

/** `pathname + search + hash` with `?follow=1` added. Other query params and the hash stay. */
export function followIntentReturnTo(location: Pick<Location, 'pathname' | 'search' | 'hash'>) {
  const params = new URLSearchParams(location.search)
  params.set(FOLLOW_INTENT_PARAM, '1')
  return `${location.pathname}?${params.toString()}${location.hash}`
}

/** Which soft-well rows the panel shows. Its chunk loader reads the same answer. */
export function documentSettingsRows({
  userId,
  isAuthServiceAvailable,
  metadata
}: DocumentSettingsRowsArgs) {
  const generalAccess = resolveGeneralAccess(metadata)
  const isOpenDocument = metadata.documentId != null && !metadata.ownerId
  // Collaborators can hold edit grants on Invite only, Can view, and Can comment documents,
  // so Follow stays available to every signed-in member including the owner.
  const showFollow = Boolean(isAuthServiceAvailable && userId)
  // A signed-out visitor of a public pad gets one quiet row that leads to sign-in.
  const showVisitorFollow = Boolean(isAuthServiceAvailable && !userId && generalAccess !== 'invite')
  return {
    generalAccess,
    isOpenDocument,
    showFollow,
    showVisitorFollow,
    identity: isAuthServiceAvailable ? metadata.ownerProfile : undefined
  }
}

export type DocumentSettingsRows = ReturnType<typeof documentSettingsRows>
