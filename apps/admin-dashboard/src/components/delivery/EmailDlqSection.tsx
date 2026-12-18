import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { LuRotateCcw, LuTrash2 } from 'react-icons/lu'

import { SectionCard } from '@/components/cards/SectionCard'
import { type Column, DataTable } from '@/components/tables/DataTable'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { afterEmailDlqMutated } from '@/services/adminCache'
import { runEmailDlqAction } from '@/services/api'
import type { EmailDlqJob } from '@/types'
import { errorMessage, formatRelative } from '@/utils/format'

// Fallback matching server EMAIL_REPLAY_WINDOW_MS (24h Resend idempotency key minus 30m margin).
const EMAIL_REPLAY_WINDOW_MS = 24 * 60 * 60 * 1000 - 30 * 60 * 1000

function isPastReplayWindow(job: EmailDlqJob): boolean {
  if (typeof job.replayWindowExpired === 'boolean') return job.replayWindowExpired
  if (job.failureKind !== 'transient') return false
  const failedMs = job.failedAt ? Date.parse(job.failedAt) : Number.NaN
  return !Number.isFinite(failedMs) || Date.now() - failedMs >= EMAIL_REPLAY_WINDOW_MS
}

type DlqActionTarget = { kind: 'replay' | 'discard'; job: EmailDlqJob }

interface EmailDlqSectionProps {
  jobs: EmailDlqJob[]
  count: number
  loading: boolean
  fetching: boolean
  error: unknown
  queueError?: string
  onRetry: () => void
}

export function EmailDlqSection({
  jobs,
  count,
  loading,
  fetching,
  error,
  queueError,
  onRetry
}: EmailDlqSectionProps) {
  const queryClient = useQueryClient()
  const [dlqActionTarget, setDlqActionTarget] = useState<DlqActionTarget | null>(null)

  const dlqActionMutation = useMutation({
    mutationFn: ({
      kind,
      jobId,
      reason
    }: {
      kind: 'replay' | 'discard'
      jobId: string
      reason?: string
    }) => runEmailDlqAction(jobId, kind, reason),
    onSuccess: (_res, vars) => {
      toast.success(
        vars.kind === 'replay' ? 'Email job re-queued for delivery.' : 'Email DLQ entry discarded.'
      )
      setDlqActionTarget(null)
      afterEmailDlqMutated(queryClient)
    },
    onError: (err: Error) => toast.error(err.message)
  })

  const emailDlqColumns: Column<EmailDlqJob>[] = useMemo(
    () => [
      { key: 'type', header: 'Type', render: (j) => <code className="text-xs">{j.type}</code> },
      {
        key: 'failureKind',
        header: 'Kind / Code',
        render: (j) => (
          <span className="text-xs">
            {j.failureKind ?? '-'}
            {j.failureCode ? ` (${j.failureCode})` : ''}
          </span>
        )
      },
      {
        key: 'to',
        header: 'Recipient (masked)',
        render: (j) => <span className="font-mono text-xs">{j.to.join(', ') || '-'}</span>
      },
      {
        key: 'failedReason',
        header: 'Reason',
        render: (j) => (
          <span
            className="block max-w-sm truncate text-xs text-[var(--error-ink)]"
            title={j.failedReason ?? ''}>
            {j.failedReason || '-'}
          </span>
        )
      },
      {
        key: 'failedAt',
        header: 'Failed',
        align: 'right',
        className: 'whitespace-nowrap text-xs text-base-content/60',
        render: (j) => (j.failedAt ? formatRelative(j.failedAt) : '-')
      },
      {
        key: 'actions',
        header: 'Actions',
        align: 'right',
        className: 'whitespace-nowrap',
        render: (j) => (
          <div className="inline-flex items-center gap-1.5">
            <button
              type="button"
              disabled={!j.id}
              onClick={() => setDlqActionTarget({ kind: 'replay', job: j })}
              className="btn btn-outline btn-xs gap-1">
              <LuRotateCcw className="h-3 w-3" aria-hidden />
              Replay
            </button>
            <button
              type="button"
              disabled={!j.id}
              onClick={() => setDlqActionTarget({ kind: 'discard', job: j })}
              className="btn btn-ghost btn-xs gap-1 text-[var(--error-ink)]">
              <LuTrash2 className="h-3 w-3" aria-hidden />
              Discard
            </button>
          </div>
        )
      }
    ],
    []
  )

  const replayWarning =
    dlqActionTarget?.kind === 'replay' && isPastReplayWindow(dlqActionTarget.job)

  return (
    <>
      <SectionCard className="space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold">Email DLQ</h2>
            <p className="text-base-content/60 text-meta">
              Parked email jobs with masked recipients. Replay re-queues with the original job ID.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {count > 0 && (
              <span className="text-base-content/60 text-meta tabular-nums">
                Showing {jobs.length.toLocaleString()} of {count.toLocaleString()}
              </span>
            )}
            <span className="badge badge-sm badge-ghost tabular-nums">
              {count.toLocaleString()} parked
            </span>
          </div>
        </div>

        {error ? (
          <ErrorBanner
            message={errorMessage(error, 'Failed to load email dead-letter queue.')}
            onRetry={onRetry}
          />
        ) : null}

        {queueError && <ErrorBanner tone="warning" message={queueError} />}

        <DataTable
          columns={emailDlqColumns}
          data={jobs}
          loading={loading}
          fetching={fetching}
          rowKey={(j) => `${j.id}-${j.timestamp}`}
          emptyMessage="Email dead-letter queue is empty."
        />
      </SectionCard>

      <ConfirmDialog
        isOpen={dlqActionTarget !== null}
        onClose={() => setDlqActionTarget(null)}
        onConfirm={(reason) => {
          if (!dlqActionTarget?.job.id) return
          dlqActionMutation.mutate({
            kind: dlqActionTarget.kind,
            jobId: dlqActionTarget.job.id,
            reason
          })
        }}
        title={
          dlqActionTarget?.kind === 'replay' ? 'Replay email DLQ entry' : 'Discard email DLQ entry'
        }
        description={
          dlqActionTarget?.kind === 'replay' ? (
            <div className="space-y-2">
              <p>
                Re-enqueue job{' '}
                <code className="bg-base-200 rounded px-1 py-0.5 font-mono text-xs">
                  {dlqActionTarget.job.id}
                </code>{' '}
                ({dlqActionTarget.job.to.join(', ') || 'masked recipient'}) with its original job ID
                and remove it from the dead-letter queue.
              </p>
              {replayWarning && (
                <p className="text-xs text-[var(--warning-ink)]">
                  Warning: this transient failure is older than 23.5 hours. The provider&apos;s
                  idempotency key may have expired, so replaying could send a duplicate email.
                </p>
              )}
            </div>
          ) : (
            <p>
              Permanently remove job{' '}
              <code className="bg-base-200 rounded px-1 py-0.5 font-mono text-xs">
                {dlqActionTarget?.job.id}
              </code>{' '}
              from the email dead-letter queue without resending it.
            </p>
          )
        }
        confirmLabel={dlqActionTarget?.kind === 'replay' ? 'Replay email' : 'Discard job'}
        confirmTone={dlqActionTarget?.kind === 'replay' ? 'primary' : 'error'}
        showReasonInput
        isPending={dlqActionMutation.isPending}
      />
    </>
  )
}
