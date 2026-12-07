import Button from '@components/ui/Button'
import { DialogActions, ModalBody, ModalDescription, ModalHeading } from '@components/ui/Dialog'
import { openConfirmDialog } from '@components/ui/dialogs/ConfirmDialog'
import Select from '@components/ui/Select'
import { Icons } from '@icons'
import { useStore } from '@stores'
import { resolveDisplayName } from '@utils/avatarFace'
import type { DocumentGeneralAccess } from '@utils/isDocumentOwner'
import { twMerge } from '@utils/twMerge'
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

interface InlineChoiceGroupProps<T extends string> {
  label: string
  options: readonly { value: T; label: string; hint?: string }[]
  value: T
  onChange: (value: T) => void
  disabled?: boolean
}

function InlineChoiceGroup<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled
}: InlineChoiceGroupProps<T>) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-col gap-1">
      {options.map((opt) => {
        const selected = opt.value === value
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            onClick={() => onChange(opt.value)}
            className={twMerge(
              'rounded-field flex min-h-11 w-full items-center justify-between gap-2 border px-3 py-2 text-left text-sm transition-colors',
              'focus-visible:ring-primary focus-visible:ring-2 focus-visible:outline-none',
              selected
                ? 'border-primary/40 bg-primary/10 font-medium text-[var(--primary-ink)]'
                : 'border-base-300 text-base-content hover:bg-base-200'
            )}>
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate">{opt.label}</span>
              {opt.hint ? (
                <span className="text-meta text-base-content/60 shrink-0">{opt.hint}</span>
              ) : null}
            </span>
            {selected ? (
              <Icons.check size={16} className="text-primary shrink-0" aria-hidden />
            ) : null}
          </button>
        )
      })}
    </div>
  )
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
            <InlineChoiceGroup
              label="Recent editors"
              value={editorChoice}
              disabled={disabled}
              onChange={onEditorChoiceChange}
              options={RECENT_EDITOR_OPTIONS}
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
            <InlineChoiceGroup
              label="Recent visitors"
              value={visitorChoice}
              disabled={disabled}
              onChange={onVisitorChoiceChange}
              options={RECENT_VISITOR_OPTIONS}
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

/** Opens Switch to Invite only? in GlobalDialog so closing SharePopover never unmounts it. */
export function openSwitchToInviteOnlyDialog(args: {
  groups: RecentSwitchGroups
  onConfirm: (keep: SwitchInviteOnlyKeepEntry[]) => Promise<unknown>
}): void {
  useStore.getState().openDialog(createElement(SwitchToInviteOnlyGlobalBody, args), { size: 'md' })
}
