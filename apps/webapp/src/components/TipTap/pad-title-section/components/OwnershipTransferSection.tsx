import Button from '@components/ui/Button'
import { FieldHelp, fieldLabelClassName } from '@components/ui/FieldHelp'
import Select, { type SelectOption } from '@components/ui/Select'
import { resolveDisplayName } from '@utils/avatarFace'
import { twMerge } from '@utils/twMerge'
import { useId, useState } from 'react'

import type {
  DocumentOwnershipTransfer,
  DocumentSharingGrant,
  InitiateOwnershipTransferInput,
  ShareSurfaceVariant
} from '../types'
import {
  formatGrantExpiryCountdown,
  formatShortExpiryDate,
  isValidInviteEmail
} from '../utils/shareConfig'
import { openTransferOwnershipConfirm } from './shareConfirmDialogs'

const OTHER_EMAIL_OPTION = '__other_email__'

interface PendingTransferBannerProps {
  variant: ShareSurfaceVariant
  pendingTransfer: DocumentOwnershipTransfer | null
  isOwner: boolean
  viewerId?: string
  busy: boolean
  onCancel: () => Promise<boolean>
  onAccept: () => Promise<boolean>
  onDecline: () => Promise<boolean>
}

/**
 * Pending ownership transfer strip shown only to the current owner or target recipient.
 * Uses non-primary buttons (`variant="cancel"` / `"quiet"`) to preserve the sole `btn-primary`.
 */
export function PendingTransferBanner({
  variant,
  pendingTransfer,
  isOwner,
  viewerId,
  busy,
  onCancel,
  onAccept,
  onDecline
}: PendingTransferBannerProps) {
  if (!pendingTransfer) return null
  const isRecipient = Boolean(
    !isOwner && (pendingTransfer.isRecipient || (viewerId && pendingTransfer.toUserId === viewerId))
  )
  if (!isOwner && !isRecipient) return null

  const isSheet = variant === 'sheet'
  const countdown = formatGrantExpiryCountdown(pendingTransfer.expiresAt)
  const recipientLabel = resolveDisplayName(pendingTransfer.toProfile) ?? pendingTransfer.toEmail
  const fromOwnerLabel = resolveDisplayName(pendingTransfer.fromOwnerProfile) ?? 'The owner'

  if (isOwner) {
    return (
      <section
        aria-label="Pending ownership transfer"
        className="rounded-box border-base-300 bg-base-200/40 flex items-center justify-between gap-2.5 border p-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-base-content text-sm font-medium">
            Ownership transfer pending for <bdi>{recipientLabel}</bdi>
          </span>
          <span className="text-meta text-base-content/60">
            {countdown} · You stay owner until they accept.
          </span>
        </div>
        <Button
          variant="quiet"
          size="sm"
          disabled={busy}
          className={isSheet ? 'min-h-11 shrink-0' : 'shrink-0'}
          onClick={() => void onCancel()}>
          Cancel transfer
        </Button>
      </section>
    )
  }

  return (
    <section
      aria-label="Ownership transfer offer"
      className="rounded-box border-base-300 bg-base-200/40 flex flex-col gap-2.5 border p-3">
      <div className="flex flex-col gap-0.5">
        <span className="text-base-content text-sm font-medium">
          <bdi>{fromOwnerLabel}</bdi> offered to transfer ownership to you
        </span>
        <span className="text-meta text-base-content/60">
          {countdown} · They will keep Full access if you accept.
        </span>
      </div>
      <div className="flex items-center gap-2">
        <Button
          variant="cancel"
          size="sm"
          disabled={busy}
          className={isSheet ? 'min-h-11 flex-1' : undefined}
          onClick={() => void onAccept()}>
          Accept ownership
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          className={isSheet ? 'min-h-11' : undefined}
          onClick={() => void onDecline()}>
          Decline
        </Button>
      </div>
    </section>
  )
}

export interface OwnershipTransferSettingsProps {
  variant?: ShareSurfaceVariant
  grants: readonly DocumentSharingGrant[]
  pendingTransfer: DocumentOwnershipTransfer | null
  busy: boolean
  onInitiate: (input: InitiateOwnershipTransferInput) => Promise<boolean>
  onCancel: () => Promise<boolean>
}

/** Owner-only Transfer ownership section hosted inside `ShareSettingsView`. */
export function OwnershipTransferSettingsSection({
  variant = 'popover',
  grants,
  pendingTransfer,
  busy,
  onInitiate,
  onCancel
}: OwnershipTransferSettingsProps) {
  const emailInputId = useId()
  const isSheet = variant === 'sheet'
  const [selectedTarget, setSelectedTarget] = useState<string>(
    () => grants[0]?.userId ?? OTHER_EMAIL_OPTION
  )
  const [emailDraft, setEmailDraft] = useState('')
  const [emailError, setEmailError] = useState<string | null>(null)

  const resolvedTarget =
    selectedTarget === OTHER_EMAIL_OPTION || grants.length === 0
      ? OTHER_EMAIL_OPTION
      : grants.some((g) => g.userId === selectedTarget)
        ? selectedTarget
        : grants[0].userId

  const selectOptions: SelectOption[] = [
    ...grants.map((grant) => {
      const name = resolveDisplayName(grant.profile) ?? grant.email ?? 'Unknown'
      return {
        value: grant.userId,
        label: grant.email && grant.email !== name ? `${name} (${grant.email})` : name
      }
    }),
    {
      value: OTHER_EMAIL_OPTION,
      label: 'Another email…',
      dividerBefore: grants.length > 0
    }
  ]

  const usingEmailInput = grants.length === 0 || resolvedTarget === OTHER_EMAIL_OPTION

  const handleStartTransfer = () => {
    if (busy) return
    if (usingEmailInput) {
      const trimmed = emailDraft.trim().toLowerCase()
      if (!isValidInviteEmail(trimmed)) {
        setEmailError('Enter a valid email address.')
        return
      }
      setEmailError(null)
      openTransferOwnershipConfirm({
        recipientLabel: trimmed,
        onConfirm: async () => {
          const ok = await onInitiate({ email: trimmed })
          if (ok) setEmailDraft('')
        }
      })
      return
    }

    const grant = grants.find((g) => g.userId === resolvedTarget)
    if (!grant) return
    const recipientLabel = resolveDisplayName(grant.profile) ?? grant.email ?? 'this person'
    openTransferOwnershipConfirm({
      recipientLabel,
      onConfirm: () => onInitiate({ targetUserId: grant.userId })
    })
  }

  return (
    <div className="border-base-300 flex flex-col gap-3 border-t pt-4">
      <div className="flex flex-col gap-0.5">
        <h3 className="text-base-content text-sm font-semibold">Transfer ownership</h3>
        <p className="text-base-content/60 text-meta">
          You stay owner until the recipient accepts, then keep Full access.
        </p>
      </div>

      {pendingTransfer ? (
        <div className="rounded-box border-base-300 bg-base-200/40 flex flex-col gap-2 border p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-base-content truncate text-sm font-medium">
                <bdi>
                  {resolveDisplayName(pendingTransfer.toProfile) ?? pendingTransfer.toEmail}
                </bdi>
              </span>
              <span className="text-meta text-base-content/60 truncate">
                {pendingTransfer.toEmail}
              </span>
            </div>
            <span
              title={`Expires ${formatShortExpiryDate(pendingTransfer.expiresAt)}`}
              className="badge badge-xs badge-soft shrink-0">
              {formatGrantExpiryCountdown(pendingTransfer.expiresAt)}
            </span>
          </div>
          <Button
            variant="cancel"
            size="sm"
            disabled={busy}
            className={isSheet ? 'min-h-11 self-start' : 'self-start'}
            onClick={() => void onCancel()}>
            Cancel transfer
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {grants.length > 0 ? (
            isSheet ? (
              <div role="radiogroup" aria-label="New owner" className="flex flex-col gap-1.5">
                {grants.map((grant) => {
                  const name = resolveDisplayName(grant.profile) ?? grant.email ?? 'Unknown'
                  const checked = resolvedTarget === grant.userId
                  return (
                    <button
                      key={grant.userId}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      disabled={busy}
                      onClick={() => {
                        setSelectedTarget(grant.userId)
                        setEmailError(null)
                      }}
                      className={twMerge(
                        'rounded-field flex min-h-11 items-center justify-between gap-2 border px-3 py-2 text-left text-sm transition-colors',
                        checked
                          ? 'border-primary bg-primary/10 text-base-content'
                          : 'border-base-300 bg-base-100 text-base-content/80'
                      )}>
                      <span className="truncate font-medium">
                        <bdi>{name}</bdi>
                      </span>
                      {grant.email && grant.email !== name ? (
                        <span className="text-meta text-base-content/60 truncate">
                          {grant.email}
                        </span>
                      ) : null}
                    </button>
                  )
                })}
                <button
                  type="button"
                  role="radio"
                  aria-checked={resolvedTarget === OTHER_EMAIL_OPTION}
                  disabled={busy}
                  onClick={() => setSelectedTarget(OTHER_EMAIL_OPTION)}
                  className={twMerge(
                    'rounded-field flex min-h-11 items-center border px-3 py-2 text-left text-sm transition-colors',
                    resolvedTarget === OTHER_EMAIL_OPTION
                      ? 'border-primary bg-primary/10 text-base-content font-medium'
                      : 'border-base-300 bg-base-100 text-base-content/80'
                  )}>
                  Another email…
                </button>
              </div>
            ) : (
              <Select
                size="sm"
                label="New owner"
                aria-label="New owner"
                value={resolvedTarget}
                disabled={busy}
                onChange={(val) => {
                  setSelectedTarget(val)
                  setEmailError(null)
                }}
                options={selectOptions}
              />
            )
          ) : null}

          {usingEmailInput ? (
            <div className="flex flex-col gap-1">
              <label htmlFor={emailInputId} className={fieldLabelClassName}>
                Recipient email
              </label>
              <input
                id={emailInputId}
                type="email"
                inputMode="email"
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
                placeholder="name@example.com"
                value={emailDraft}
                onChange={(event) => {
                  setEmailDraft(event.target.value)
                  setEmailError(null)
                }}
                className={twMerge(
                  'input rounded-field border-base-300 bg-base-100 w-full border text-sm',
                  isSheet ? 'min-h-11' : 'input-sm'
                )}
              />
              {emailError ? <FieldHelp error>{emailError}</FieldHelp> : null}
            </div>
          ) : null}

          <Button
            variant="cancel"
            size="sm"
            disabled={busy || (usingEmailInput && emailDraft.trim().length === 0)}
            className={isSheet ? 'min-h-11 self-start' : 'self-start'}
            onClick={handleStartTransfer}>
            Transfer ownership
          </Button>
        </div>
      )}
    </div>
  )
}
