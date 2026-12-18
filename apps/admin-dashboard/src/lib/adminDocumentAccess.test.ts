import { describe, expect, it } from 'bun:test'

import {
  type AdminPadAccessTarget,
  projectAdminFlagDialog,
  projectAdminPadAccess
} from './adminDocumentAccess'

const baseListRow = {
  id: 42,
  docId: 'team-roadmap',
  title: 'Team Roadmap',
  isPrivate: false,
  readOnly: false,
  deletedAt: null as string | null,
  ownerId: 'user-1' as string | null
}

const baseDetail = {
  id: 42,
  slug: 'team-roadmap',
  title: 'Team Roadmap',
  isPrivate: false,
  readOnly: false,
  deletedAt: null as string | null,
  owner: { id: 'user-1' as string | null } as { id: string | null } | null
}

describe('projectAdminPadAccess', () => {
  it('produces identical projections for Document list rows and DocumentDetail records', () => {
    expect(projectAdminPadAccess(baseListRow)).toEqual(projectAdminPadAccess(baseDetail))
  })

  it('allows both locking actions on a live owned public editable pad', () => {
    const result = projectAdminPadAccess(baseListRow)

    expect(result).toEqual({
      target: {
        id: 42,
        slug: 'team-roadmap',
        title: 'Team Roadmap',
        isPrivate: false,
        readOnly: false
      },
      labelTitle: 'Team Roadmap',
      isTrashed: false,
      privateAction: { disabled: false, label: 'Set invite only' },
      readOnlyAction: { disabled: false, label: 'Set read-only' },
      lockRefusalHint: null
    })
  })

  it('disables readOnly when pad is already invite-only (ADR-0003)', () => {
    const result = projectAdminPadAccess({
      ...baseDetail,
      isPrivate: true,
      readOnly: false
    })

    expect(result.privateAction).toEqual({ disabled: false, label: 'Make public' })
    expect(result.readOnlyAction).toEqual({ disabled: true, label: 'Set read-only' })
    expect(result.lockRefusalHint).toBeNull()
  })

  it('blocks locking an ownerless pad but still permits unlocking legacy flags (ADR-0004)', () => {
    const unlockedOwnerless = projectAdminPadAccess({
      ...baseListRow,
      ownerId: null
    })
    expect(unlockedOwnerless.privateAction.disabled).toBe(true)
    expect(unlockedOwnerless.readOnlyAction.disabled).toBe(true)
    expect(unlockedOwnerless.lockRefusalHint).toBe('Assign an owner before locking.')

    const legacyPrivateOwnerless = projectAdminPadAccess({
      ...baseDetail,
      owner: { id: null },
      isPrivate: true,
      readOnly: false
    })
    expect(legacyPrivateOwnerless.privateAction).toEqual({ disabled: false, label: 'Make public' })
    expect(legacyPrivateOwnerless.readOnlyAction.disabled).toBe(true)
    expect(legacyPrivateOwnerless.lockRefusalHint).toBe('Assign an owner before locking.')

    const legacyReadOnlyOwnerless = projectAdminPadAccess({
      ...baseDetail,
      owner: null,
      isPrivate: false,
      readOnly: true
    })
    expect(legacyReadOnlyOwnerless.privateAction.disabled).toBe(true)
    expect(legacyReadOnlyOwnerless.readOnlyAction).toEqual({
      disabled: false,
      label: 'Allow editing'
    })
  })

  it('blocks all access transitions on trashed pads even when owned and already locked', () => {
    const result = projectAdminPadAccess({
      ...baseListRow,
      isPrivate: true,
      readOnly: true,
      deletedAt: '2026-12-01T00:00:00Z'
    })

    expect(result.isTrashed).toBe(true)
    expect(result.privateAction.disabled).toBe(true)
    expect(result.readOnlyAction.disabled).toBe(true)
    expect(result.lockRefusalHint).toBe('Trashed pads cannot change access.')
  })

  it('falls back labelTitle to slug when title is null', () => {
    const result = projectAdminPadAccess({
      ...baseListRow,
      title: null
    })
    expect(result.labelTitle).toBe('team-roadmap')
  })
})

describe('projectAdminFlagDialog', () => {
  const target: AdminPadAccessTarget = {
    id: 42,
    slug: 'team-roadmap',
    title: 'Team Roadmap',
    isPrivate: false,
    readOnly: false
  }

  it('warns that read-only will be cleared when enabling invite-only (ADR-0003)', () => {
    expect(projectAdminFlagDialog(target, 'isPrivate')).toEqual({
      title: 'Set pad to invite only',
      description:
        'Only invited members and the owner can open "Team Roadmap". Read-only will also be cleared.'
    })
  })

  it('returns public/read-only transition copy without clearing notice on other toggles', () => {
    expect(projectAdminFlagDialog({ ...target, isPrivate: true }, 'isPrivate')).toEqual({
      title: 'Make pad public',
      description: 'Updates access on "Team Roadmap" without changing updatedAt.'
    })

    expect(projectAdminFlagDialog(target, 'readOnly')).toEqual({
      title: 'Set pad to read-only',
      description: 'Updates access on "Team Roadmap" without changing updatedAt.'
    })

    expect(projectAdminFlagDialog({ ...target, readOnly: true, title: null }, 'readOnly')).toEqual({
      title: 'Allow editing on pad',
      description: 'Updates access on "team-roadmap" without changing updatedAt.'
    })
  })
})
