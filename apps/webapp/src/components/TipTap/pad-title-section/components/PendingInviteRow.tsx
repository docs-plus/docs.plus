import { SheetLayout } from '@components/SheetLayout'
import Button, { dangerGhostClassName } from '@components/ui/Button'
import Select from '@components/ui/Select'
import { Icons } from '@icons'
import { type DocumentGrantRole, formatAccessRoleLabel } from '@utils/isDocumentOwner'
import { twMerge } from '@utils/twMerge'
import type { ReactNode } from 'react'

import type { PendingEmailInvite } from '../types'
import { COLLABORATOR_ROLE_OPTIONS, formatShortExpiryDate } from '../utils/shareConfig'

interface PendingInviteDesktopRowProps {
  invite: PendingEmailInvite
  busy: boolean
  onRoleChange: (role: DocumentGrantRole) => void
  onResend: () => void
  onCancel: () => void
}

/** Manager-only pending email invite row inside desktop People with access (never counted in N). */
export function PendingInviteDesktopRow({
  invite,
  busy,
  onRoleChange,
  onResend,
  onCancel
}: PendingInviteDesktopRowProps) {
  return (
    <li className="flex items-start justify-between gap-2.5 py-1.5">
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <span
          className="bg-base-200 text-base-content/70 mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full"
          aria-hidden="true">
          <Icons.mail size={15} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 items-center gap-1.5 text-sm">
            <span className="text-base-content truncate font-medium">
              <bdi>{invite.email}</bdi>
            </span>
            <span className="badge badge-xs badge-soft shrink-0">Pending</span>
          </div>
          <div className="text-meta text-base-content/60 flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span>Expires {formatShortExpiryDate(invite.expiresAt)}</span>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              disabled={busy}
              aria-label={`Resend invite to ${invite.email}`}
              onClick={onResend}
              className="focus-visible:outline-primary cursor-pointer font-semibold text-[var(--primary-ink)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-40">
              Resend invite
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              disabled={busy}
              aria-label={`Cancel invite for ${invite.email}`}
              onClick={onCancel}
              className="focus-visible:outline-primary cursor-pointer font-semibold text-[var(--error-ink)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-40">
              Cancel invite
            </button>
          </div>
        </div>
      </div>

      <Select
        size="sm"
        aria-label={`Access level for ${invite.email}`}
        value={invite.role}
        disabled={busy}
        wrapperClassName="w-36 shrink-0"
        onChange={(nextVal) => {
          if (nextVal !== invite.role) onRoleChange(nextVal as DocumentGrantRole)
        }}
        options={[...COLLABORATOR_ROLE_OPTIONS]}
      />
    </li>
  )
}

interface PendingInviteSheetRowProps {
  invite: PendingEmailInvite
  onSelect: () => void
}

/** Manager-only mobile pending row drilling into pendingDetail without duplicating the email. */
export function PendingInviteSheetRow({ invite, onSelect }: PendingInviteSheetRowProps) {
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        className="rounded-field hover:bg-base-200 focus-visible:ring-primary flex min-h-11 w-full items-center justify-between gap-2.5 px-2 py-1.5 transition-colors focus-visible:ring-2 focus-visible:outline-none">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span
            className="bg-base-200 text-base-content/70 flex size-8 shrink-0 items-center justify-center rounded-full"
            aria-hidden="true">
            <Icons.mail size={15} />
          </span>
          <span className="flex min-w-0 flex-1 flex-col text-left">
            <span className="flex min-w-0 items-center gap-1.5 text-sm">
              <span className="text-base-content truncate font-medium">
                <bdi>{invite.email}</bdi>
              </span>
              <span className="badge badge-xs badge-soft shrink-0">Pending</span>
            </span>
          </span>
        </div>
        <span className="text-meta text-base-content/70 flex shrink-0 items-center gap-1">
          <span>{formatAccessRoleLabel(invite.role)}</span>
          <Icons.chevronRight size={16} className="text-base-content/50" aria-hidden />
        </span>
      </button>
    </li>
  )
}

interface PendingInviteDetailViewProps {
  invite: PendingEmailInvite | undefined
  leading: ReactNode
  onClose: () => void
  onRoleChange: (role: DocumentGrantRole) => Promise<void>
  onResend: () => Promise<void>
  onCancel: () => Promise<void>
  isUpdatingRole: boolean
  isResending: boolean
  isCancelling: boolean
}

/** Mobile drill-in view for one pending invite; renders the email once in the sheet header only. */
export function PendingInviteDetailView({
  invite,
  leading,
  onClose,
  onRoleChange,
  onResend,
  onCancel,
  isUpdatingRole,
  isResending,
  isCancelling
}: PendingInviteDetailViewProps) {
  if (!invite) {
    return (
      <SheetLayout title="Pending invite" leading={leading} onClose={onClose} fillHeight>
        <div className="p-4">
          <p className="text-base-content/60 text-sm">This invite is no longer pending.</p>
        </div>
      </SheetLayout>
    )
  }

  const busy = isUpdatingRole || isResending || isCancelling

  return (
    <SheetLayout title={invite.email} leading={leading} onClose={onClose} fillHeight body="stack">
      <div className="flex items-center gap-2">
        <span className="badge badge-xs badge-soft">Pending</span>
        <span className="text-meta text-base-content/60">
          Expires {formatShortExpiryDate(invite.expiresAt)}
        </span>
      </div>

      {invite.note ? (
        <p className="text-meta text-base-content/70 bg-base-200/60 rounded-field px-3 py-2">
          {invite.note}
        </p>
      ) : null}

      <div
        role="radiogroup"
        aria-label={`Access level for ${invite.email}`}
        className="flex flex-col gap-1.5">
        {COLLABORATOR_ROLE_OPTIONS.map((option) => {
          const selected = option.value === invite.role
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={busy}
              onClick={() => {
                if (selected) return
                void onRoleChange(option.value)
              }}
              className={twMerge(
                'rounded-field flex min-h-11 w-full items-center justify-between gap-2 border px-3 py-2 text-left text-sm transition-colors',
                'focus-visible:ring-primary focus-visible:ring-2 focus-visible:outline-none',
                selected
                  ? 'border-primary/40 bg-primary/10 font-medium text-[var(--primary-ink)]'
                  : 'border-base-300 bg-base-100 text-base-content hover:bg-base-200'
              )}>
              <span>{option.label}</span>
              {selected ? (
                <Icons.check size={16} className="text-primary shrink-0" aria-hidden />
              ) : null}
            </button>
          )
        })}
      </div>

      <div className="border-base-300 flex flex-col gap-2 border-t pt-3">
        <Button
          variant="cancel"
          startIcon={Icons.send}
          loading={isResending}
          disabled={busy && !isResending}
          className="min-h-11 w-full"
          onClick={() => void onResend()}>
          Resend invite
        </Button>
        <Button
          variant="ghost"
          startIcon={Icons.close}
          loading={isCancelling}
          disabled={busy && !isCancelling}
          className={twMerge(dangerGhostClassName, 'min-h-11 w-full justify-start')}
          onClick={() => void onCancel()}>
          Cancel invite
        </Button>
      </div>
    </SheetLayout>
  )
}
