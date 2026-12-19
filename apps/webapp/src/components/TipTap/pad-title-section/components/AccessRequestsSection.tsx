import { PanelSurfaceShell } from '@components/PanelSurfaceShell'
import { SheetLayout } from '@components/SheetLayout'
import { Avatar } from '@components/ui/Avatar'
import Button from '@components/ui/Button'
import { ListGroupLabel } from '@components/ui/ListGroupLabel'
import Select, { type SelectOption } from '@components/ui/Select'
import { resolveDisplayName } from '@utils/avatarFace'
import type { DocumentGrantRole } from '@utils/documentAccessPolicy'
import { twMerge } from '@utils/twMerge'
import { type ReactNode, useState } from 'react'

import type { DocumentAccessRequest, ShareSurfaceVariant } from '../types'
import { COLLABORATOR_ROLE_OPTIONS } from '../utils/shareConfig'

const REQUEST_APPROVE_ROLE_OPTIONS: SelectOption[] = COLLABORATOR_ROLE_OPTIONS.map((opt) => ({
  value: opt.value,
  label: opt.label
}))

function RequestActionCard({
  request,
  variant,
  busy,
  onApprove,
  onDecline
}: {
  request: DocumentAccessRequest
  variant: ShareSurfaceVariant
  busy: boolean
  onApprove: (requestId: string, role: DocumentGrantRole) => Promise<boolean>
  onDecline: (requestId: string) => Promise<boolean>
}) {
  const [selectedRole, setSelectedRole] = useState<DocumentGrantRole>(request.requestedRole)
  const isSheet = variant === 'sheet'
  const personName = resolveDisplayName(request.profile) ?? request.email ?? 'Someone'

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex min-w-0 items-center gap-2.5">
        <Avatar
          size="sm"
          clickable={false}
          face={request.profile}
          alt={personName}
          className="shrink-0"
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-base-content truncate text-sm font-medium">
            <bdi>{personName}</bdi>
          </span>
          {request.email && request.email !== personName ? (
            <span className="text-meta text-base-content/60 truncate">{request.email}</span>
          ) : null}
        </div>
      </div>

      {request.message?.trim() ? (
        <p className="border-base-300 text-base-content/70 text-meta border-l-2 pl-2.5 [overflow-wrap:anywhere]">
          {request.message.trim()}
        </p>
      ) : null}

      {isSheet ? (
        <div className="flex flex-col gap-2">
          <div
            role="radiogroup"
            aria-label={`Access level for ${personName}`}
            className="grid grid-cols-2 gap-1.5">
            {COLLABORATOR_ROLE_OPTIONS.map((opt) => {
              const checked = selectedRole === opt.value
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  disabled={busy}
                  onClick={() => setSelectedRole(opt.value)}
                  className={twMerge(
                    'rounded-field border px-2.5 py-2 text-xs font-medium transition-colors',
                    checked
                      ? 'border-primary bg-primary/10 text-base-content'
                      : 'border-base-300 bg-base-100 text-base-content/70 hover:bg-base-200'
                  )}>
                  {opt.label}
                </button>
              )
            })}
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="cancel"
              size="sm"
              disabled={busy}
              className="min-h-11 flex-1"
              onClick={() => void onApprove(request.id, selectedRole)}>
              Approve
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              className="min-h-11"
              onClick={() => void onDecline(request.id)}>
              Decline
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <Select
            size="sm"
            aria-label={`Access level for ${personName}`}
            value={selectedRole}
            disabled={busy}
            wrapperClassName="w-36 shrink-0"
            onChange={(val) => setSelectedRole(val as DocumentGrantRole)}
            options={REQUEST_APPROVE_ROLE_OPTIONS}
          />
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void onDecline(request.id)}>
              Decline
            </Button>
            <Button
              variant="cancel"
              size="sm"
              disabled={busy}
              onClick={() => void onApprove(request.id, selectedRole)}>
              Approve
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

interface AccessRequestsBannerProps {
  variant: ShareSurfaceVariant
  requests: readonly DocumentAccessRequest[]
  busy: boolean
  onApprove: (requestId: string, role: DocumentGrantRole) => Promise<boolean>
  onDecline: (requestId: string) => Promise<boolean>
  onOpenReview: () => void
}

/**
 * Manager-only pending access requests strip in Share overview.
 * Desktop renders 1 request inline and 2+ as a compact banner; mobile always drills into an
 * in-sheet view to keep zero floating dropdowns inside BottomSheet.
 * Uses non-primary `Approve` / `Review` (`variant="cancel"`) to preserve the sole `btn-primary`.
 */
export function AccessRequestsBanner({
  variant,
  requests,
  busy,
  onApprove,
  onDecline,
  onOpenReview
}: AccessRequestsBannerProps) {
  if (requests.length === 0) return null

  if (variant === 'popover' && requests.length === 1) {
    return (
      <section
        aria-label="Access request"
        className="rounded-box border-base-300 bg-base-200/40 flex flex-col gap-2 border p-3">
        <ListGroupLabel as="h3">Access request</ListGroupLabel>
        <RequestActionCard
          request={requests[0]}
          variant="popover"
          busy={busy}
          onApprove={onApprove}
          onDecline={onDecline}
        />
      </section>
    )
  }

  const isSheet = variant === 'sheet'
  const summaryLabel =
    requests.length === 1
      ? '1 person requested access'
      : `${requests.length} people requested access`
  const previewNames = requests
    .slice(0, 2)
    .map((req) => resolveDisplayName(req.profile) ?? req.email ?? 'Someone')
    .join(', ')
  const overflowCount = requests.length > 2 ? ` +${requests.length - 2}` : ''

  return (
    <section
      aria-label="Access requests"
      className="rounded-box border-base-300 bg-base-200/40 flex items-center justify-between gap-2.5 border p-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-base-content text-sm font-medium tabular-nums">{summaryLabel}</span>
        <span className="text-meta text-base-content/60 truncate">
          <bdi>{previewNames}</bdi>
          {overflowCount}
        </span>
      </div>
      <Button
        variant="cancel"
        size="sm"
        className={isSheet ? 'min-h-11 shrink-0' : 'shrink-0'}
        onClick={onOpenReview}>
        Review
      </Button>
    </section>
  )
}

interface AccessRequestsListViewProps {
  variant: ShareSurfaceVariant
  requests: readonly DocumentAccessRequest[]
  busy: boolean
  leading: ReactNode
  onClose: () => void
  onApprove: (requestId: string, role: DocumentGrantRole) => Promise<boolean>
  onDecline: (requestId: string) => Promise<boolean>
}

/** Drill-in subview listing all pending access requests for desktop popover and mobile sheet. */
export function AccessRequestsListView({
  variant,
  requests,
  busy,
  leading,
  onClose,
  onApprove,
  onDecline
}: AccessRequestsListViewProps) {
  const listBody =
    requests.length === 0 ? (
      <p className="text-base-content/60 text-sm">No pending access requests.</p>
    ) : (
      <ul role="list" className="divide-base-300 flex flex-col divide-y">
        {requests.map((request, idx) => (
          <li key={request.id} className={idx === 0 ? 'pb-3' : 'py-3'}>
            <RequestActionCard
              request={request}
              variant={variant}
              busy={busy}
              onApprove={onApprove}
              onDecline={onDecline}
            />
          </li>
        ))}
      </ul>
    )

  if (variant === 'sheet') {
    return (
      <SheetLayout
        title="Access requests"
        leading={leading}
        onClose={onClose}
        fillHeight
        body="stack">
        {listBody}
      </SheetLayout>
    )
  }

  return (
    <PanelSurfaceShell
      variant="popover"
      title="Access requests"
      leading={leading}
      onClose={onClose}
      className="max-h-[inherit]">
      <div className="min-h-0 flex-1 overflow-y-auto p-4">{listBody}</div>
    </PanelSurfaceShell>
  )
}
