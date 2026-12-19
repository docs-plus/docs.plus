import { projectDocumentRow } from './documentRowState'

describe('projectDocumentRow canDuplicate (#832)', () => {
  const base = {
    title: 'Roadmap',
    slug: 'roadmap',
    isFavorite: false,
    isPrivate: false,
    readOnly: false
  }

  it('always allows Duplicate for owners, Full access, Can edit, and public edit docs', () => {
    expect(
      projectDocumentRow({
        ...base,
        isOwner: true,
        generalAccess: 'invite',
        isPrivate: true,
        disableViewerExport: true,
        allowVisitorCopy: false
      }).canDuplicate
    ).toBe(true)

    for (const myRole of ['full', 'edit'] as const) {
      expect(
        projectDocumentRow({
          ...base,
          isOwner: false,
          generalAccess: 'invite',
          isPrivate: true,
          myRole,
          disableViewerExport: true,
          allowVisitorCopy: false
        }).canDuplicate
      ).toBe(true)
    }

    expect(
      projectDocumentRow({
        ...base,
        isOwner: false,
        generalAccess: 'edit',
        myRole: 'view',
        disableViewerExport: true,
        allowVisitorCopy: false
      }).canDuplicate
    ).toBe(true)
  })

  it('gates Duplicate on allowVisitorCopy and disableViewerExport for Can view and Can comment', () => {
    expect(
      projectDocumentRow({
        ...base,
        isOwner: false,
        generalAccess: 'view',
        myRole: 'view',
        allowVisitorCopy: true,
        disableViewerExport: false
      }).canDuplicate
    ).toBe(true)

    expect(
      projectDocumentRow({
        ...base,
        isOwner: false,
        generalAccess: 'view',
        myRole: 'view',
        allowVisitorCopy: false,
        disableViewerExport: false
      }).canDuplicate
    ).toBe(false)

    expect(
      projectDocumentRow({
        ...base,
        isOwner: false,
        generalAccess: 'comment',
        myRole: 'comment',
        allowVisitorCopy: true,
        disableViewerExport: true
      }).canDuplicate
    ).toBe(false)

    expect(
      projectDocumentRow({
        ...base,
        isOwner: false,
        generalAccess: 'invite',
        isPrivate: true,
        myRole: 'view'
      }).canDuplicate
    ).toBe(false)
  })
})
