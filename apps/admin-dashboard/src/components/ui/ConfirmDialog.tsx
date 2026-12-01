import {
  FloatingFocusManager,
  FloatingOverlay,
  FloatingPortal,
  useDismiss,
  useFloating,
  useInteractions,
  useRole
} from '@floating-ui/react'
import { type ReactNode, useEffect, useId, useState } from 'react'
import { LuX } from 'react-icons/lu'

interface ConfirmDialogProps {
  isOpen: boolean
  onClose: () => void
  onConfirm: (reason?: string) => void
  title: string
  description?: ReactNode
  impact?: ReactNode
  confirmLabel: string
  confirmTone?: 'primary' | 'warning' | 'error'
  /** Tier 3 safety gate: user must type this exact phrase to enable the confirm button. */
  requireTypedText?: string
  requireTypedLabel?: string
  /** Optional audit reason input stored in structured Loki logs. */
  showReasonInput?: boolean
  reasonPlaceholder?: string
  isPending?: boolean
  confirmDisabled?: boolean
}

export function ConfirmDialog({
  isOpen,
  onClose,
  onConfirm,
  title,
  description,
  impact,
  confirmLabel,
  confirmTone = 'primary',
  requireTypedText,
  requireTypedLabel,
  showReasonInput = false,
  reasonPlaceholder = 'Optional reason for the audit log',
  isPending = false,
  confirmDisabled = false
}: ConfirmDialogProps) {
  const titleId = useId()
  const descId = useId()
  const [typed, setTyped] = useState('')
  const [reason, setReason] = useState('')

  useEffect(() => {
    if (!isOpen) {
      setTyped('')
      setReason('')
    }
  }, [isOpen])

  const { refs, context } = useFloating({
    open: isOpen,
    onOpenChange: (next) => {
      if (!next && !isPending) onClose()
    }
  })

  const dismiss = useDismiss(context, {
    outsidePressEvent: 'mousedown',
    enabled: !isPending
  })
  const role = useRole(context, { role: 'dialog' })
  const { getFloatingProps } = useInteractions([dismiss, role])

  if (!isOpen) return null

  const typedMatches = !requireTypedText || typed.trim() === requireTypedText
  const canConfirm = typedMatches && !isPending && !confirmDisabled

  const btnTone =
    confirmTone === 'error'
      ? 'btn-error'
      : confirmTone === 'warning'
        ? 'btn-warning'
        : 'btn-primary'

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!canConfirm) return
    const trimmedReason = reason.trim()
    onConfirm(trimmedReason ? trimmedReason : undefined)
  }

  return (
    <FloatingPortal>
      <FloatingOverlay
        lockScroll
        className="z-50 flex items-center justify-center bg-[var(--modal-scrim)] p-4">
        <FloatingFocusManager context={context} modal>
          <div
            ref={refs.setFloating}
            aria-labelledby={titleId}
            aria-describedby={description ? descId : undefined}
            className="bg-base-100 border-base-300 rounded-box w-full max-w-lg border shadow-[var(--shadow-overlay)] outline-none"
            {...getFloatingProps()}>
            <form onSubmit={handleSubmit}>
              <div className="border-base-300 flex items-start justify-between gap-4 border-b px-5 py-4">
                <h2 id={titleId} className="text-base font-semibold">
                  {title}
                </h2>
                <button
                  type="button"
                  onClick={onClose}
                  disabled={isPending}
                  aria-label="Close dialog"
                  className="btn btn-ghost btn-xs btn-square -mr-1">
                  <LuX className="h-4 w-4" aria-hidden />
                </button>
              </div>

              <div className="space-y-4 px-5 py-4 text-sm">
                {description && (
                  <div id={descId} className="text-base-content/80">
                    {description}
                  </div>
                )}

                {impact && (
                  <div className="bg-base-200 border-base-300 rounded-field border p-3 text-sm">
                    {impact}
                  </div>
                )}

                {showReasonInput && (
                  <label className="block space-y-1.5">
                    <span className="text-base-content/70 text-meta block font-medium">
                      Reason (optional)
                    </span>
                    <input
                      type="text"
                      maxLength={300}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder={reasonPlaceholder}
                      disabled={isPending}
                      className="input input-sm w-full"
                    />
                  </label>
                )}

                {requireTypedText && (
                  <label className="block space-y-1.5">
                    <span className="text-base-content/80 block text-sm">
                      {requireTypedLabel ?? (
                        <>
                          Type{' '}
                          <code className="bg-base-200 rounded px-1.5 py-0.5 font-mono text-xs">
                            {requireTypedText}
                          </code>{' '}
                          to confirm
                        </>
                      )}
                    </span>
                    <input
                      type="text"
                      value={typed}
                      onChange={(e) => setTyped(e.target.value)}
                      placeholder={requireTypedText}
                      autoComplete="off"
                      spellCheck={false}
                      disabled={isPending}
                      className="input input-sm w-full font-mono"
                    />
                  </label>
                )}
              </div>

              <div className="border-base-300 flex items-center justify-end gap-2 border-t px-5 py-3">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={isPending}
                  className="btn btn-outline btn-sm">
                  Cancel
                </button>
                <button type="submit" disabled={!canConfirm} className={`btn btn-sm ${btnTone}`}>
                  {isPending && <span className="loading loading-spinner loading-xs" />}
                  {confirmLabel}
                </button>
              </div>
            </form>
          </div>
        </FloatingFocusManager>
      </FloatingOverlay>
    </FloatingPortal>
  )
}
