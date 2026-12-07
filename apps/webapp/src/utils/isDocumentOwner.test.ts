import { selectCanComment, selectDocumentEditingLocked } from '@hooks/isDocumentEditingLocked'
import type { Workspace } from '@stores'

import {
  canCommentInDocument,
  canEditDocument,
  canEditDocumentMetadata,
  canManageDocumentAccess,
  type DocumentEffectiveRole,
  formatAccessRoleLabel,
  isDocumentOwner,
  resolveEffectiveRole,
  resolveGeneralAccess
} from './isDocumentOwner'

const ME = 'user-me'
const OTHER = 'user-other'

const lockFor = (
  metadata: Workspace['metadata'],
  profileId?: string,
  overrides?: Partial<Pick<Workspace, 'providerStatus' | 'authorizedScope' | 'accessRemoved'>>
) =>
  selectDocumentEditingLocked(
    {
      metadata,
      providerStatus: 'saved',
      authorizedScope: null,
      accessRemoved: false,
      ...overrides
    } as Workspace,
    profileId
  )

const canCommentFor = (
  overrides: Partial<
    Pick<Workspace, 'metadata' | 'providerStatus' | 'authorizedScope' | 'accessRemoved'>
  >,
  profileId?: string
) =>
  selectCanComment(
    {
      metadata: { documentId: 'd', ownerId: ME, readOnly: false },
      providerStatus: 'saved',
      authorizedScope: null,
      accessRemoved: false,
      ...overrides
    } as Workspace,
    profileId
  )

describe('pre-sync: the store seeds metadata without a documentId', () => {
  // A yes here flashed an editable title or owner controls on a pad the reader cannot change.
  it('answers no owner and no retitle, even when ownerId matches', () => {
    expect(isDocumentOwner({ ownerId: ME }, ME)).toBe(false)
    expect(canEditDocumentMetadata({}, ME)).toBe(false)
    expect(canEditDocumentMetadata({ ownerId: null }, undefined)).toBe(false)
  })
})

describe('after documentId lands', () => {
  it('lets anyone retitle an open document, and treats an empty ownerId as open', () => {
    for (const ownerId of [null, undefined, '']) {
      expect(canEditDocumentMetadata({ documentId: 'd', ownerId }, undefined)).toBe(true)
      expect(isDocumentOwner({ documentId: 'd', ownerId }, ME)).toBe(false)
    }
  })

  it('keeps an owned document to its owner', () => {
    expect(isDocumentOwner({ documentId: 'd', ownerId: ME }, ME)).toBe(true)
    expect(canEditDocumentMetadata({ documentId: 'd', ownerId: ME }, ME)).toBe(true)
    expect(isDocumentOwner({ documentId: 'd', ownerId: ME }, OTHER)).toBe(false)
    expect(canEditDocumentMetadata({ documentId: 'd', ownerId: ME }, OTHER)).toBe(false)
    expect(canEditDocumentMetadata({ documentId: 'd', ownerId: ME }, undefined)).toBe(false)
  })
})

describe('Read-only editing lock', () => {
  it('locks a non-owner and a visitor, never the owner', () => {
    const meta = { documentId: 'd', ownerId: ME, readOnly: true }
    expect(lockFor(meta, ME)).toBe(false)
    expect(lockFor(meta, OTHER)).toBe(true)
    expect(lockFor(meta, undefined)).toBe(true)
  })

  it('does not lock an ownerless pad', () => {
    expect(lockFor({ documentId: 'd', ownerId: null, readOnly: true }, ME)).toBe(false)
  })
})

describe('selectCanComment', () => {
  it('stays enabled on read-only pads and readonly scopes', () => {
    const readOnlyMeta = { documentId: 'd', ownerId: ME, readOnly: true }
    expect(canCommentFor({ metadata: readOnlyMeta })).toBe(true)
    expect(canCommentFor({ metadata: readOnlyMeta, authorizedScope: 'readonly' })).toBe(true)
  })

  it('blocks commenting during a provider error freeze', () => {
    expect(canCommentFor({ providerStatus: 'error' })).toBe(false)
  })

  it('blocks commenting and locks editing when access is removed', () => {
    const editableMeta = { documentId: 'd', ownerId: ME, effectiveRole: 'edit' as const }
    expect(canCommentFor({ metadata: editableMeta, accessRemoved: true }, OTHER)).toBe(false)
    expect(lockFor(editableMeta as Workspace['metadata'], OTHER, { accessRemoved: true })).toBe(
      true
    )
  })
})

describe('four-tier document access roles', () => {
  const matrix: Array<{
    role: DocumentEffectiveRole
    canEdit: boolean
    canComment: boolean
    canManage: boolean
    label: string
  }> = [
    { role: 'owner', canEdit: true, canComment: true, canManage: true, label: 'Owner' },
    { role: 'full', canEdit: true, canComment: true, canManage: true, label: 'Full access' },
    { role: 'edit', canEdit: true, canComment: true, canManage: false, label: 'Can edit' },
    { role: 'comment', canEdit: false, canComment: true, canManage: false, label: 'Can comment' },
    { role: 'view', canEdit: false, canComment: false, canManage: false, label: 'Can view' }
  ]

  it('evaluates role capabilities, labels, editing lock, and comment gates across every tier', () => {
    for (const row of matrix) {
      expect(canEditDocument(row.role)).toBe(row.canEdit)
      expect(canCommentInDocument(row.role)).toBe(row.canComment)
      expect(canManageDocumentAccess(row.role)).toBe(row.canManage)
      expect(formatAccessRoleLabel(row.role)).toBe(row.label)

      const userId = row.role === 'owner' ? ME : OTHER
      const metadata = {
        documentId: 'doc-1',
        ownerId: ME,
        effectiveRole: row.role
      } as Workspace['metadata']

      expect(resolveEffectiveRole(metadata, userId)).toBe(row.role)
      expect(lockFor(metadata, userId)).toBe(!row.canEdit)
      expect(canCommentFor({ metadata }, userId)).toBe(row.canComment)
    }
  })

  it('derives generalAccess and effectiveRole cleanly when legacy metadata omits the new fields', () => {
    expect(resolveGeneralAccess({ isPrivate: true, readOnly: false })).toBe('invite')
    expect(resolveGeneralAccess({ isPrivate: false, readOnly: true })).toBe('comment')
    expect(resolveGeneralAccess({ isPrivate: false, readOnly: false })).toBe('edit')
    expect(resolveGeneralAccess({ isPrivate: false, readOnly: true, generalAccess: 'view' })).toBe(
      'view'
    )

    expect(resolveEffectiveRole({ documentId: 'd', ownerId: ME, readOnly: true }, ME)).toBe('owner')
    expect(resolveEffectiveRole({ documentId: 'd', ownerId: ME, readOnly: true }, OTHER)).toBe(
      'comment'
    )
    expect(resolveEffectiveRole({ documentId: 'd', ownerId: ME, readOnly: false }, OTHER)).toBe(
      'edit'
    )
    expect(resolveEffectiveRole({ documentId: 'd', ownerId: null, readOnly: true }, OTHER)).toBe(
      'edit'
    )
    expect(
      resolveEffectiveRole({ documentId: 'd', ownerId: ME, generalAccess: 'view' }, undefined)
    ).toBe('view')
    expect(resolveEffectiveRole({ documentId: 'd', ownerId: ME, generalAccess: 'view' }, ME)).toBe(
      'owner'
    )
  })

  it('downgrades editable roles to comment on a readonly socket while preserving Can view', () => {
    const editableMeta = {
      documentId: 'd',
      ownerId: ME,
      effectiveRole: 'edit' as const
    } as Workspace['metadata']
    const viewMeta = {
      documentId: 'd',
      ownerId: ME,
      effectiveRole: 'view' as const
    } as Workspace['metadata']

    expect(resolveEffectiveRole(editableMeta, OTHER, 'readonly')).toBe('comment')
    expect(lockFor(editableMeta, OTHER, { authorizedScope: 'readonly' })).toBe(true)
    expect(canCommentFor({ metadata: editableMeta, authorizedScope: 'readonly' }, OTHER)).toBe(true)

    expect(resolveEffectiveRole(viewMeta, OTHER, 'readonly')).toBe('view')
    expect(lockFor(viewMeta, OTHER, { authorizedScope: 'readonly' })).toBe(true)
    expect(canCommentFor({ metadata: viewMeta, authorizedScope: 'readonly' }, OTHER)).toBe(false)
  })
})
