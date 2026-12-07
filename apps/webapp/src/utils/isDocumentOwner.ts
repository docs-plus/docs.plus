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

/**
 * The server's strict owner rule (`lib/ownerAccess.ts`), plus one client rule. The store
 * seeds metadata without a documentId and fills it after the fetch, so no answer here
 * says yes before documentId lands. Otherwise owner or open controls flash on a stranger.
 */
export const isDocumentOwner = (
  metadata: DocumentOwnerFields | undefined | null,
  profileId?: string | null
): boolean => metadata?.documentId != null && !!profileId && metadata.ownerId === profileId

/** Title, description and keywords. An empty ownerId is a persist leftover, so it is open.
 *  The PUT 403s everyone else; this keeps the control off screen. */
export const canEditDocumentMetadata = (
  metadata: DocumentOwnerFields | undefined | null,
  profileId?: string | null
): boolean =>
  metadata?.documentId != null && (!metadata.ownerId || isDocumentOwner(metadata, profileId))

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

export const canCommentInDocument = (role: DocumentEffectiveRole): boolean => role !== 'view'

export const canManageDocumentAccess = (role: DocumentEffectiveRole): boolean =>
  role === 'owner' || role === 'full'

export const formatAccessRoleLabel = (role: DocumentEffectiveRole): string =>
  ACCESS_ROLE_LABELS[role]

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
  profileId?: string | null
): boolean {
  return !canEditDocument(
    resolveEffectiveRole(settings.metadata, profileId, settings.authorizedScope)
  )
}
