import { openConfirmDialog } from '@components/ui/dialogs/ConfirmDialog'

import { formatVersionDate } from '../helpers'

type RestoreConfirmArgs = {
  createdAt: string | undefined
  /** Versions saved after this one, or null when the active version is not in the list. */
  newerCount: number | null
  /** True while History is scoped to a single section; guards against mistaking Restore for section-only. */
  isSectionScoped?: boolean
  /** True only when desktop Copy section is mounted and enabled for the active section. */
  showCopySectionHint?: boolean
  onConfirm: () => void
  onDismiss?: () => void
}

export function openHistoryRestoreConfirm({
  createdAt,
  newerCount,
  isSectionScoped = false,
  showCopySectionHint = false,
  onConfirm,
  onDismiss
}: RestoreConfirmArgs): void {
  // A date and time is what the sidebar shows. The version number appears nowhere
  // a reader can see, so naming one here would point at nothing.
  const stamp = createdAt ? formatVersionDate(createdAt) : null
  const title = stamp
    ? isSectionScoped
      ? `Restore entire document from ${stamp.date}, ${stamp.time}?`
      : `Restore the version from ${stamp.date}, ${stamp.time}?`
    : isSectionScoped
      ? 'Restore entire document?'
      : 'Restore this version?'

  const hasNewerCount = newerCount !== null && newerCount > 0
  const newerCountLine = hasNewerCount ? (
    <p className="text-base-content/70 text-sm">
      {newerCount === 1
        ? '1 version was saved after this one.'
        : `${newerCount} versions were saved after this one.`}
    </p>
  ) : null

  const sectionWarningLine = isSectionScoped ? (
    <p className="text-sm font-medium text-[var(--warning-ink)]">
      {showCopySectionHint
        ? 'This restores the entire document, not just this section. Use Copy section to keep only this section.'
        : 'This restores the entire document, not just this section.'}
    </p>
  ) : null

  const children =
    sectionWarningLine && newerCountLine ? (
      <div className="flex flex-col gap-2">
        {sectionWarningLine}
        {newerCountLine}
      </div>
    ) : (
      (sectionWarningLine ?? newerCountLine ?? undefined)
    )

  openConfirmDialog({
    title,
    body: 'This replaces the document for everyone working in it, right now. The document you have now is saved first, so you can go back to it.',
    children,
    confirmLabel: isSectionScoped ? 'Restore entire document' : 'Restore version',
    onConfirm,
    onDismiss
  })
}
