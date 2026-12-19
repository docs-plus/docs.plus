import Button from '@components/ui/Button'
import { DialogActions, ModalBody, ModalDescription, ModalHeading } from '@components/ui/Dialog'
import { FieldHelp, fieldLabelClassName } from '@components/ui/FieldHelp'
import { useStore } from '@stores'
import { createElement, type FormEvent, useId, useState } from 'react'

import {
  buildLocalEndOfDayExpiryIso,
  buildPresetExpiryIso,
  formatGrantExpiryCountdown,
  formatLocalDateInputValue,
  formatShortExpiryDate,
  getGrantExpiryDateBounds,
  GRANT_EXPIRY_PRESETS
} from '../utils/shareConfig'

function initialDateInputValue(
  currentExpiresAt: string | null | undefined,
  min: string,
  max: string
): string {
  if (currentExpiresAt) {
    const parsed = new Date(currentExpiresAt)
    if (!Number.isNaN(parsed.getTime())) {
      const formatted = formatLocalDateInputValue(parsed)
      if (formatted >= min && formatted <= max) return formatted
    }
  }
  const weekAhead = new Date(Date.now() + 7 * 86_400_000)
  const defaultVal = formatLocalDateInputValue(weekAhead)
  if (defaultVal >= min && defaultVal <= max) return defaultVal
  return min
}

interface CustomGrantExpiryDialogBodyProps {
  personName: string
  currentExpiresAt?: string | null
  onSave: (expiresAt: string | null) => Promise<boolean>
}

function CustomGrantExpiryDialogBody({
  personName,
  currentExpiresAt,
  onSave
}: CustomGrantExpiryDialogBodyProps) {
  const closeDialog = useStore((state) => state.closeDialog)
  const inputId = useId()
  const { min, max } = getGrantExpiryDateBounds()
  const [dateValue, setDateValue] = useState(() =>
    initialDateInputValue(currentExpiresAt, min, max)
  )
  const [errorText, setErrorText] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const saveExpiry = async (value: string | null) => {
    if (saving) return
    setSaving(true)
    setErrorText(null)
    try {
      const ok = await onSave(value)
      if (ok) closeDialog()
    } finally {
      setSaving(false)
    }
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (saving) return
    const iso = buildLocalEndOfDayExpiryIso(dateValue)
    if (!iso) {
      setErrorText('Choose a date between tomorrow and 365 days from now.')
      return
    }
    await saveExpiry(iso)
  }

  return (
    <ModalBody>
      <div className="flex flex-col gap-1">
        <ModalHeading>Set access expiration</ModalHeading>
        <ModalDescription>
          Choose when <bdi>{personName}</bdi>&apos;s direct access should end (at 11:59 PM local
          time).
        </ModalDescription>
      </div>

      <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={inputId} className={fieldLabelClassName}>
            Expiration date
          </label>
          <input
            id={inputId}
            type="date"
            min={min}
            max={max}
            disabled={saving}
            value={dateValue}
            onChange={(event) => {
              setDateValue(event.target.value)
              setErrorText(null)
            }}
            className="input input-sm rounded-field border-base-300 bg-base-100 w-full border text-sm"
          />
          {errorText ? (
            <FieldHelp error>{errorText}</FieldHelp>
          ) : (
            <FieldHelp>
              Direct access expires automatically between 1 and 365 days from today.
            </FieldHelp>
          )}
        </div>

        <DialogActions>
          {currentExpiresAt ? (
            <Button
              type="button"
              variant="ghost"
              disabled={saving}
              className="mr-auto"
              onClick={() => void saveExpiry(null)}>
              Remove expiration
            </Button>
          ) : null}
          <Button type="button" variant="cancel" disabled={saving} onClick={closeDialog}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={saving} disabled={saving}>
            Save
          </Button>
        </DialogActions>
      </form>
    </ModalBody>
  )
}

/** Opens the desktop custom grant expiration date dialog in GlobalDialog. */
export function openCustomGrantExpiryDialog(args: CustomGrantExpiryDialogBodyProps): void {
  useStore.getState().openDialog(createElement(CustomGrantExpiryDialogBody, args), { size: 'sm' })
}

interface MobileGrantExpirySectionProps {
  currentExpiresAt?: string | null
  disabled: boolean
  onUpdateExpiry: (expiresAt: string | null) => Promise<boolean>
}

/** Inline expiration presets and custom date picker for mobile `ShareSheet` `'personAccess'` view. */
export function MobileGrantExpirySection({
  currentExpiresAt,
  disabled,
  onUpdateExpiry
}: MobileGrantExpirySectionProps) {
  const inputId = useId()
  const { min, max } = getGrantExpiryDateBounds()
  const [customDate, setCustomDate] = useState(() =>
    initialDateInputValue(currentExpiresAt, min, max)
  )
  const [errorText, setErrorText] = useState<string | null>(null)

  const handleApplyCustom = async () => {
    const iso = buildLocalEndOfDayExpiryIso(customDate)
    if (!iso) {
      setErrorText('Choose a date between tomorrow and 365 days from now.')
      return
    }
    setErrorText(null)
    await onUpdateExpiry(iso)
  }

  return (
    <div className="border-base-300 flex flex-col gap-2.5 border-t pt-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-base-content text-sm font-semibold">Access expires</span>
        <span className="text-meta text-base-content/60">
          {currentExpiresAt
            ? `${formatGrantExpiryCountdown(currentExpiresAt)} · ${formatShortExpiryDate(currentExpiresAt)}`
            : 'Never'}
        </span>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {GRANT_EXPIRY_PRESETS.map((preset) => (
          <Button
            key={preset.days}
            variant="cancel"
            size="sm"
            disabled={disabled}
            className="min-h-11"
            onClick={() => void onUpdateExpiry(buildPresetExpiryIso(preset.days))}>
            {preset.label}
          </Button>
        ))}
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={inputId} className={fieldLabelClassName}>
          Custom date
        </label>
        <div className="flex items-center gap-2">
          <input
            id={inputId}
            type="date"
            aria-label="Custom expiration date"
            min={min}
            max={max}
            disabled={disabled}
            value={customDate}
            onChange={(event) => {
              setCustomDate(event.target.value)
              setErrorText(null)
            }}
            className="input rounded-field border-base-300 bg-base-100 min-h-11 flex-1 border text-sm"
          />
          <Button
            variant="cancel"
            disabled={disabled}
            className="min-h-11 shrink-0"
            onClick={() => void handleApplyCustom()}>
            Apply
          </Button>
        </div>
        {errorText ? <FieldHelp error>{errorText}</FieldHelp> : null}
      </div>

      {currentExpiresAt ? (
        <Button
          variant="quiet"
          disabled={disabled}
          className="min-h-11 self-start"
          onClick={() => void onUpdateExpiry(null)}>
          Remove expiration
        </Button>
      ) : null}
    </div>
  )
}
