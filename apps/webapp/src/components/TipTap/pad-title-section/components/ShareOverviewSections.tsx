import { Avatar } from '@components/ui/Avatar'
import Button from '@components/ui/Button'
import { EmptyState } from '@components/ui/EmptyState'
import { ListGroupLabel } from '@components/ui/ListGroupLabel'
import Select, { type SelectOption } from '@components/ui/Select'
import { TextLine } from '@components/ui/TextLine'
import { Icons } from '@icons'
import { resolveDisplayName } from '@utils/avatarFace'
import { formatAccessRoleLabel } from '@utils/documentAccessPolicy'

import type { ShareAccessState, SharePeopleState, ShareSurfaceState } from '../types'
import {
  buildPresetExpiryIso,
  COLLABORATOR_ROLE_OPTIONS,
  formatGrantExpiryCountdown,
  formatShortExpiryDate,
  GENERAL_ACCESS_OPTIONS,
  getGeneralAccessIcon,
  getGeneralAccessOption,
  GRANT_EXPIRY_PRESETS,
  hasLinkFloorOverride
} from '../utils/shareConfig'
import { AccessRequestsBanner } from './AccessRequestsSection'
import { AddPeopleTrigger } from './AddPeopleComposeView'
import { openCustomGrantExpiryDialog } from './CustomGrantExpiryDialog'
import { InviteLinkSection, InviteLinkSheetTrigger } from './InviteLinkSection'
import { OpenDocumentNotice } from './OpenDocumentNotice'
import { PendingTransferBanner } from './OwnershipTransferSection'
import { PendingInviteDesktopRow, PendingInviteSheetRow } from './PendingInviteRow'

const EXPIRY_PRESET_PREFIX = '__expiry_preset_'
const EXPIRY_CUSTOM_VALUE = '__expiry_custom__'
const EXPIRY_CLEAR_VALUE = '__expiry_clear__'
const REMOVE_ACCESS_OPTION_VALUE = '__remove__'

function buildRoleSelectOptions(hasExpiry: boolean): SelectOption[] {
  const options: SelectOption[] = [
    ...COLLABORATOR_ROLE_OPTIONS.map((opt) => ({ value: opt.value, label: opt.label })),
    ...GRANT_EXPIRY_PRESETS.map((preset, index) => ({
      value: `${EXPIRY_PRESET_PREFIX}${preset.days}`,
      label: `Expires in ${preset.label}`,
      ...(index === 0 ? { dividerBefore: true } : {})
    })),
    { value: EXPIRY_CUSTOM_VALUE, label: 'Custom expiration…' }
  ]
  if (hasExpiry) {
    options.push({ value: EXPIRY_CLEAR_VALUE, label: 'Remove expiration' })
  }
  options.push({
    value: REMOVE_ACCESS_OPTION_VALUE,
    label: 'Remove access…',
    dividerBefore: true,
    danger: true
  })
  return options
}

const GENERAL_ACCESS_SELECT_OPTIONS: SelectOption[] = GENERAL_ACCESS_OPTIONS.map((opt) => ({
  value: opt.value,
  label: opt.label
}))

type SharePeopleSectionProps = {
  people: SharePeopleState
  access: Pick<ShareAccessState, 'isOwner' | 'canManage'>
  onSignIn: () => void
} & (
  | { variant: 'popover' }
  | {
      variant: 'sheet'
      onSelectGrant: (userId: string) => void
      onSelectPending: (inviteId: string) => void
    }
)

function SharePeopleSection(props: SharePeopleSectionProps) {
  const { people, access, onSignIn } = props
  const isSheet = props.variant === 'sheet'
  const pendingBusy = people.pendingAction !== null

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <ListGroupLabel as="h3" className="tabular-nums">
          People with access · {people.count}
        </ListGroupLabel>
        {access.isOwner && people.hasCollaboratorEmails ? (
          <Button variant="quiet" onClick={people.copyEmails}>
            Copy emails
          </Button>
        ) : null}
      </div>

      {people.isSignedIn && people.isLoading ? (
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
      ) : people.isSignedIn && people.isError ? (
        <EmptyState
          layout="inline"
          tone="error"
          title="Couldn’t load people."
          onRetry={people.retry}
          retrying={people.isFetching}
        />
      ) : (
        <ul role="list" className="flex flex-col gap-1">
          {people.ownerId ? (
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
                  face={people.ownerProfile}
                  alt={people.ownerName}
                  className="shrink-0"
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex min-w-0 items-center gap-1 text-sm">
                    <span className="text-base-content truncate font-medium">
                      <bdi>{people.ownerName}</bdi>
                    </span>
                    {access.isOwner ? (
                      <span className="text-base-content/60 shrink-0">(you)</span>
                    ) : null}
                  </span>
                </span>
              </div>
              <span className="badge badge-sm badge-soft shrink-0">Owner</span>
            </li>
          ) : null}

          {people.grants.map((grant) => {
            const isSelf = Boolean(people.viewerId && grant.userId === people.viewerId)
            const personName = resolveDisplayName(grant.profile) ?? grant.email ?? 'Unknown'
            const showFloor = hasLinkFloorOverride(grant.role, grant.effectiveRole)
            const interactive = access.canManage && !isSelf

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
                      <span
                        title={`Expires ${formatShortExpiryDate(grant.expiresAt)}`}
                        className="badge badge-xs badge-soft shrink-0">
                        {formatGrantExpiryCountdown(grant.expiresAt)}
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

            if (props.variant === 'sheet') {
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
                      onClick={() => props.onSelectGrant(grant.userId)}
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
                    disabled={people.grantBusy}
                    wrapperClassName="w-36 shrink-0"
                    onChange={(nextVal) => {
                      if (nextVal === REMOVE_ACCESS_OPTION_VALUE) {
                        people.removeGrant(grant)
                        return
                      }
                      if (nextVal.startsWith(EXPIRY_PRESET_PREFIX)) {
                        const days = Number(nextVal.slice(EXPIRY_PRESET_PREFIX.length))
                        const preset = GRANT_EXPIRY_PRESETS.find((item) => item.days === days)
                        if (preset) {
                          void people.updateGrantExpiry(grant, buildPresetExpiryIso(preset.days))
                        }
                        return
                      }
                      if (nextVal === EXPIRY_CUSTOM_VALUE) {
                        openCustomGrantExpiryDialog({
                          personName,
                          currentExpiresAt: grant.expiresAt,
                          onSave: (expiresAt) => people.updateGrantExpiry(grant, expiresAt)
                        })
                        return
                      }
                      if (nextVal === EXPIRY_CLEAR_VALUE) {
                        void people.updateGrantExpiry(grant, null)
                        return
                      }
                      const roleOption = COLLABORATOR_ROLE_OPTIONS.find(
                        (opt) => opt.value === nextVal
                      )
                      if (roleOption) {
                        void people.updateGrantRole(grant, roleOption.value)
                      }
                    }}
                    options={buildRoleSelectOptions(Boolean(grant.expiresAt))}
                  />
                ) : (
                  <span className="text-meta text-base-content/70 shrink-0">
                    {formatAccessRoleLabel(grant.role)}
                  </span>
                )}
              </li>
            )
          })}

          {access.canManage
            ? people.pendingInvites.map((invite) =>
                props.variant === 'sheet' ? (
                  <PendingInviteSheetRow
                    key={invite.id}
                    invite={invite}
                    onSelect={() => props.onSelectPending(invite.id)}
                  />
                ) : (
                  <PendingInviteDesktopRow
                    key={invite.id}
                    invite={invite}
                    busy={pendingBusy}
                    onRoleChange={(role) => void people.updatePendingRole(invite.id, role)}
                    onResend={() => void people.resendPending(invite.id)}
                    onCancel={() => void people.cancelPending(invite.id)}
                  />
                )
              )
            : null}
        </ul>
      )}

      {!people.isSignedIn && people.isAuthServiceAvailable ? (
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

type ShareGeneralAccessSectionProps = {
  access: ShareAccessState
  ownerName: string
} & ({ variant: 'popover' } | { variant: 'sheet'; onMobileOpen: () => void })

function ShareGeneralAccessSection(props: ShareGeneralAccessSectionProps) {
  const { access, ownerName } = props
  const AccessGlyph = getGeneralAccessIcon(access.general)
  const accessOption = getGeneralAccessOption(access.general)

  return (
    <section className="border-base-300 flex flex-col gap-2 border-t pt-3">
      <ListGroupLabel as="h3">General access</ListGroupLabel>

      {access.isOwner ? (
        props.variant === 'sheet' ? (
          <button
            type="button"
            onClick={props.onMobileOpen}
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
              value={access.general}
              disabled={access.isUpdatingGeneral}
              onChange={(nextVal) => {
                const generalOption = GENERAL_ACCESS_OPTIONS.find((opt) => opt.value === nextVal)
                if (generalOption) {
                  access.changeGeneral(generalOption.value)
                }
              }}
              options={GENERAL_ACCESS_SELECT_OPTIONS}
            />
            <p role="status" className="text-meta text-base-content/60">
              {accessOption.helper}
            </p>
          </div>
        )
      ) : props.variant === 'sheet' ? (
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

type ShareOverviewSectionsProps =
  | {
      variant: 'popover'
      state: ShareSurfaceState
      onOpenAddPeople: () => void
      onOpenAccessRequests: () => void
    }
  | {
      variant: 'sheet'
      state: ShareSurfaceState
      onOpenAddPeople: () => void
      onOpenAccessRequests: () => void
      onOpenInviteLink: () => void
      onOpenGeneralAccess: () => void
      onSelectGrant: (userId: string) => void
      onSelectPending: (inviteId: string) => void
    }

/** Shared Share-tab overview stack composed by desktop SharePopover and mobile ShareSheet. */
export function ShareOverviewSections(props: ShareOverviewSectionsProps) {
  const { document, people, access, inviteLink } = props.state

  return (
    <>
      {document.isOpenDocument && document.id ? (
        <OpenDocumentNotice
          documentId={document.id}
          title={document.title}
          onSignIn={document.signIn}
        />
      ) : null}

      {!document.isOpenDocument ? (
        <PendingTransferBanner
          variant={props.variant}
          pendingTransfer={people.pendingTransfer}
          isOwner={access.isOwner}
          viewerId={people.viewerId}
          busy={people.isUpdatingTransfer}
          onCancel={people.cancelOwnershipTransfer}
          onAccept={people.acceptOwnershipTransfer}
          onDecline={people.declineOwnershipTransfer}
        />
      ) : null}

      {!document.isOpenDocument && access.canManage ? (
        <AccessRequestsBanner
          variant={props.variant}
          requests={people.accessRequests}
          busy={people.isHandlingAccessRequest}
          onApprove={people.approveAccessRequest}
          onDecline={people.declineAccessRequest}
          onOpenReview={props.onOpenAccessRequests}
        />
      ) : null}

      {access.canManage ? (
        <AddPeopleTrigger variant={props.variant} onOpen={props.onOpenAddPeople} />
      ) : null}

      {!document.isOpenDocument ? (
        props.variant === 'sheet' ? (
          <SharePeopleSection
            variant="sheet"
            people={people}
            access={access}
            onSignIn={document.signIn}
            onSelectGrant={props.onSelectGrant}
            onSelectPending={props.onSelectPending}
          />
        ) : (
          <SharePeopleSection
            variant="popover"
            people={people}
            access={access}
            onSignIn={document.signIn}
          />
        )
      ) : null}

      {access.canManage ? (
        props.variant === 'sheet' ? (
          <InviteLinkSheetTrigger
            generalAccess={access.general}
            inviteLink={inviteLink}
            onOpen={props.onOpenInviteLink}
          />
        ) : (
          <InviteLinkSection generalAccess={access.general} inviteLink={inviteLink} />
        )
      ) : null}

      {!document.isOpenDocument ? (
        props.variant === 'sheet' ? (
          <ShareGeneralAccessSection
            variant="sheet"
            access={access}
            ownerName={people.ownerName}
            onMobileOpen={props.onOpenGeneralAccess}
          />
        ) : (
          <ShareGeneralAccessSection
            variant="popover"
            access={access}
            ownerName={people.ownerName}
          />
        )
      ) : null}

      {!document.isOpenDocument && access.canManage && people.chatBans.length > 0 ? (
        <section className="border-base-300 flex flex-col gap-2 border-t pt-3">
          <ListGroupLabel as="h3" className="tabular-nums">
            Removed from chat · {people.chatBans.length}
          </ListGroupLabel>
          <ul role="list" className="flex flex-col gap-1">
            {people.chatBans.map((ban) => {
              const name = resolveDisplayName(ban.profile) ?? 'Unknown'
              return (
                <li
                  key={ban.userId}
                  className={
                    props.variant === 'sheet'
                      ? 'flex min-h-11 items-center justify-between gap-2.5 py-1'
                      : 'flex items-center justify-between gap-2.5 py-1'
                  }>
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <Avatar
                      size="sm"
                      clickable={false}
                      face={ban.profile}
                      alt={name}
                      className="shrink-0"
                    />
                    <span className="text-base-content truncate text-sm font-medium">
                      <bdi>{name}</bdi>
                    </span>
                  </div>
                  <Button
                    variant="quiet"
                    size="sm"
                    disabled={people.isUnbanningChatUser}
                    className={props.variant === 'sheet' ? 'min-h-11 shrink-0' : 'shrink-0'}
                    onClick={() => void people.unbanFromChat(ban)}>
                    Restore
                  </Button>
                </li>
              )
            })}
          </ul>
        </section>
      ) : null}
    </>
  )
}
