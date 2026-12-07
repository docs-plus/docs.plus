import { SheetFooter } from '@components/SheetFooter'
import { SheetLayout } from '@components/SheetLayout'
import Button, { dangerGhostClassName, segmentClassName } from '@components/ui/Button'
import { fieldLabelClassName } from '@components/ui/FieldHelp'
import { ListGroupLabel } from '@components/ui/ListGroupLabel'
import Select from '@components/ui/Select'
import { Icons } from '@icons'
import type { DocumentGeneralAccess } from '@utils/documentAccessPolicy'
import { twMerge } from '@utils/twMerge'
import { type ReactNode, useState } from 'react'

import type { InviteLinkExpiryDays, InviteLinkRole, ShareInviteLinkState } from '../types'
import {
  formatInviteLinkExpiryDays,
  getInviteLinkRolePhrase,
  INVITE_LINK_EXPIRY_OPTIONS
} from '../utils/shareConfig'
import { ShareRadioGroup } from './ShareRadioGroup'

function formatInviteExpirySummary(
  activeLink: ShareInviteLinkState['activeLink'],
  activeExpiry: InviteLinkExpiryDays
): string {
  return activeLink
    ? formatInviteLinkExpiryDays(activeLink.expiresAt)
    : `${activeExpiry} ${activeExpiry === 1 ? 'day' : 'days'}`
}

interface InviteLinkExpiryGroupProps {
  activeExpiry: InviteLinkExpiryDays
  busy: boolean
  touch?: boolean
  onSelect: (days: InviteLinkExpiryDays) => void
}

function InviteLinkExpiryGroup({
  activeExpiry,
  busy,
  touch = false,
  onSelect
}: InviteLinkExpiryGroupProps) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className={fieldLabelClassName}>Expires after</span>
      <div role="radiogroup" aria-label="Invite link expiry" className="join w-full">
        {INVITE_LINK_EXPIRY_OPTIONS.map((option) => {
          const selected = activeExpiry === option.value
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={busy}
              onClick={() => onSelect(option.value)}
              className={twMerge(
                touch
                  ? 'btn join-item min-h-11 flex-1 font-medium'
                  : 'btn btn-sm join-item flex-1 font-medium',
                segmentClassName(selected)
              )}>
              {option.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

interface InviteLinkSectionProps {
  generalAccess: DocumentGeneralAccess
  inviteLink: ShareInviteLinkState
}

/**
 * Desktop Invite link strip above General access for managers.
 * Expands on Invite only or active links, collapses on View/Comment, hides on Edit.
 */
export function InviteLinkSection({ generalAccess, inviteLink }: InviteLinkSectionProps) {
  const [expanded, setExpanded] = useState(false)

  if (inviteLink.allowedRoles.length === 0 || !inviteLink.activeRole) return null

  const isInviteOnly = generalAccess === 'invite'
  const rolePhrase = getInviteLinkRolePhrase(inviteLink.activeRole)
  const expiryText = formatInviteExpirySummary(inviteLink.activeLink, inviteLink.activeExpiry)

  if (!isInviteOnly && !inviteLink.primaryLink && !expanded) {
    return (
      <section className="border-base-300 border-t pt-3">
        <Button variant="quiet" startIcon={Icons.plus} onClick={() => setExpanded(true)}>
          Create invite link for higher access
        </Button>
      </section>
    )
  }

  // Direction C P4: on Invite only, Copy invite link holds the sole btn-primary (footer Copy link
  // is cancel). On public Can view / Can comment, footer Copy link holds btn-primary so this steps down.
  const copyVariant = inviteLink.copied ? 'success' : isInviteOnly ? 'primary' : 'cancel'

  return (
    <section
      aria-label="Invite link"
      className="border-base-300 flex flex-col gap-2.5 border-t pt-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <ListGroupLabel as="h3">Invite link</ListGroupLabel>
          <p className="text-meta text-base-content/70">
            Anyone with this link can {rolePhrase} · Expires in {expiryText}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            variant={copyVariant}
            size="sm"
            startIcon={inviteLink.copied ? Icons.check : Icons.link}
            loading={inviteLink.isCreating}
            disabled={inviteLink.busy && !inviteLink.isCreating}
            onClick={() => void inviteLink.copy()}>
            {inviteLink.copied ? 'Copied' : 'Copy invite link'}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}>
            {expanded ? 'Done' : 'Edit'}
          </Button>
        </div>
      </div>

      {expanded ? (
        <div className="bg-base-200/50 border-base-300 rounded-field flex flex-col gap-3 border p-3">
          <Select
            size="sm"
            label="Role"
            aria-label="Invite link role"
            value={inviteLink.activeRole}
            disabled={inviteLink.busy}
            onChange={(nextVal) => inviteLink.selectRole(nextVal as InviteLinkRole)}
            options={inviteLink.allowedRoles.map((opt) => ({ value: opt.value, label: opt.label }))}
          />

          <InviteLinkExpiryGroup
            activeExpiry={inviteLink.activeExpiry}
            busy={inviteLink.busy}
            onSelect={inviteLink.selectExpiry}
          />

          {inviteLink.activeLink ? (
            <div className="border-base-300 flex items-center justify-between gap-2 border-t pt-2">
              <p className="text-meta text-base-content/60">
                Resetting stops the current link from working.
              </p>
              <Button
                variant="ghost"
                size="sm"
                startIcon={Icons.sync}
                loading={inviteLink.isResetting}
                disabled={inviteLink.busy && !inviteLink.isResetting}
                className={twMerge(dangerGhostClassName, 'shrink-0')}
                onClick={inviteLink.reset}>
                Reset link
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

interface InviteLinkSheetTriggerProps {
  generalAccess: DocumentGeneralAccess
  inviteLink: ShareInviteLinkState
  onOpen: () => void
}

/** Mobile overview row opening the in-sheet Invite link drill-in subview. */
export function InviteLinkSheetTrigger({
  generalAccess,
  inviteLink,
  onOpen
}: InviteLinkSheetTriggerProps) {
  if (inviteLink.allowedRoles.length === 0 || !inviteLink.activeRole) return null

  const isInviteOnly = generalAccess === 'invite'

  if (!isInviteOnly && !inviteLink.primaryLink) {
    return (
      <section className="border-base-300 border-t pt-3">
        <button
          type="button"
          onClick={onOpen}
          className="rounded-field border-base-300 hover:bg-base-200 focus-visible:ring-primary flex min-h-11 w-full items-center justify-between gap-2 border px-3 py-2 text-left text-sm font-medium text-[var(--primary-ink)] transition-colors focus-visible:ring-2 focus-visible:outline-none">
          <span className="flex min-w-0 items-center gap-2">
            <Icons.plus size={16} className="shrink-0" aria-hidden />
            <span className="truncate">Create invite link for higher access</span>
          </span>
          <Icons.chevronRight size={16} className="text-base-content/50 shrink-0" aria-hidden />
        </button>
      </section>
    )
  }

  const rolePhrase = getInviteLinkRolePhrase(inviteLink.activeRole)
  const expiryText = formatInviteExpirySummary(inviteLink.activeLink, inviteLink.activeExpiry)

  return (
    <section className="border-base-300 flex flex-col gap-2 border-t pt-3">
      <ListGroupLabel as="h3">Invite link</ListGroupLabel>
      <button
        type="button"
        onClick={onOpen}
        className="rounded-field border-base-300 hover:bg-base-200 focus-visible:ring-primary flex min-h-11 w-full items-center justify-between gap-3 border px-3 py-2.5 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none">
        <span className="flex min-w-0 flex-1 items-center gap-2.5">
          <Icons.link size={18} className="text-base-content/70 shrink-0" aria-hidden />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-base-content text-sm font-medium">
              Anyone with this link can {rolePhrase}
            </span>
            <span className="text-meta text-base-content/60">Expires in {expiryText}</span>
          </span>
        </span>
        <Icons.chevronRight size={16} className="text-base-content/50 shrink-0" aria-hidden />
      </button>
    </section>
  )
}

interface InviteLinkSheetViewProps {
  inviteLink: ShareInviteLinkState
  leading: ReactNode
  onClose: () => void
}

/** Mobile in-sheet Invite link drill-in subview with radio cards, expiry pills, and Reset link. */
export function InviteLinkSheetView({ inviteLink, leading, onClose }: InviteLinkSheetViewProps) {
  return (
    <SheetLayout
      title="Invite link"
      leading={leading}
      onClose={onClose}
      fillHeight
      body="stack"
      footer={
        inviteLink.activeRole ? (
          <SheetFooter>
            <Button
              variant={inviteLink.copied ? 'success' : 'primary'}
              startIcon={inviteLink.copied ? Icons.check : Icons.link}
              loading={inviteLink.isCreating}
              disabled={inviteLink.busy && !inviteLink.isCreating}
              onClick={() => void inviteLink.copy()}
              className="min-h-12 w-full text-base font-semibold">
              {inviteLink.copied ? 'Copied' : 'Copy invite link'}
            </Button>
          </SheetFooter>
        ) : undefined
      }>
      {!inviteLink.activeRole ? (
        <p className="text-base-content/70 text-sm">
          Everyone with the link can already edit this document.
        </p>
      ) : (
        <>
          <div className="flex flex-col gap-1.5">
            <span className={fieldLabelClassName}>Access level</span>
            <ShareRadioGroup
              label="Invite link role"
              value={inviteLink.activeRole}
              disabled={inviteLink.busy}
              onChange={inviteLink.selectRole}
              options={inviteLink.allowedRoles}
            />
          </div>

          <InviteLinkExpiryGroup
            activeExpiry={inviteLink.activeExpiry}
            busy={inviteLink.busy}
            touch
            onSelect={inviteLink.selectExpiry}
          />

          {inviteLink.activeLink ? (
            <div className="border-base-300 flex flex-col gap-2 border-t pt-3">
              <p className="text-meta text-base-content/60">
                Resetting stops the current link from working.
              </p>
              <Button
                variant="ghost"
                startIcon={Icons.sync}
                loading={inviteLink.isResetting}
                disabled={inviteLink.busy && !inviteLink.isResetting}
                className={twMerge(dangerGhostClassName, 'min-h-11 w-full justify-start')}
                onClick={inviteLink.reset}>
                Reset link
              </Button>
            </div>
          ) : null}
        </>
      )}
    </SheetLayout>
  )
}
