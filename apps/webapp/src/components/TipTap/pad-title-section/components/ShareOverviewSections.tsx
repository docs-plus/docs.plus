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
  COLLABORATOR_ROLE_OPTIONS,
  formatShortExpiryDate,
  GENERAL_ACCESS_OPTIONS,
  getGeneralAccessIcon,
  getGeneralAccessOption,
  hasLinkFloorOverride
} from '../utils/shareConfig'
import { AddPeopleTrigger } from './AddPeopleComposeView'
import { InviteLinkSection, InviteLinkSheetTrigger } from './InviteLinkSection'
import { OpenDocumentNotice } from './OpenDocumentNotice'
import { PendingInviteDesktopRow, PendingInviteSheetRow } from './PendingInviteRow'

const REMOVE_ACCESS_OPTION_VALUE = '__remove__'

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
                      const roleOption = COLLABORATOR_ROLE_OPTIONS.find(
                        (opt) => opt.value === nextVal
                      )
                      if (roleOption) {
                        void people.updateGrantRole(grant, roleOption.value)
                      }
                    }}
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
    }
  | {
      variant: 'sheet'
      state: ShareSurfaceState
      onOpenAddPeople: () => void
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
    </>
  )
}
