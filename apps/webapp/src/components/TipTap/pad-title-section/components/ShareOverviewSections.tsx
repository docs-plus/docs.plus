import { Avatar } from '@components/ui/Avatar'
import Button from '@components/ui/Button'
import { EmptyState } from '@components/ui/EmptyState'
import { ListGroupLabel } from '@components/ui/ListGroupLabel'
import Select, { type SelectOption } from '@components/ui/Select'
import { TextLine } from '@components/ui/TextLine'
import { Icons } from '@icons'
import { resolveDisplayName } from '@utils/avatarFace'
import {
  type DocumentGeneralAccess,
  type DocumentGrantRole,
  formatAccessRoleLabel
} from '@utils/documentAccessPolicy'

import type {
  DocumentSharingData,
  DocumentSharingGrant,
  PendingEmailInvite,
  ShareSurfaceVariant
} from '../types'
import {
  COLLABORATOR_ROLE_OPTIONS,
  formatShortExpiryDate,
  GENERAL_ACCESS_OPTIONS,
  getGeneralAccessIcon,
  getGeneralAccessOption,
  hasLinkFloorOverride,
  REMOVE_ACCESS_OPTION_VALUE
} from '../utils/shareConfig'
import { PendingInviteDesktopRow, PendingInviteSheetRow } from './PendingInviteRow'

const ROLE_SELECT_OPTIONS: SelectOption[] = [
  ...COLLABORATOR_ROLE_OPTIONS.map((opt) => ({ value: opt.value, label: opt.label })),
  {
    value: REMOVE_ACCESS_OPTION_VALUE,
    label: 'Remove access…',
    dividerBefore: true,
    danger: true
  }
]

const GENERAL_ACCESS_SELECT_OPTIONS: SelectOption[] = GENERAL_ACCESS_OPTIONS.map((opt) => ({
  value: opt.value,
  label: opt.label
}))

interface SharePeopleSectionProps {
  variant: ShareSurfaceVariant
  isSignedIn: boolean
  isAuthServiceAvailable: boolean
  isLoading: boolean
  isError: boolean
  isFetching: boolean
  onRefetch: () => void
  ownerId: string | null | undefined
  ownerProfile: DocumentSharingData['editors'][number]['profile'] | null
  ownerName: string
  isOwner: boolean
  profileId: string | undefined
  peopleCount: number
  activeGrants: readonly DocumentSharingGrant[]
  pendingInvites: readonly PendingEmailInvite[]
  canManageAccess: boolean
  collaboratorEmails: readonly string[]
  onCopyEmails: () => void
  onSignIn: () => void
  /** Desktop popover grant & pending invite callbacks. */
  grantBusy?: boolean
  pendingBusy?: boolean
  onGrantRoleChange?: (grant: DocumentSharingGrant, nextValue: string) => void
  onPendingRoleChange?: (inviteId: string, role: DocumentGrantRole) => void
  onPendingResend?: (inviteId: string) => void
  onPendingCancel?: (inviteId: string) => void
  /** Mobile sheet drill-in callbacks. */
  onSelectGrant?: (userId: string) => void
  onSelectPending?: (inviteId: string) => void
}

/** Shared People with access section rendered by desktop SharePopover and mobile ShareSheet. */
export function SharePeopleSection({
  variant,
  isSignedIn,
  isAuthServiceAvailable,
  isLoading,
  isError,
  isFetching,
  onRefetch,
  ownerId,
  ownerProfile,
  ownerName,
  isOwner,
  profileId,
  peopleCount,
  activeGrants,
  pendingInvites,
  canManageAccess,
  collaboratorEmails,
  onCopyEmails,
  onSignIn,
  grantBusy = false,
  pendingBusy = false,
  onGrantRoleChange,
  onPendingRoleChange,
  onPendingResend,
  onPendingCancel,
  onSelectGrant,
  onSelectPending
}: SharePeopleSectionProps) {
  const isSheet = variant === 'sheet'

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <ListGroupLabel as="h3" className="tabular-nums">
          People with access · {peopleCount}
        </ListGroupLabel>
        {isOwner && collaboratorEmails.length > 0 ? (
          <Button variant="quiet" onClick={onCopyEmails}>
            Copy emails
          </Button>
        ) : null}
      </div>

      {isSignedIn && isLoading ? (
        <div className="flex flex-col gap-2" aria-hidden>
          {Array.from({ length: 2 }, (_, idx) => (
            <div
              key={idx}
              className={
                isSheet
                  ? 'flex min-h-11 items-center gap-2.5 py-1'
                  : 'flex items-center gap-2.5 py-1'
              }>
              <div className="skeleton size-8 shrink-0 rounded-full" />
              <div className="min-w-0 flex-1">
                <TextLine bone="h-3.5 w-1/2" />
                <TextLine bone="h-3 w-1/3" />
              </div>
            </div>
          ))}
        </div>
      ) : isSignedIn && isError ? (
        <EmptyState
          layout="inline"
          tone="error"
          title="Couldn’t load people."
          onRetry={onRefetch}
          retrying={isFetching}
        />
      ) : (
        <ul role="list" className="flex flex-col gap-1">
          {ownerId ? (
            <li
              className={
                isSheet
                  ? 'flex min-h-11 items-center justify-between gap-2.5 py-1'
                  : 'flex items-center justify-between gap-2.5 py-1'
              }>
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <Avatar
                  size="sm"
                  clickable={false}
                  face={ownerProfile}
                  alt={ownerName}
                  className="shrink-0"
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex min-w-0 items-center gap-1 text-sm">
                    <span className="text-base-content truncate font-medium">
                      <bdi>{ownerName}</bdi>
                    </span>
                    {isOwner ? <span className="text-base-content/60 shrink-0">(you)</span> : null}
                  </span>
                </span>
              </div>
              <span className="badge badge-sm badge-soft shrink-0">Owner</span>
            </li>
          ) : null}

          {activeGrants.map((grant) => {
            const isSelf = Boolean(profileId && grant.userId === profileId)
            const personName = resolveDisplayName(grant.profile) ?? grant.email ?? 'Unknown'
            const showFloor = hasLinkFloorOverride(grant.role, grant.effectiveRole)
            const interactive = canManageAccess && !isSelf

            const personIdentity = (
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <Avatar
                  size="sm"
                  clickable={false}
                  face={grant.profile}
                  alt={personName}
                  className="shrink-0"
                />
                <span className="flex min-w-0 flex-1 flex-col text-left">
                  <span className="flex min-w-0 items-center gap-1 text-sm">
                    <span className="text-base-content truncate font-medium">
                      <bdi>{personName}</bdi>
                    </span>
                    {isSelf ? <span className="text-base-content/60 shrink-0">(you)</span> : null}
                    {grant.expiresAt ? (
                      <span className="badge badge-xs badge-soft shrink-0">
                        Expires {formatShortExpiryDate(grant.expiresAt)}
                      </span>
                    ) : null}
                  </span>
                  {grant.email && grant.email !== personName ? (
                    <span className="text-meta text-base-content/60 truncate">{grant.email}</span>
                  ) : null}
                  {showFloor ? (
                    <span className="text-meta text-base-content/60 truncate">
                      Currently {formatAccessRoleLabel(grant.effectiveRole)} (from General access)
                    </span>
                  ) : null}
                </span>
              </div>
            )

            if (isSheet) {
              const sheetTrailing = (
                <span className="text-meta text-base-content/70 flex shrink-0 items-center gap-1">
                  <span>{formatAccessRoleLabel(grant.role)}</span>
                  {interactive ? (
                    <Icons.chevronRight size={16} className="text-base-content/50" aria-hidden />
                  ) : null}
                </span>
              )
              return (
                <li key={grant.userId}>
                  {interactive ? (
                    <button
                      type="button"
                      onClick={() => onSelectGrant?.(grant.userId)}
                      className="rounded-field hover:bg-base-200 focus-visible:ring-primary flex min-h-11 w-full items-center justify-between gap-2.5 px-2 py-1.5 transition-colors focus-visible:ring-2 focus-visible:outline-none">
                      {personIdentity}
                      {sheetTrailing}
                    </button>
                  ) : (
                    <div className="flex min-h-11 items-center justify-between gap-2.5 px-2 py-1.5">
                      {personIdentity}
                      {sheetTrailing}
                    </div>
                  )}
                </li>
              )
            }

            return (
              <li key={grant.userId} className="flex items-center justify-between gap-2.5 py-1">
                {personIdentity}
                {interactive ? (
                  <Select
                    size="sm"
                    aria-label={`Access level for ${personName}`}
                    value={grant.role}
                    disabled={grantBusy}
                    wrapperClassName="w-36 shrink-0"
                    onChange={(nextVal) => onGrantRoleChange?.(grant, nextVal)}
                    options={ROLE_SELECT_OPTIONS}
                  />
                ) : (
                  <span className="text-meta text-base-content/70 shrink-0">
                    {formatAccessRoleLabel(grant.role)}
                  </span>
                )}
              </li>
            )
          })}

          {canManageAccess
            ? pendingInvites.map((invite) =>
                isSheet ? (
                  <PendingInviteSheetRow
                    key={invite.id}
                    invite={invite}
                    onSelect={() => onSelectPending?.(invite.id)}
                  />
                ) : (
                  <PendingInviteDesktopRow
                    key={invite.id}
                    invite={invite}
                    busy={pendingBusy}
                    onRoleChange={(role) => onPendingRoleChange?.(invite.id, role)}
                    onResend={() => onPendingResend?.(invite.id)}
                    onCancel={() => onPendingCancel?.(invite.id)}
                  />
                )
              )
            : null}
        </ul>
      )}

      {!isSignedIn && isAuthServiceAvailable ? (
        <div
          className={
            isSheet
              ? 'flex min-h-11 items-center justify-between gap-2 pt-1'
              : 'flex items-center justify-between gap-2 pt-1'
          }>
          <p className="text-meta text-base-content/60">Sign in to see everyone with access.</p>
          <Button variant="quiet" onClick={onSignIn} className="shrink-0">
            Sign in
          </Button>
        </div>
      ) : null}
    </section>
  )
}

interface ShareGeneralAccessSectionProps {
  variant: ShareSurfaceVariant
  generalAccess: DocumentGeneralAccess
  isOwner: boolean
  ownerName: string
  disabled?: boolean
  onDesktopChange?: (nextValue: string) => void
  onMobileOpen?: () => void
}

/** Shared General access section rendered by desktop SharePopover and mobile ShareSheet. */
export function ShareGeneralAccessSection({
  variant,
  generalAccess,
  isOwner,
  ownerName,
  disabled = false,
  onDesktopChange,
  onMobileOpen
}: ShareGeneralAccessSectionProps) {
  const isSheet = variant === 'sheet'
  const AccessGlyph = getGeneralAccessIcon(generalAccess)
  const accessOption = getGeneralAccessOption(generalAccess)

  return (
    <section className="border-base-300 flex flex-col gap-2 border-t pt-3">
      <ListGroupLabel as="h3">General access</ListGroupLabel>

      {isOwner ? (
        isSheet ? (
          <button
            type="button"
            onClick={onMobileOpen}
            className="rounded-field border-base-300 hover:bg-base-200 focus-visible:ring-primary flex min-h-11 w-full items-center justify-between gap-3 border px-3 py-2.5 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none">
            <span className="flex min-w-0 flex-1 items-center gap-2.5">
              <AccessGlyph size={18} className="text-base-content/70 shrink-0" aria-hidden="true" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-base-content text-sm font-medium">{accessOption.label}</span>
                <span className="text-meta text-base-content/60">{accessOption.helper}</span>
              </span>
            </span>
            <Icons.chevronRight size={16} className="text-base-content/50 shrink-0" aria-hidden />
          </button>
        ) : (
          <div className="flex flex-col gap-1.5">
            <Select
              size="sm"
              aria-label="General access"
              value={generalAccess}
              disabled={disabled}
              onChange={(nextVal) => onDesktopChange?.(nextVal)}
              options={GENERAL_ACCESS_SELECT_OPTIONS}
            />
            <p role="status" className="text-meta text-base-content/60">
              {accessOption.helper}
            </p>
          </div>
        )
      ) : isSheet ? (
        <div className="flex min-h-11 items-start gap-2.5 py-1">
          <AccessGlyph
            size={18}
            className="text-base-content/70 mt-0.5 shrink-0"
            aria-hidden="true"
          />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <p className="text-base-content text-sm font-medium">{accessOption.label}</p>
            <p className="text-meta text-base-content/60">
              Only <bdi>{ownerName}</bdi> can change this.
            </p>
          </div>
        </div>
      ) : (
        <div className="flex items-start gap-2.5">
          <span className="bg-base-200 rounded-field mt-0.5 flex size-8 shrink-0 items-center justify-center">
            <AccessGlyph size={16} className="text-base-content/70" aria-hidden="true" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <p className="text-base-content text-sm font-medium">{accessOption.label}</p>
            <p className="text-meta text-base-content/60">
              Only <bdi>{ownerName}</bdi> can change this.
            </p>
          </div>
        </div>
      )}
    </section>
  )
}
