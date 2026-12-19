import { authStore, useStore, type Workspace } from '@stores'

import {
  canCommentInDocument,
  canDuplicateDocument,
  canEditDocument,
  canEditDocumentMetadata,
  canManageDocumentAccess,
  canRoleComment,
  type DocumentEffectiveRole,
  formatAccessRoleLabel,
  formatGeneralAccessLabel,
  getCallerUserId,
  isDocumentOwner,
  isViewerExportBlocked,
  resolveEffectiveRole,
  resolveGeneralAccess,
  selectCallerUserId,
  selectCanComment,
  selectCanDuplicate,
  selectDocumentEditingLocked,
  selectExportBlocked,
  subscribeCanCommentChange
} from './documentAccessPolicy'

const ME = 'user-me'
const OTHER = 'user-other'
type AuthState = ReturnType<typeof authStore.getState>
const fakeProfile = (id: string) => ({ id }) as NonNullable<AuthState['profile']>
const fakeSession = (id: string) => ({ id }) as NonNullable<AuthState['session']>

const lockFor = (
  metadata: Workspace['metadata'],
  userId?: string,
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
    userId
  )

const canCommentFor = (
  overrides: Partial<
    Pick<Workspace, 'metadata' | 'providerStatus' | 'authorizedScope' | 'accessRemoved'>
  >,
  userId?: string
) =>
  selectCanComment(
    {
      metadata: { documentId: 'd', ownerId: ME, readOnly: false },
      providerStatus: 'saved',
      authorizedScope: null,
      accessRemoved: false,
      ...overrides
    } as Workspace,
    userId
  )

describe('pre-sync: the store seeds metadata without a documentId', () => {
  // A yes here flashed an editable title or owner controls on a pad the reader cannot change.
  it('answers no owner, no retitle, and no duplicate before documentId lands', () => {
    expect(isDocumentOwner({ ownerId: ME }, ME)).toBe(false)
    expect(canEditDocumentMetadata({}, ME)).toBe(false)
    expect(canEditDocumentMetadata({ ownerId: null }, undefined)).toBe(false)
    expect(canDuplicateDocument({ ownerId: ME }, ME)).toBe(false)
  })
})

describe('caller identity resolution', () => {
  const initialAuth = authStore.getState()

  afterEach(() => {
    authStore.setState(initialAuth)
  })

  it('prefers profile.id and falls back to session.id before profile finishes loading', () => {
    expect(selectCallerUserId({ profile: null, session: null })).toBeUndefined()
    expect(selectCallerUserId({ profile: null, session: fakeSession(ME) })).toBe(ME)
    expect(selectCallerUserId({ profile: fakeProfile(OTHER), session: fakeSession(ME) })).toBe(
      OTHER
    )

    authStore.setState({ profile: null, session: fakeSession(ME) })
    expect(getCallerUserId()).toBe(ME)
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

describe('canDuplicateDocument and selectCanDuplicate', () => {
  it('allows owner, public/open pads, and granted Invite only collaborators, while blocking ungranted Invite only and removed access', () => {
    // Public and open pads
    expect(canDuplicateDocument({ documentId: 'd', ownerId: null, generalAccess: 'edit' })).toBe(
      true
    )
    expect(
      canDuplicateDocument({ documentId: 'd', ownerId: ME, generalAccess: 'view' }, OTHER)
    ).toBe(true)

    // Owner on Invite only
    expect(
      canDuplicateDocument({ documentId: 'd', ownerId: ME, generalAccess: 'invite' }, ME)
    ).toBe(true)

    // Granted collaborators on Invite only: Full access and Can edit can copy; Can comment and Can view cannot (#832)
    for (const role of ['full', 'edit'] as const) {
      expect(
        canDuplicateDocument(
          {
            documentId: 'd',
            ownerId: ME,
            generalAccess: 'invite',
            storedGrantRole: role,
            effectiveRole: role,
            disableViewerExport: true,
            allowVisitorCopy: false
          },
          OTHER
        )
      ).toBe(true)
    }
    for (const role of ['comment', 'view'] as const) {
      expect(
        canDuplicateDocument(
          {
            documentId: 'd',
            ownerId: ME,
            generalAccess: 'invite',
            storedGrantRole: role,
            effectiveRole: role
          },
          OTHER
        )
      ).toBe(false)
    }

    // Public read-only/comment docs obey allowVisitorCopy and disableViewerExport for view/comment/visitors,
    // while Owner, Full access, and elevated Can edit grantees are never blocked.
    expect(
      canDuplicateDocument(
        {
          documentId: 'd',
          ownerId: ME,
          generalAccess: 'view',
          effectiveRole: 'view',
          allowVisitorCopy: false
        },
        OTHER
      )
    ).toBe(false)
    expect(
      canDuplicateDocument(
        {
          documentId: 'd',
          ownerId: ME,
          generalAccess: 'comment',
          effectiveRole: 'comment',
          disableViewerExport: true,
          allowVisitorCopy: true
        },
        OTHER
      )
    ).toBe(false)
    expect(
      canDuplicateDocument(
        {
          documentId: 'd',
          ownerId: ME,
          generalAccess: 'view',
          storedGrantRole: 'edit',
          effectiveRole: 'edit',
          disableViewerExport: true,
          allowVisitorCopy: false
        },
        OTHER
      )
    ).toBe(true)
    expect(
      canDuplicateDocument(
        {
          documentId: 'd',
          ownerId: ME,
          generalAccess: 'view',
          disableViewerExport: true,
          allowVisitorCopy: false
        },
        ME
      )
    ).toBe(true)

    // Non-owner on Invite only without any grant or effective role
    expect(
      canDuplicateDocument({ documentId: 'd', ownerId: ME, generalAccess: 'invite' }, OTHER)
    ).toBe(false)
    expect(canDuplicateDocument({ documentId: 'd', ownerId: ME, isPrivate: true }, OTHER)).toBe(
      false
    )

    // Removed access always blocks duplicate
    expect(
      selectCanDuplicate(
        {
          metadata: {
            documentId: 'd',
            ownerId: ME,
            generalAccess: 'invite',
            storedGrantRole: 'edit',
            effectiveRole: 'edit'
          },
          providerStatus: 'saved',
          authorizedScope: null,
          accessRemoved: true
        } as Workspace,
        OTHER
      )
    ).toBe(false)
  })
})

describe('isViewerExportBlocked and selectExportBlocked (#832)', () => {
  it('blocks only Can view and Can comment when disableViewerExport is enabled on owned docs', () => {
    const blockedMeta = {
      documentId: 'd',
      ownerId: ME,
      generalAccess: 'view' as const,
      disableViewerExport: true
    }

    expect(isViewerExportBlocked({ ...blockedMeta, effectiveRole: 'owner' }, ME)).toBe(false)
    expect(isViewerExportBlocked({ ...blockedMeta, effectiveRole: 'full' }, OTHER)).toBe(false)
    // Elevated Can edit grant on a public Can view doc is never blocked.
    expect(
      isViewerExportBlocked(
        { ...blockedMeta, storedGrantRole: 'edit', effectiveRole: 'edit' },
        OTHER
      )
    ).toBe(false)
    expect(isViewerExportBlocked({ ...blockedMeta, effectiveRole: 'comment' }, OTHER)).toBe(true)
    expect(isViewerExportBlocked({ ...blockedMeta, effectiveRole: 'view' }, OTHER)).toBe(true)
    expect(isViewerExportBlocked(blockedMeta, undefined)).toBe(true)
    expect(isViewerExportBlocked({ ...blockedMeta, disableViewerExport: false }, OTHER)).toBe(false)
    expect(isViewerExportBlocked({ ...blockedMeta, ownerId: null }, OTHER)).toBe(false)

    expect(
      selectExportBlocked(
        {
          metadata: { ...blockedMeta, effectiveRole: 'owner' } as Workspace['metadata'],
          accessRemoved: true
        },
        ME
      )
    ).toBe(true)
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

  it('blocks commenting when user is banned from chat', () => {
    const editableMeta = { documentId: 'd', ownerId: ME, effectiveRole: 'edit' as const }
    expect(
      selectCanComment(
        {
          metadata: editableMeta as Workspace['metadata'],
          providerStatus: 'saved',
          authorizedScope: null,
          accessRemoved: false,
          workspaceJoin: 'banned'
        } as Workspace,
        OTHER
      )
    ).toBe(false)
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
      expect(canRoleComment(row.role)).toBe(row.canComment)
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
    expect(formatGeneralAccessLabel('invite')).toBe('Invite only')
    expect(formatGeneralAccessLabel('view')).toBe('Anyone with the link can view')
    expect(formatGeneralAccessLabel('comment')).toBe('Anyone with the link can comment')
    expect(formatGeneralAccessLabel('edit')).toBe('Anyone with the link can edit')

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

describe('subscribeCanCommentChange', () => {
  const initialAuth = authStore.getState()
  const initialWorkspace = useStore.getState().settings

  afterEach(() => {
    authStore.setState(initialAuth)
    useStore.setState({ settings: initialWorkspace })
  })

  it('notifies on workspace and auth transitions and stops completely after unsubscribe', () => {
    authStore.setState({ profile: null, session: null })
    useStore.getState().setWorkspaceSettings({
      metadata: {
        documentId: 'doc-sub',
        ownerId: ME,
        generalAccess: 'view',
        effectiveRole: 'view',
        isPrivate: false,
        readOnly: true
      } as Workspace['metadata'],
      providerStatus: 'saved',
      authorizedScope: 'readonly',
      accessRemoved: false
    })
    expect(canCommentInDocument()).toBe(false)

    const seen: boolean[] = []
    const unsubscribe = subscribeCanCommentChange((next) => seen.push(next))

    // Auth arrival upgrades caller to owner -> canComment flips true.
    authStore.setState({ profile: null, session: fakeSession(ME) })
    expect(seen).toEqual([true])

    // Provider error flips canComment back to false.
    useStore.getState().setWorkspaceSetting('providerStatus', 'error')
    expect(seen).toEqual([true, false])

    // Unsubscribe detaches both store listeners cleanly.
    unsubscribe()
    useStore.getState().setWorkspaceSetting('providerStatus', 'saved')
    authStore.setState({ profile: null, session: null })
    expect(seen).toEqual([true, false])
  })
})
