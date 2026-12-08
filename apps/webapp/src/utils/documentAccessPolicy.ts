import { authStore, useStore, type Workspace } from '@stores'

export type DocumentGeneralAccess = 'edit' | 'comment' | 'view' | 'invite'

export type DocumentGrantRole = 'full' | 'edit' | 'comment' | 'view'

export type DocumentEffectiveRole = 'owner' | DocumentGrantRole

/** The metadata fields the owner rule reads. `DocumentMetadata` builds on them. */
export type DocumentOwnerFields = {
  documentId?: string | null
  ownerId?: string | null
}

export type DocumentAccessFields = DocumentOwnerFields & {
  isPrivate?: boolean | null
  readOnly?: boolean | null
  generalAccess?: DocumentGeneralAccess | null
  effectiveRole?: DocumentEffectiveRole | null
  storedGrantRole?: DocumentGrantRole | null
}

const VALID_GENERAL_ACCESS = new Set<DocumentGeneralAccess>(['edit', 'comment', 'view', 'invite'])
const VALID_GRANT_ROLES = new Set<DocumentGrantRole>(['full', 'edit', 'comment', 'view'])
const VALID_EFFECTIVE_ROLES = new Set<DocumentEffectiveRole>([
  'owner',
  'full',
  'edit',
  'comment',
  'view'
])

const ACCESS_ROLE_LABELS: Record<DocumentEffectiveRole, string> = {
  owner: 'Owner',
  full: 'Full access',
  edit: 'Can edit',
  comment: 'Can comment',
  view: 'Can view'
}

const GENERAL_ACCESS_LABELS: Record<DocumentGeneralAccess, string> = {
  invite: 'Invite only',
  view: 'Anyone with the link can view',
  comment: 'Anyone with the link can comment',
  edit: 'Anyone with the link can edit'
}

const GENERAL_ACCESS_SHORT_LABELS = {
  invite: 'Invite only',
  view: 'Can view',
  comment: 'Can comment',
  edit: 'Can edit'
} as const satisfies Record<DocumentGeneralAccess, string>

/**
 * Single client caller identity across auth hydration stages: prefers `profile.id`,
 * falling back to `session.id` before the profile query lands.
 */
export const selectCallerUserId = (
  state: Pick<ReturnType<typeof authStore.getState>, 'profile' | 'session'>
): string | undefined => state?.profile?.id ?? state?.session?.id ?? undefined

export const getCallerUserId = (): string | undefined => selectCallerUserId(authStore.getState())

/**
 * Mirrors `lib/documentAccess.ts` plus one client guard: answers false until `documentId` lands
 * so owner controls never flash before metadata hydrates.
 */
export const isDocumentOwner = (
  metadata: DocumentOwnerFields | undefined | null,
  userId?: string | null
): boolean => metadata?.documentId != null && !!userId && metadata.ownerId === userId

/**
 * Title, description and keywords. An empty ownerId is a persist leftover, so it is open.
 * The PUT 403s everyone else; this keeps the control off screen.
 */
export const canEditDocumentMetadata = (
  metadata: DocumentOwnerFields | undefined | null,
  userId?: string | null
): boolean =>
  metadata?.documentId != null && (!metadata.ownerId || isDocumentOwner(metadata, userId))

export const resolveGeneralAccess = (
  metadata?: Pick<DocumentAccessFields, 'isPrivate' | 'readOnly' | 'generalAccess'> | null
): DocumentGeneralAccess => {
  if (metadata?.generalAccess && VALID_GENERAL_ACCESS.has(metadata.generalAccess)) {
    return metadata.generalAccess
  }
  if (metadata?.isPrivate) return 'invite'
  if (metadata?.readOnly) return 'comment'
  return 'edit'
}

export const canEditDocument = (role: DocumentEffectiveRole): boolean =>
  role === 'owner' || role === 'full' || role === 'edit'

/** Pure role predicate for commenting (`Can view` is the only non-commenting role). */
export const canRoleComment = (role: DocumentEffectiveRole): boolean => role !== 'view'

export const canManageDocumentAccess = (role: DocumentEffectiveRole): boolean =>
  role === 'owner' || role === 'full'

export const formatAccessRoleLabel = (role: DocumentEffectiveRole): string =>
  ACCESS_ROLE_LABELS[role]

export const formatGeneralAccessLabel = (generalAccess: DocumentGeneralAccess): string =>
  GENERAL_ACCESS_LABELS[generalAccess] ?? GENERAL_ACCESS_LABELS.edit

export const formatGeneralAccessShortLabel = <T extends DocumentGeneralAccess>(
  generalAccess: T
): (typeof GENERAL_ACCESS_SHORT_LABELS)[T] => GENERAL_ACCESS_SHORT_LABELS[generalAccess]

/**
 * Duplicate is allowed for any readable document: owners, public/open pads, and
 * granted collaborators on `Invite only` pads (matching `documentDuplicate.service.ts`).
 */
export const canDuplicateDocument = (
  metadata: DocumentAccessFields | undefined | null,
  userId?: string | null
): boolean => {
  if (metadata?.documentId == null) return false
  if (isDocumentOwner(metadata, userId)) return true
  if (resolveGeneralAccess(metadata) !== 'invite') return true
  return Boolean(
    (metadata.storedGrantRole && VALID_GRANT_ROLES.has(metadata.storedGrantRole)) ||
    (metadata.effectiveRole && VALID_EFFECTIVE_ROLES.has(metadata.effectiveRole))
  )
}

/** Resolve the active access role, falling back cleanly when legacy fixtures omit `effectiveRole`. */
export const resolveEffectiveRole = (
  metadata: DocumentAccessFields | undefined | null,
  userId?: string | null,
  authorizedScope?: string | null
): DocumentEffectiveRole => {
  let role: DocumentEffectiveRole
  if (isDocumentOwner(metadata, userId)) {
    role = 'owner'
  } else if (metadata?.effectiveRole && VALID_EFFECTIVE_ROLES.has(metadata.effectiveRole)) {
    role = metadata.effectiveRole
  } else if (metadata?.documentId != null && !metadata.ownerId) {
    role = 'edit'
  } else if (metadata?.generalAccess && VALID_GENERAL_ACCESS.has(metadata.generalAccess)) {
    role = metadata.generalAccess === 'invite' ? 'view' : metadata.generalAccess
  } else if (metadata?.readOnly === true && metadata.ownerId != null) {
    role = 'comment'
  } else {
    role = 'edit'
  }

  // A readonly WS socket cannot push Yjs writes even if metadata is momentarily ahead.
  if (authorizedScope === 'readonly' && canEditDocument(role)) {
    return 'comment'
  }
  return role
}

export function isDocumentAccessReadOnly(
  settings: {
    authorizedScope?: string | null
    metadata?: DocumentAccessFields | null
  },
  userId?: string | null
): boolean {
  return !canEditDocument(resolveEffectiveRole(settings.metadata, userId, settings.authorizedScope))
}

export const selectDocumentEffectiveRole = (
  settings: Workspace,
  userId?: string | null
): DocumentEffectiveRole =>
  resolveEffectiveRole(settings.metadata, userId, settings.authorizedScope)

/**
 * Durable editing lock: content-fork freeze, access removal, mirrored WS
 * `authorizedScope`, or non-editable role (`comment` / `view`).
 */
export const selectDocumentEditingLocked = (settings: Workspace, userId?: string | null): boolean =>
  settings.providerStatus === 'error' ||
  Boolean(settings.accessRemoved) ||
  isDocumentAccessReadOnly(settings, userId)

export const isDocumentEditingLocked = (): boolean =>
  selectDocumentEditingLocked(useStore.getState().settings, getCallerUserId())

/**
 * Whether the desktop pad editor is allowed to return to editable mode (e.g. after a
 * sash drag). Single gate for Axis 1 (durable editing lock) and future Axis 2 (Viewing mode).
 */
export const canDesktopEditorBeEditable = (): boolean => !isDocumentEditingLocked()

/**
 * Whether the current user can post comments or chat messages on the open document.
 * False for `Can view`, during an unrecoverable provider error, or after access removal.
 */
export const selectCanComment = (settings: Workspace, userId?: string | null): boolean => {
  if (settings.providerStatus === 'error' || settings.accessRemoved) return false
  return canRoleComment(selectDocumentEffectiveRole(settings, userId))
}

/** Live workspace comment gate — the sole `canCommentInDocument` across the client. */
export const canCommentInDocument = (): boolean =>
  selectCanComment(useStore.getState().settings, getCallerUserId())

export const selectCanDuplicate = (settings: Workspace, userId?: string | null): boolean =>
  !settings.accessRemoved && canDuplicateDocument(settings.metadata, userId)

/**
 * Subscribe to live `canCommentInDocument()` transitions across workspace and auth stores.
 * Returns a single unsubscribe callback for ProseMirror plugin `view().destroy()`.
 */
export function subscribeCanCommentChange(listener: (canComment: boolean) => void): () => void {
  let last = canCommentInDocument()
  const check = () => {
    const next = canCommentInDocument()
    if (next === last) return
    last = next
    listener(next)
  }

  const unsubWorkspace = useStore.subscribe(check)
  const unsubAuth = typeof authStore?.subscribe === 'function' ? authStore.subscribe(check) : null

  return () => {
    unsubWorkspace()
    unsubAuth?.()
  }
}
