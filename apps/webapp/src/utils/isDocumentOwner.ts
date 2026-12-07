/** Compatibility re-export for unowned callers; canonical home is `@utils/documentAccessPolicy`. */
export {
  canDuplicateDocument,
  canEditDocument,
  canEditDocumentMetadata,
  canManageDocumentAccess,
  canRoleComment,
  type DocumentAccessFields,
  type DocumentEffectiveRole,
  type DocumentGeneralAccess,
  type DocumentGrantRole,
  type DocumentOwnerFields,
  formatAccessRoleLabel,
  isDocumentAccessReadOnly,
  isDocumentOwner,
  resolveEffectiveRole,
  resolveGeneralAccess
} from './documentAccessPolicy'
