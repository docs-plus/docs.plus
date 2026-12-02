import type { FaceSource } from '@utils/avatarFace'
import { type DocumentOwnerFields, isDocumentOwner } from '@utils/isDocumentOwner'

type DocumentSettingsRowsArgs = {
  userId?: string
  isAuthServiceAvailable?: boolean
  metadata: DocumentOwnerFields & {
    isPrivate?: boolean
    readOnly?: boolean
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
  const isPrivate = Boolean(metadata.isPrivate)
  const readOnly = Boolean(metadata.readOnly)
  const isOwner = isDocumentOwner(metadata, userId)
  // Hide Follow when nobody else can edit. The owner of a private or read-only pad is
  // that case. A visitor still follows, because the owner can edit.
  const showFollow =
    Boolean(isAuthServiceAvailable && userId) && (!isOwner || (!isPrivate && !readOnly))
  // A signed-out visitor of a public pad gets one quiet row that leads to sign-in.
  const showVisitorFollow = Boolean(isAuthServiceAvailable && !userId && !isPrivate)
  return {
    isPrivate,
    readOnly,
    canManageAccess: isOwner && Boolean(isAuthServiceAvailable),
    showFollow,
    showVisitorFollow,
    identity: isAuthServiceAvailable ? metadata.ownerProfile : undefined
  }
}

export type DocumentSettingsRows = ReturnType<typeof documentSettingsRows>
