import { SheetFooter } from '@components/SheetFooter'
import { SheetLayout } from '@components/SheetLayout'
import Button, { dangerGhostClassName, segmentClassName } from '@components/ui/Button'
import { fieldLabelClassName } from '@components/ui/FieldHelp'
import { ListGroupLabel } from '@components/ui/ListGroupLabel'
import Select from '@components/ui/Select'
import { Icons } from '@icons'
import type { DocumentGeneralAccess } from '@utils/isDocumentOwner'
import { twMerge } from '@utils/twMerge'
import { type ReactNode, useEffect, useRef, useState } from 'react'

import type { useDocumentInvites } from '../hooks/useDocumentInvites'
import type { DocumentInviteLink, InviteLinkExpiryDays, InviteLinkRole } from '../types'
import {
  DEFAULT_INVITE_LINK_EXPIRY_DAYS,
  findInviteLinkByRole,
  formatInviteLinkExpiryDays,
  getAllowedInviteLinkRoles,
  getInviteLinkRolePhrase,
  inferInviteLinkExpiryDays,
  INVITE_LINK_EXPIRY_OPTIONS,
  pickPrimaryInviteLink
} from '../utils/shareConfig'

type InvitesController = ReturnType<typeof useDocumentInvites>

function useTransientCopied(durationMs = 2000) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  const trigger = () => {
    setCopied(true)
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => setCopied(false), durationMs)
  }

  return { copied, trigger }
}

interface InviteLinkSectionProps {
  generalAccess: DocumentGeneralAccess
  inviteLinks: readonly DocumentInviteLink[] | undefined
  invites: InvitesController
}

/**
 * Desktop Invite link strip above General access for managers.
 * Expands on Invite only or active links, collapses on View/Comment, hides on Edit.
 */
export function InviteLinkSection({ generalAccess, inviteLinks, invites }: InviteLinkSectionProps) {
  const allowedRoles = getAllowedInviteLinkRoles(generalAccess)
  const primaryLink = pickPrimaryInviteLink(inviteLinks, generalAccess)
  const [selectedRole, setSelectedRole] = useState<InviteLinkRole | null>(null)
  const [draftExpiry, setDraftExpiry] = useState<InviteLinkExpiryDays>(
    DEFAULT_INVITE_LINK_EXPIRY_DAYS
  )
  const [expanded, setExpanded] = useState(false)
  const { copied, trigger: triggerCopied } = useTransientCopied()

  if (allowedRoles.length === 0) return null

  const isInviteOnly = generalAccess === 'invite'
  const activeRole: InviteLinkRole =
    selectedRole && allowedRoles.some((opt) => opt.value === selectedRole)
      ? selectedRole
      : (primaryLink?.role ?? allowedRoles[0].value)
  const activeLink = findInviteLinkByRole(inviteLinks, generalAccess, activeRole)
  const activeExpiry: InviteLinkExpiryDays = activeLink
    ? inferInviteLinkExpiryDays(activeLink.expiresAt)
    : draftExpiry

  const rolePhrase = getInviteLinkRolePhrase(activeRole)
  const expiryText = activeLink
    ? formatInviteLinkExpiryDays(activeLink.expiresAt)
    : `${activeExpiry} ${activeExpiry === 1 ? 'day' : 'days'}`

  const handleCopy = async () => {
    const ok = await invites.copyOrCreateInviteLink({
      generalAccess,
      inviteLinks,
      preferredRole: activeRole,
      expiryDays: activeExpiry
    })
    if (ok) triggerCopied()
  }

  const handleRoleChange = (nextVal: string) => {
    const nextRole = nextVal as InviteLinkRole
    if (nextRole === activeRole) return
    setSelectedRole(nextRole)
    if (primaryLink && !findInviteLinkByRole(inviteLinks, generalAccess, nextRole)) {
      void invites.createInviteLink({ role: nextRole, expiryDays: activeExpiry }).catch(() => {})
    }
  }

  const handleExpiryChange = (days: InviteLinkExpiryDays) => {
    setDraftExpiry(days)
    if (activeLink) {
      void invites.updateInviteLinkExpiry(activeRole, days).catch(() => {})
    }
  }

  const handleReset = () => {
    if (!activeLink) return
    void invites.resetInviteLink(activeRole, activeExpiry).catch(() => {})
  }

  if (!isInviteOnly && !primaryLink && !expanded) {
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
  const copyVariant = copied ? 'success' : isInviteOnly ? 'primary' : 'cancel'
  const busy =
    invites.isCreatingInviteLink ||
    invites.isUpdatingInviteLinkExpiry ||
    invites.isResettingInviteLink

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
            startIcon={copied ? Icons.check : Icons.link}
            loading={invites.isCreatingInviteLink}
            disabled={busy && !invites.isCreatingInviteLink}
            onClick={() => void handleCopy()}>
            {copied ? 'Copied' : 'Copy invite link'}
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
            value={activeRole}
            disabled={busy}
            onChange={handleRoleChange}
            options={allowedRoles.map((opt) => ({ value: opt.value, label: opt.label }))}
          />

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
                    onClick={() => handleExpiryChange(option.value)}
                    className={twMerge(
                      'btn btn-sm join-item flex-1 font-medium',
                      segmentClassName(selected)
                    )}>
                    {option.label}
                  </button>
                )
              })}
            </div>
          </div>

          {activeLink ? (
            <div className="border-base-300 flex items-center justify-between gap-2 border-t pt-2">
              <p className="text-meta text-base-content/60">
                Resetting stops the current link from working.
              </p>
              <Button
                variant="ghost"
                size="sm"
                startIcon={Icons.sync}
                loading={invites.isResettingInviteLink}
                disabled={busy && !invites.isResettingInviteLink}
                className={twMerge(dangerGhostClassName, 'shrink-0')}
                onClick={handleReset}>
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
  inviteLinks: readonly DocumentInviteLink[] | undefined
  onOpen: () => void
}

/** Mobile overview row opening the in-sheet Invite link drill-in subview. */
export function InviteLinkSheetTrigger({
  generalAccess,
  inviteLinks,
  onOpen
}: InviteLinkSheetTriggerProps) {
  const allowedRoles = getAllowedInviteLinkRoles(generalAccess)
  if (allowedRoles.length === 0) return null

  const primaryLink = pickPrimaryInviteLink(inviteLinks, generalAccess)
  const isInviteOnly = generalAccess === 'invite'

  if (!isInviteOnly && !primaryLink) {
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

  const role = primaryLink?.role ?? allowedRoles[0].value
  const rolePhrase = getInviteLinkRolePhrase(role)
  const expiryText = primaryLink
    ? formatInviteLinkExpiryDays(primaryLink.expiresAt)
    : `${DEFAULT_INVITE_LINK_EXPIRY_DAYS} days`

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
  generalAccess: DocumentGeneralAccess
  inviteLinks: readonly DocumentInviteLink[] | undefined
  invites: InvitesController
  leading: ReactNode
  onClose: () => void
}

/** Mobile in-sheet Invite link drill-in subview with radio cards, expiry pills, and Reset link. */
export function InviteLinkSheetView({
  generalAccess,
  inviteLinks,
  invites,
  leading,
  onClose
}: InviteLinkSheetViewProps) {
  const allowedRoles = getAllowedInviteLinkRoles(generalAccess)
  const primaryLink = pickPrimaryInviteLink(inviteLinks, generalAccess)
  const [selectedRole, setSelectedRole] = useState<InviteLinkRole | null>(null)
  const [draftExpiry, setDraftExpiry] = useState<InviteLinkExpiryDays>(
    DEFAULT_INVITE_LINK_EXPIRY_DAYS
  )
  const { copied, trigger: triggerCopied } = useTransientCopied()

  const activeRole: InviteLinkRole | null =
    allowedRoles.length === 0
      ? null
      : selectedRole && allowedRoles.some((opt) => opt.value === selectedRole)
        ? selectedRole
        : (primaryLink?.role ?? allowedRoles[0].value)

  const activeLink = activeRole
    ? findInviteLinkByRole(inviteLinks, generalAccess, activeRole)
    : null
  const activeExpiry: InviteLinkExpiryDays = activeLink
    ? inferInviteLinkExpiryDays(activeLink.expiresAt)
    : draftExpiry

  const busy =
    invites.isCreatingInviteLink ||
    invites.isUpdatingInviteLinkExpiry ||
    invites.isResettingInviteLink

  const handleCopy = async () => {
    if (!activeRole) return
    const ok = await invites.copyOrCreateInviteLink({
      generalAccess,
      inviteLinks,
      preferredRole: activeRole,
      expiryDays: activeExpiry
    })
    if (ok) triggerCopied()
  }

  return (
    <SheetLayout
      title="Invite link"
      leading={leading}
      onClose={onClose}
      fillHeight
      body="stack"
      footer={
        activeRole ? (
          <SheetFooter>
            <Button
              variant={copied ? 'success' : 'primary'}
              startIcon={copied ? Icons.check : Icons.link}
              loading={invites.isCreatingInviteLink}
              disabled={busy && !invites.isCreatingInviteLink}
              onClick={() => void handleCopy()}
              className="min-h-12 w-full text-base font-semibold">
              {copied ? 'Copied' : 'Copy invite link'}
            </Button>
          </SheetFooter>
        ) : undefined
      }>
      {!activeRole ? (
        <p className="text-base-content/70 text-sm">
          Everyone with the link can already edit this document.
        </p>
      ) : (
        <>
          <div className="flex flex-col gap-1.5">
            <span className={fieldLabelClassName}>Access level</span>
            <div role="radiogroup" aria-label="Invite link role" className="flex flex-col gap-1.5">
              {allowedRoles.map((option) => {
                const selected = option.value === activeRole
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={busy}
                    onClick={() => {
                      if (selected) return
                      setSelectedRole(option.value)
                      if (
                        primaryLink &&
                        !findInviteLinkByRole(inviteLinks, generalAccess, option.value)
                      ) {
                        void invites
                          .createInviteLink({ role: option.value, expiryDays: activeExpiry })
                          .catch(() => {})
                      }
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
          </div>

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
                    onClick={() => {
                      setDraftExpiry(option.value)
                      if (activeLink) {
                        void invites
                          .updateInviteLinkExpiry(activeRole, option.value)
                          .catch(() => {})
                      }
                    }}
                    className={twMerge(
                      'btn join-item min-h-11 flex-1 font-medium',
                      segmentClassName(selected)
                    )}>
                    {option.label}
                  </button>
                )
              })}
            </div>
          </div>

          {activeLink ? (
            <div className="border-base-300 flex flex-col gap-2 border-t pt-3">
              <p className="text-meta text-base-content/60">
                Resetting stops the current link from working.
              </p>
              <Button
                variant="ghost"
                startIcon={Icons.sync}
                loading={invites.isResettingInviteLink}
                disabled={busy && !invites.isResettingInviteLink}
                className={twMerge(dangerGhostClassName, 'min-h-11 w-full justify-start')}
                onClick={() =>
                  void invites.resetInviteLink(activeRole, activeExpiry).catch(() => {})
                }>
                Reset link
              </Button>
            </div>
          ) : null}
        </>
      )}
    </SheetLayout>
  )
}
