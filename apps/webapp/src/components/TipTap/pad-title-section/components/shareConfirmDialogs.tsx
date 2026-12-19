import Button from '@components/ui/Button'
import { DialogActions, ModalBody, ModalDescription, ModalHeading } from '@components/ui/Dialog'
import { openConfirmDialog } from '@components/ui/dialogs/ConfirmDialog'
import Select from '@components/ui/Select'
import { useStore } from '@stores'
import { resolveDisplayName } from '@utils/avatarFace'
import type { DocumentGeneralAccess } from '@utils/documentAccessPolicy'
import { createElement, useState } from 'react'

import type {
  RecentEditorChoice,
  RecentSwitchGroups,
  RecentVisitorChoice,
  SwitchInviteOnlyKeepEntry
} from '../types'
import {
  buildSwitchInviteOnlyKeepList,
  RECENT_EDITOR_OPTIONS,
  RECENT_VISITOR_OPTIONS
} from '../utils/shareConfig'
import { ShareRadioGroup } from './ShareRadioGroup'

const MAKE_PUBLIC_BODY: Record<Exclude<DocumentGeneralAccess, 'invite'>, string> = {
  view: 'Anyone with the link will be able to view this document.',
  comment: 'Anyone with the link will be able to view and comment on this document.',
  edit: 'Anyone with the link will be able to edit this document.'
}

/** Confirms widening an Invite only document to a public link level (GlobalDialog -> overlayRegistry). */
export function openMakePublicConfirm(args: {
  target: Exclude<DocumentGeneralAccess, 'invite'>
  onConfirm: () => Promise<unknown> | void
}): void {
  openConfirmDialog({
    title: 'Make public?',
    body: MAKE_PUBLIC_BODY[args.target],
    confirmLabel: 'Make public',
    tone: 'default',
    waitForConfirm: true,
    onConfirm: args.onConfirm
  })
}

/** Confirms revoking another collaborator's grant (`alertdialog`, registered with overlayRegistry). */
export function openRemoveAccessConfirm(args: {
  personName: string
  generalAccess: DocumentGeneralAccess
  onConfirm: () => Promise<unknown> | void
}): void {
  const isInviteOnly = args.generalAccess === 'invite'
  openConfirmDialog({
    title: 'Remove access?',
    body: (
      <>
        Remove <bdi>{args.personName}</bdi> from this document?{' '}
        {isInviteOnly
          ? 'They will lose access immediately.'
          : 'They will fall back to General access.'}
      </>
    ),
    confirmLabel: 'Remove access',
    tone: 'danger',
    waitForConfirm: true,
    onConfirm: args.onConfirm
  })
}

function summarizeNames(
  people: readonly { profile: Parameters<typeof resolveDisplayName>[0] }[]
): string {
  const names = people.map((p) => resolveDisplayName(p.profile) ?? 'Unknown')
  if (names.length <= 2) return names.join(', ')
  const rest = names.length - 2
  return `${names[0]}, ${names[1]}, and ${rest} more`
}

interface SwitchToInviteOnlyFieldsProps {
  groups: RecentSwitchGroups
  editorChoice: RecentEditorChoice
  visitorChoice: RecentVisitorChoice
  onEditorChoiceChange: (value: RecentEditorChoice) => void
  onVisitorChoiceChange: (value: RecentVisitorChoice) => void
  variant: 'dialog' | 'sheet'
  disabled?: boolean
}

/** Shared body for desktop openSwitchToInviteOnlyDialog and mobile ShareSheet drill-in. */
export function SwitchToInviteOnlyFields({
  groups,
  editorChoice,
  visitorChoice,
  onEditorChoiceChange,
  onVisitorChoiceChange,
  variant,
  disabled = false
}: SwitchToInviteOnlyFieldsProps) {
  const hasRecentGroups = groups.recentEditors.length > 0 || groups.recentVisitors.length > 0

  return (
    <div className="flex flex-col gap-4">
      {groups.existingGrantCount > 0 ? (
        <p className="text-base-content/70 text-sm">
          {groups.existingGrantCount} {groups.existingGrantCount === 1 ? 'person' : 'people'} with
          access will keep their current access.
        </p>
      ) : null}

      {!hasRecentGroups ? (
        <p className="text-base-content/70 text-sm">
          Only you and people you invite will be able to open this document.
        </p>
      ) : null}

      {groups.recentEditors.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <div>
            <p className="text-base-content text-meta font-semibold">
              Recent editors ({groups.recentEditors.length})
            </p>
            <p className="text-base-content/60 text-meta">{summarizeNames(groups.recentEditors)}</p>
          </div>
          {variant === 'dialog' ? (
            <Select
              size="sm"
              aria-label="Recent editors"
              value={editorChoice}
              disabled={disabled}
              onChange={(val) => onEditorChoiceChange(val as RecentEditorChoice)}
              options={[...RECENT_EDITOR_OPTIONS]}
            />
          ) : (
            <ShareRadioGroup
              label="Recent editors"
              value={editorChoice}
              disabled={disabled}
              onChange={onEditorChoiceChange}
              options={RECENT_EDITOR_OPTIONS}
              className="gap-1"
            />
          )}
        </div>
      ) : null}

      {groups.recentVisitors.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <div>
            <p className="text-base-content text-meta font-semibold">
              Recent visitors ({groups.recentVisitors.length})
            </p>
            <p className="text-base-content/60 text-meta">
              {summarizeNames(groups.recentVisitors)}
            </p>
          </div>
          {variant === 'dialog' ? (
            <Select
              size="sm"
              aria-label="Recent visitors"
              value={visitorChoice}
              disabled={disabled}
              onChange={(val) => onVisitorChoiceChange(val as RecentVisitorChoice)}
              options={[...RECENT_VISITOR_OPTIONS]}
            />
          ) : (
            <ShareRadioGroup
              label="Recent visitors"
              value={visitorChoice}
              disabled={disabled}
              onChange={onVisitorChoiceChange}
              options={RECENT_VISITOR_OPTIONS}
              className="gap-1"
            />
          )}
        </div>
      ) : null}
    </div>
  )
}

function SwitchToInviteOnlyGlobalBody({
  groups,
  onConfirm
}: {
  groups: RecentSwitchGroups
  onConfirm: (keep: SwitchInviteOnlyKeepEntry[]) => Promise<unknown>
}) {
  const closeDialog = useStore((state) => state.closeDialog)
  const [editorChoice, setEditorChoice] = useState<RecentEditorChoice>('edit')
  const [visitorChoice, setVisitorChoice] = useState<RecentVisitorChoice>('remove')
  const [busy, setBusy] = useState(false)

  const handleConfirm = async () => {
    const keep = buildSwitchInviteOnlyKeepList(groups, editorChoice, visitorChoice)
    setBusy(true)
    try {
      const result = await onConfirm(keep)
      if (result !== null) closeDialog()
      else setBusy(false)
    } catch {
      setBusy(false)
    }
  }

  return (
    <ModalBody>
      <div className="flex flex-col gap-1">
        <ModalHeading>Switch to Invite only?</ModalHeading>
        <ModalDescription>
          People without direct access will lose access to this document.
        </ModalDescription>
      </div>

      <SwitchToInviteOnlyFields
        groups={groups}
        editorChoice={editorChoice}
        visitorChoice={visitorChoice}
        onEditorChoiceChange={setEditorChoice}
        onVisitorChoiceChange={setVisitorChoice}
        variant="dialog"
        disabled={busy}
      />

      <DialogActions>
        <Button variant="cancel" disabled={busy} onClick={closeDialog}>
          Cancel
        </Button>
        <Button variant="primary" loading={busy} onClick={() => void handleConfirm()}>
          Switch to Invite only
        </Button>
      </DialogActions>
    </ModalBody>
  )
}

/** Confirms initiating an accept-required ownership transfer (`GlobalDialog`). */
export function openTransferOwnershipConfirm(args: {
  recipientLabel: string
  onConfirm: () => Promise<unknown> | void
}): void {
  openConfirmDialog({
    title: 'Transfer ownership?',
    body: (
      <>
        Offer ownership of this document to <bdi>{args.recipientLabel}</bdi>? You stay owner until
        they accept, then keep Full access.
      </>
    ),
    confirmLabel: 'Send transfer request',
    tone: 'default',
    waitForConfirm: true,
    onConfirm: args.onConfirm
  })
}

/** Opens Switch to Invite only? in GlobalDialog so closing SharePopover never unmounts it. */
export function openSwitchToInviteOnlyDialog(args: {
  groups: RecentSwitchGroups
  onConfirm: (keep: SwitchInviteOnlyKeepEntry[]) => Promise<unknown>
}): void {
  useStore.getState().openDialog(createElement(SwitchToInviteOnlyGlobalBody, args), { size: 'md' })
}
