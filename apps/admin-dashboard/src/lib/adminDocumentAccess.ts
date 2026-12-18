export type AdminPadAccessField = 'isPrivate' | 'readOnly'

export interface AdminPadAccessTarget {
  id: number
  slug: string
  title: string | null
  isPrivate: boolean
  readOnly: boolean
}

export type AdminPadAccessInput =
  | {
      id: number
      docId: string
      title: string | null
      isPrivate: boolean
      readOnly: boolean
      deletedAt: string | null
      ownerId: string | null
    }
  | {
      id: number
      slug: string
      title: string | null
      isPrivate: boolean
      readOnly: boolean
      deletedAt: string | null
      owner: { id: string | null } | null
    }

export interface AdminPadAccessAction {
  disabled: boolean
  label: string
}

export interface AdminPadAccessProjection {
  target: AdminPadAccessTarget
  labelTitle: string
  isTrashed: boolean
  privateAction: AdminPadAccessAction
  readOnlyAction: AdminPadAccessAction
  lockRefusalHint: string | null
}

export interface AdminFlagDialogProjection {
  title: string
  description: string
}

/**
 * Projects admin pad access controls from either a list row (`Document`) or detail
 * record (`DocumentDetail`), keeping ADR-0003/0004 lockstep rules in one place.
 */
export function projectAdminPadAccess(pad: AdminPadAccessInput): AdminPadAccessProjection {
  const slug = 'slug' in pad ? pad.slug : pad.docId
  const ownerId = 'owner' in pad ? (pad.owner?.id ?? null) : pad.ownerId
  const isTrashed = Boolean(pad.deletedAt)
  const isOwnerless = !ownerId
  const labelTitle = pad.title || slug

  const lockRefusalHint = isTrashed
    ? 'Trashed pads cannot change access.'
    : isOwnerless
      ? 'Assign an owner before locking.'
      : null

  return {
    target: {
      id: pad.id,
      slug,
      title: pad.title,
      isPrivate: pad.isPrivate,
      readOnly: pad.readOnly
    },
    labelTitle,
    isTrashed,
    privateAction: {
      disabled: isTrashed || (!pad.isPrivate && isOwnerless),
      label: pad.isPrivate ? 'Make public' : 'Set invite only'
    },
    readOnlyAction: {
      disabled: isTrashed || pad.isPrivate || (!pad.readOnly && isOwnerless),
      label: pad.readOnly ? 'Allow editing' : 'Set read-only'
    },
    lockRefusalHint
  }
}

export function projectAdminFlagDialog(
  target: AdminPadAccessTarget,
  field: AdminPadAccessField
): AdminFlagDialogProjection {
  const label = target.title || target.slug

  if (field === 'isPrivate') {
    if (target.isPrivate) {
      return {
        title: 'Make pad public',
        description: `Updates access on "${label}" without changing updatedAt.`
      }
    }

    return {
      title: 'Set pad to invite only',
      description: `Only invited members and the owner can open "${label}". Read-only will also be cleared.`
    }
  }

  return {
    title: target.readOnly ? 'Allow editing on pad' : 'Set pad to read-only',
    description: `Updates access on "${label}" without changing updatedAt.`
  }
}
