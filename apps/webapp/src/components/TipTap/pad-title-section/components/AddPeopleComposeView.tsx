import { PanelSurfaceShell } from '@components/PanelSurfaceShell'
import { SheetFooter } from '@components/SheetFooter'
import { SheetLayout } from '@components/SheetLayout'
import Button from '@components/ui/Button'
import Checkbox from '@components/ui/Checkbox'
import { FieldHelp, fieldLabelClassName } from '@components/ui/FieldHelp'
import Select from '@components/ui/Select'
import Textarea from '@components/ui/Textarea'
import { Icons } from '@icons'
import type { DocumentGrantRole } from '@utils/isDocumentOwner'
import { twMerge } from '@utils/twMerge'
import {
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
  useId,
  useRef,
  useState
} from 'react'

import type { EmailChip, SendEmailInvitesResponse } from '../types'
import {
  addEmailChips,
  COLLABORATOR_ROLE_OPTIONS,
  MAX_EMAIL_INVITES_PER_REQUEST,
  parseEmailTokens
} from '../utils/shareConfig'

interface AddPeopleTriggerProps {
  variant: 'popover' | 'sheet'
  onOpen: () => void
}

/** Compact overview button that enters the two-stage Add people composer. */
export function AddPeopleTrigger({ variant, onOpen }: AddPeopleTriggerProps) {
  const isSheet = variant === 'sheet'
  return (
    <button
      type="button"
      onClick={onOpen}
      className={twMerge(
        'rounded-field border-base-300 bg-base-100 hover:bg-base-200 focus-visible:ring-primary text-base-content/70 hover:text-base-content flex w-full items-center justify-between gap-2 border px-3 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:outline-none',
        isSheet ? 'min-h-11 py-2' : 'h-9'
      )}>
      <span className="flex min-w-0 items-center gap-2">
        <Icons.userPlus size={16} className="shrink-0" aria-hidden />
        <span className="truncate">Add people by email…</span>
      </span>
      {isSheet ? (
        <Icons.chevronRight size={16} className="text-base-content/50 shrink-0" aria-hidden />
      ) : null}
    </button>
  )
}

interface AddPeopleComposeViewProps {
  variant: 'popover' | 'sheet'
  leading: ReactNode
  onCancel: () => void
  onClose: () => void
  onSend: (args: {
    emails: string[]
    role: DocumentGrantRole
    note?: string
    notify: boolean
  }) => Promise<SendEmailInvitesResponse | null>
  isSending: boolean
}

/** Two-stage Add people composer shared by desktop SharePopover and mobile ShareSheet. */
export function AddPeopleComposeView({
  variant,
  leading,
  onCancel,
  onClose,
  onSend,
  isSending
}: AddPeopleComposeViewProps) {
  const emailInputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [chips, setChips] = useState<EmailChip[]>([])
  const [draft, setDraft] = useState('')
  const [hitCap, setHitCap] = useState(false)
  const [role, setRole] = useState<DocumentGrantRole>('edit')
  const [note, setNote] = useState('')
  const [notify, setNotify] = useState(true)

  const hasInvalidChips = chips.some((chip) => !chip.valid)
  const atCap = chips.length >= MAX_EMAIL_INVITES_PER_REQUEST
  const canSubmit = !isSending && !hasInvalidChips && (chips.length > 0 || draft.trim().length > 0)

  const commitTokens = (rawTokens: string[], currentChips: EmailChip[] = chips): EmailChip[] => {
    if (rawTokens.length === 0) return currentChips
    const result = addEmailChips(currentChips, rawTokens, MAX_EMAIL_INVITES_PER_REQUEST)
    setChips(result.chips)
    if (result.hitCap) setHitCap(true)
    return result.chips
  }

  const removeChip = (id: string) => {
    setChips((prev) => prev.filter((chip) => chip.id !== id))
    setHitCap(false)
    inputRef.current?.focus()
  }

  const handleInputChange = (value: string) => {
    if (!/[,;\n]/.test(value)) {
      setDraft(value)
      return
    }
    const parts = value.split(/[,;\n]/)
    const trailing = parts.pop() ?? ''
    const tokensToCommit = parts.flatMap(parseEmailTokens)
    commitTokens(tokensToCommit)
    setDraft(trailing)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault()
      const tokens = parseEmailTokens(draft)
      if (tokens.length > 0) {
        commitTokens(tokens)
        setDraft('')
      }
      return
    }
    if (event.key === 'Backspace' && draft === '' && chips.length > 0) {
      event.preventDefault()
      setChips((prev) => prev.slice(0, -1))
      setHitCap(false)
    }
  }

  const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData('text')
    if (!pasted) return
    event.preventDefault()
    const combined = draft ? `${draft} ${pasted}` : pasted
    commitTokens(parseEmailTokens(combined))
    setDraft('')
  }

  const handleBlur = () => {
    const tokens = parseEmailTokens(draft)
    if (tokens.length > 0) {
      commitTokens(tokens)
      setDraft('')
    }
  }

  const handleSubmit = async () => {
    if (isSending) return
    let finalChips = chips
    const pendingTokens = parseEmailTokens(draft)
    if (pendingTokens.length > 0) {
      finalChips = commitTokens(pendingTokens, chips)
      setDraft('')
    }
    if (finalChips.length === 0 || finalChips.some((chip) => !chip.valid)) {
      return
    }
    try {
      const response = await onSend({
        emails: finalChips.map((chip) => chip.email),
        role,
        note: note.trim() || undefined,
        notify
      })
      if (response !== null) {
        onCancel()
      }
    } catch {
      // Mutation error toast already handled in useDocumentInvites.
    }
  }

  const isSheet = variant === 'sheet'

  const formBody = (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={emailInputId} className={fieldLabelClassName}>
            Email addresses
          </label>
          {chips.length > 0 ? (
            <span className="text-meta text-base-content/60 tabular-nums">
              {chips.length} / {MAX_EMAIL_INVITES_PER_REQUEST}
            </span>
          ) : null}
        </div>

        <div
          onClick={() => inputRef.current?.focus()}
          className={twMerge(
            'rounded-field bg-base-100 flex min-h-10 cursor-text flex-wrap items-center gap-1.5 border px-2.5 py-1.5 transition-colors',
            hasInvalidChips
              ? 'border-error focus-within:ring-error/20 focus-within:ring-2'
              : 'border-base-300 focus-within:border-primary focus-within:ring-primary/20 focus-within:ring-2'
          )}>
          {chips.map((chip) => (
            <span
              key={chip.id}
              data-testid="email-chip"
              data-invalid={chip.valid ? undefined : 'true'}
              className={twMerge(
                'badge badge-sm max-w-full gap-1 pr-1',
                chip.valid ? 'badge-soft' : 'badge-error'
              )}>
              <span className="truncate">
                <bdi>{chip.email}</bdi>
              </span>
              <button
                type="button"
                aria-label={`Remove ${chip.email}`}
                disabled={isSending}
                onClick={(event) => {
                  event.stopPropagation()
                  removeChip(chip.id)
                }}
                className="hover:bg-base-content/10 rounded-full p-0.5 focus-visible:outline-2 focus-visible:outline-current">
                <Icons.close size={12} aria-hidden />
              </button>
            </span>
          ))}
          <input
            ref={inputRef}
            id={emailInputId}
            type="text"
            inputMode="email"
            autoComplete="off"
            spellCheck={false}
            disabled={isSending}
            value={draft}
            placeholder={
              chips.length === 0
                ? 'name@example.com'
                : atCap
                  ? 'Limit reached'
                  : 'Add another email…'
            }
            aria-invalid={hasInvalidChips || undefined}
            onChange={(event) => handleInputChange(event.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onBlur={handleBlur}
            className="text-base-content placeholder:text-base-content/50 min-w-[8rem] flex-1 bg-transparent text-sm outline-none"
          />
        </div>

        {hasInvalidChips ? (
          <FieldHelp error>Fix or remove invalid email addresses before sending.</FieldHelp>
        ) : hitCap || atCap ? (
          <FieldHelp>
            You can invite up to {MAX_EMAIL_INVITES_PER_REQUEST} people at a time.
          </FieldHelp>
        ) : (
          <FieldHelp>Press Enter or comma after each email.</FieldHelp>
        )}
      </div>

      {isSheet ? (
        <div className="flex flex-col gap-1.5">
          <span className={fieldLabelClassName}>Access level</span>
          <div role="radiogroup" aria-label="Access level" className="flex flex-col gap-1.5">
            {COLLABORATOR_ROLE_OPTIONS.map((option) => {
              const selected = option.value === role
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={isSending}
                  onClick={() => setRole(option.value)}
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
      ) : (
        <Select
          size="sm"
          label="Access level"
          aria-label="Access level"
          value={role}
          disabled={isSending}
          onChange={(val) => setRole(val as DocumentGrantRole)}
          options={[...COLLABORATOR_ROLE_OPTIONS]}
        />
      )}

      <Textarea
        size="sm"
        label="Message (optional)"
        rows={2}
        maxLength={500}
        disabled={isSending}
        placeholder="Add a note…"
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />

      <Checkbox
        size="sm"
        color="primary"
        label="Notify people by email"
        checked={notify}
        disabled={isSending}
        onChange={(event) => setNotify(event.target.checked)}
        helperText={notify ? undefined : 'People without an account still receive an email invite.'}
      />
    </div>
  )

  if (isSheet) {
    return (
      <SheetLayout
        title="Add people"
        leading={leading}
        onClose={onClose}
        fillHeight
        body="stack"
        footer={
          <SheetFooter className="flex items-center gap-2">
            <Button
              variant="cancel"
              disabled={isSending}
              onClick={onCancel}
              className="min-h-12 text-base font-semibold">
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={isSending}
              disabled={!canSubmit}
              onClick={() => void handleSubmit()}
              className="min-h-12 flex-1 text-base font-semibold">
              Send invite
            </Button>
          </SheetFooter>
        }>
        {formBody}
      </SheetLayout>
    )
  }

  return (
    <PanelSurfaceShell
      variant="popover"
      title="Add people"
      leading={leading}
      onClose={onClose}
      className="max-h-[inherit]"
      footer={
        <div className="flex items-center justify-end gap-2 px-4 py-3">
          <Button variant="cancel" size="sm" disabled={isSending} onClick={onCancel}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            loading={isSending}
            disabled={!canSubmit}
            onClick={() => void handleSubmit()}>
            Send invite
          </Button>
        </div>
      }>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">{formBody}</div>
    </PanelSurfaceShell>
  )
}
