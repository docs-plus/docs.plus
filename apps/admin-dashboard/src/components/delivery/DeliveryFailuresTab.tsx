import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { LuBellOff, LuTrash2 } from 'react-icons/lu'

import { MetricTile } from '@/components/cards/MetricTile'
import { SectionCard } from '@/components/cards/SectionCard'
import { BulkActionBar } from '@/components/tables/BulkActionBar'
import { type Column, DataTable } from '@/components/tables/DataTable'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { useBulkSelection } from '@/hooks/useBulkSelection'
import {
  deleteInactiveSubscriptions,
  disableFailedSubscriptions,
  fetchAuditFailedSubscriptions,
  fetchDLQContents,
  fetchEmailBounces
} from '@/services/api'
import type {
  AuditFailedSubscription,
  DeliverySummaryResponse,
  EmailBounce,
  EmailDlqJob,
  PushDlqJob
} from '@/types'
import { formatRelative } from '@/utils/format'

const EMPTY_FAILED_SUBS: AuditFailedSubscription[] = []
const getSubId = (s: AuditFailedSubscription) => s.subscription_id

const formatRate = (rate: number | null | undefined): string =>
  rate === null || rate === undefined ? '--' : `${rate}%`

interface DeliveryFailuresTabProps {
  summary: DeliverySummaryResponse | undefined
  summaryLoading: boolean
}

export function DeliveryFailuresTab({ summary, summaryLoading }: DeliveryFailuresTabProps) {
  const queryClient = useQueryClient()
  const [bounceType, setBounceType] = useState('')
  const [bounceDays, setBounceDays] = useState(30)
  const [disableDialogOpen, setDisableDialogOpen] = useState(false)
  const [deleteInactiveOpen, setDeleteInactiveOpen] = useState(false)

  const failedSubsQuery = useQuery({
    queryKey: ['admin', 'delivery', 'failed-subs'],
    queryFn: () => fetchAuditFailedSubscriptions(0, 100),
    placeholderData: keepPreviousData
  })

  const bouncesQuery = useQuery({
    queryKey: ['admin', 'delivery', 'bounces', { bounceType, bounceDays }],
    queryFn: () =>
      fetchEmailBounces({ bounceType: bounceType || undefined, days: bounceDays, limit: 100 }),
    placeholderData: keepPreviousData
  })

  const dlqQuery = useQuery({
    queryKey: ['admin', 'delivery', 'dlq'],
    queryFn: () => fetchDLQContents(25)
  })

  const failedSubs = failedSubsQuery.data ?? EMPTY_FAILED_SUBS
  const subBulk = useBulkSelection(failedSubs, getSubId)

  const disableSubsMutation = useMutation({
    mutationFn: (reason?: string) =>
      disableFailedSubscriptions(1, '%', [...subBulk.selectedIds], reason),
    onSuccess: (res) => {
      toast.success(`Disabled ${res.disabled_count} subscription(s).`)
      setDisableDialogOpen(false)
      subBulk.clearSelection()
      void queryClient.invalidateQueries({ queryKey: ['admin', 'delivery'] })
    },
    onError: (err: Error) => toast.error(err.message)
  })

  const deleteInactiveMutation = useMutation({
    mutationFn: (reason?: string) => deleteInactiveSubscriptions(undefined, reason),
    onSuccess: (res) => {
      toast.success(`Deleted ${res.deleted_count} inactive subscription row(s).`)
      setDeleteInactiveOpen(false)
      void queryClient.invalidateQueries({ queryKey: ['admin', 'delivery'] })
    },
    onError: (err: Error) => toast.error(err.message)
  })

  const failedSubColumns: Column<AuditFailedSubscription>[] = useMemo(
    () => [
      {
        key: 'select',
        header: (
          <input
            type="checkbox"
            aria-label="Select all failed push subscriptions"
            className="checkbox checkbox-xs"
            checked={subBulk.isAllSelected}
            ref={(el) => {
              if (el) el.indeterminate = subBulk.isPartialSelected
            }}
            onChange={subBulk.toggleAll}
          />
        ),
        render: (s) => (
          <input
            type="checkbox"
            aria-label={`Select subscription ${s.subscription_id}`}
            className="checkbox checkbox-xs"
            checked={subBulk.isSelected(s.subscription_id)}
            onChange={() => subBulk.toggleItem(s.subscription_id)}
          />
        )
      },
      {
        key: 'user',
        header: 'User',
        render: (s) => (
          <div className="min-w-0">
            <div className="max-w-44 truncate text-xs font-medium">
              {s.username || s.user_email || s.user_id.slice(0, 8)}
            </div>
            <div className="text-base-content/55 text-[11px]">{s.platform}</div>
          </div>
        )
      },
      {
        key: 'error_category',
        header: 'Category',
        render: (s) => <span className="badge badge-xs badge-warning">{s.error_category}</span>
      },
      {
        key: 'last_error',
        header: 'Last error',
        render: (s) => (
          <span
            className="text-base-content/75 block max-w-xs truncate text-xs"
            title={s.last_error ?? ''}>
            {s.last_error || '-'}
          </span>
        )
      },
      { key: 'failed_count', header: 'Failures', align: 'right', render: (s) => s.failed_count },
      {
        key: 'is_active',
        header: 'State',
        render: (s) => (
          <span className={`badge badge-xs ${s.is_active ? 'badge-warning' : 'badge-ghost'}`}>
            {s.is_active ? 'Active' : 'Inactive'}
          </span>
        )
      }
    ],
    [subBulk]
  )

  const bounceColumns: Column<EmailBounce>[] = useMemo(
    () => [
      {
        key: 'email',
        header: 'Recipient',
        render: (b) => <span className="text-xs font-medium">{b.email}</span>
      },
      {
        key: 'bounce_type',
        header: 'Type',
        render: (b) => (
          <span
            className={`badge badge-xs ${
              b.bounce_type === 'hard' || b.bounce_type === 'complaint'
                ? 'badge-error'
                : 'badge-warning'
            }`}>
            {b.bounce_type}
          </span>
        )
      },
      {
        key: 'reason',
        header: 'Reason',
        render: (b) => (
          <span
            className="text-base-content/75 block max-w-sm truncate text-xs"
            title={b.reason ?? ''}>
            {b.reason || '-'}
          </span>
        )
      },
      {
        key: 'bounced_at',
        header: 'When',
        align: 'right',
        className: 'whitespace-nowrap text-xs text-base-content/65',
        render: (b) => formatRelative(b.bounced_at)
      }
    ],
    []
  )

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
        className: 'whitespace-nowrap text-xs text-base-content/65',
        render: (j) => (j.failedAt ? formatRelative(j.failedAt) : '-')
      }
    ],
    []
  )

  const pushDlqColumns: Column<PushDlqJob>[] = useMemo(
    () => [
      {
        key: 'notificationType',
        header: 'Notification',
        render: (j) => <code className="text-xs">{j.notificationType ?? j.type}</code>
      },
      {
        key: 'userId',
        header: 'User ID',
        render: (j) => <span className="font-mono text-xs">{j.userId?.slice(0, 8) ?? '-'}</span>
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
        className: 'whitespace-nowrap text-xs text-base-content/65',
        render: (j) => (j.failedAt ? formatRelative(j.failedAt) : '-')
      }
    ],
    []
  )

  const totalDlq = (dlqQuery.data?.email.count ?? 0) + (dlqQuery.data?.push.count ?? 0)

  return (
    <>
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <MetricTile
            label="Push delivery rate"
            value={formatRate(summary?.health?.push.delivery_rate)}
            meta={
              summary?.health
                ? `${summary.health.push.failed_subscriptions} active with errors`
                : undefined
            }
            loading={summaryLoading}
          />
          <MetricTile
            label="Auto-deactivated expired"
            value={summary?.health?.push.auto_deactivated_expired ?? 0}
            meta="Read-only expired tokens"
            loading={summaryLoading}
          />
          <MetricTile
            label="Email delivery rate"
            value={formatRate(summary?.health?.email.delivery_rate)}
            meta={
              summary?.health
                ? `${summary.health.email.hard_bounces} hard bounces · ${summary.health.email.complaints} complaints`
                : undefined
            }
            loading={summaryLoading}
          />
          <MetricTile
            label="Dead-letter queues"
            value={totalDlq}
            meta={
              dlqQuery.data
                ? `Email ${dlqQuery.data.email.count} · Push ${dlqQuery.data.push.count}`
                : undefined
            }
            tone={totalDlq > 0 ? 'error' : 'default'}
            loading={dlqQuery.isLoading}
          />
        </div>

        <SectionCard className="space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold">Failed push subscriptions</h2>
              <p className="text-base-content/60 text-meta">
                Active subscriptions with repeated errors and expired inactive rows.
              </p>
            </div>
            {(summary?.health?.push.disabled_subscriptions ?? 0) > 0 && (
              <button
                type="button"
                onClick={() => setDeleteInactiveOpen(true)}
                className="btn btn-outline btn-sm gap-1.5">
                <LuTrash2 className="h-3.5 w-3.5" aria-hidden />
                Delete inactive ({summary?.health?.push.disabled_subscriptions})
              </button>
            )}
          </div>

          {failedSubsQuery.error && (
            <ErrorBanner
              message={
                failedSubsQuery.error instanceof Error
                  ? failedSubsQuery.error.message
                  : 'Failed to load push subscription failures.'
              }
              onRetry={() => void failedSubsQuery.refetch()}
            />
          )}

          <BulkActionBar count={subBulk.count} onClear={subBulk.clearSelection}>
            <button
              type="button"
              onClick={() => setDisableDialogOpen(true)}
              className="btn btn-warning btn-sm gap-1.5">
              <LuBellOff className="h-3.5 w-3.5" aria-hidden />
              Disable selected
            </button>
          </BulkActionBar>

          <DataTable
            columns={failedSubColumns}
            data={failedSubs}
            loading={failedSubsQuery.isLoading}
            fetching={failedSubsQuery.isFetching}
            rowKey={getSubId}
            emptyMessage="No failing push subscriptions."
          />
        </SectionCard>

        <SectionCard className="space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold">Email bounces</h2>
            <div className="flex items-center gap-2">
              <select
                aria-label="Filter bounce type"
                value={bounceType}
                onChange={(e) => setBounceType(e.target.value)}
                className="select select-sm border-base-300">
                <option value="">All types</option>
                <option value="hard">Hard bounce</option>
                <option value="soft">Soft bounce</option>
                <option value="complaint">Complaint</option>
              </select>
              <select
                aria-label="Bounce lookback window"
                value={bounceDays}
                onChange={(e) => setBounceDays(Number(e.target.value))}
                className="select select-sm border-base-300">
                <option value={7}>7 days</option>
                <option value={30}>30 days</option>
                <option value={90}>90 days</option>
                <option value={365}>1 year</option>
              </select>
            </div>
          </div>

          {bouncesQuery.error && (
            <ErrorBanner
              message={
                bouncesQuery.error instanceof Error
                  ? bouncesQuery.error.message
                  : 'Failed to load email bounces.'
              }
              onRetry={() => void bouncesQuery.refetch()}
            />
          )}

          <DataTable
            columns={bounceColumns}
            data={bouncesQuery.data ?? []}
            loading={bouncesQuery.isLoading}
            fetching={bouncesQuery.isFetching}
            rowKey={(b) => b.bounce_id}
            emptyMessage="No email bounces in this window."
          />
        </SectionCard>

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
          <SectionCard className="space-y-3 p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">Email DLQ</h2>
              <span className="badge badge-sm badge-ghost tabular-nums">
                {dlqQuery.data?.email.count ?? 0} parked
              </span>
            </div>
            {dlqQuery.data?.error && <ErrorBanner tone="warning" message={dlqQuery.data.error} />}
            <DataTable
              columns={emailDlqColumns}
              data={dlqQuery.data?.email.jobs ?? []}
              loading={dlqQuery.isLoading}
              rowKey={(j) => `${j.id}-${j.timestamp}`}
              emptyMessage="Email dead-letter queue is empty."
            />
          </SectionCard>

          <SectionCard className="space-y-3 p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">Push DLQ</h2>
              <span className="badge badge-sm badge-ghost tabular-nums">
                {dlqQuery.data?.push.count ?? 0} parked
              </span>
            </div>
            <DataTable
              columns={pushDlqColumns}
              data={dlqQuery.data?.push.jobs ?? []}
              loading={dlqQuery.isLoading}
              rowKey={(j) => `${j.id}-${j.timestamp}`}
              emptyMessage="Push dead-letter queue is empty."
            />
          </SectionCard>
        </div>
      </div>

      <ConfirmDialog
        isOpen={disableDialogOpen}
        onClose={() => setDisableDialogOpen(false)}
        onConfirm={(reason) => disableSubsMutation.mutate(reason)}
        title={`Disable ${subBulk.count} push subscriptions`}
        description="Selected devices stop receiving push notifications until the user re-registers."
        confirmLabel="Disable subscriptions"
        confirmTone="warning"
        showReasonInput
        isPending={disableSubsMutation.isPending}
      />

      <ConfirmDialog
        isOpen={deleteInactiveOpen}
        onClose={() => setDeleteInactiveOpen(false)}
        onConfirm={(reason) => deleteInactiveMutation.mutate(reason)}
        title="Delete inactive push subscriptions"
        description="Removes all inactive (expired or disabled) push subscription rows from the database."
        confirmLabel="Delete inactive rows"
        confirmTone="warning"
        showReasonInput
        isPending={deleteInactiveMutation.isPending}
      />
    </>
  )
}
