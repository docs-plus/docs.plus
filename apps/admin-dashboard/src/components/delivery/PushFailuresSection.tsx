import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { LuBellOff, LuTrash2 } from 'react-icons/lu'

import { SectionCard } from '@/components/cards/SectionCard'
import { BulkActionBar } from '@/components/tables/BulkActionBar'
import { type Column, DataTable } from '@/components/tables/DataTable'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { useBulkSelection } from '@/hooks/useBulkSelection'
import { afterPushSubscriptionsMutated } from '@/services/adminCache'
import {
  deleteInactiveSubscriptions,
  disableFailedSubscriptions,
  fetchAuditFailedSubscriptions
} from '@/services/api'
import type { AuditFailedSubscription } from '@/types'
import { errorMessage } from '@/utils/format'

const EMPTY_FAILED_SUBS: AuditFailedSubscription[] = []
const getSubId = (s: AuditFailedSubscription) => s.subscription_id

export function pushCategoryBadge(category: string): string {
  switch (category) {
    case 'UNAUTHORIZED':
    case 'PROVIDER_5XX':
      return 'badge-error'
    case 'EXPIRED':
    case 'NOT_FOUND':
      return 'badge-ghost'
    default:
      return 'badge-warning'
  }
}

interface PushFailuresSectionProps {
  disabledCount: number
}

export function PushFailuresSection({ disabledCount }: PushFailuresSectionProps) {
  const queryClient = useQueryClient()
  const [disableDialogOpen, setDisableDialogOpen] = useState(false)
  const [deleteInactiveOpen, setDeleteInactiveOpen] = useState(false)

  const failedSubsQuery = useQuery({
    queryKey: ['admin', 'delivery', 'failed-subs'],
    queryFn: () => fetchAuditFailedSubscriptions(0, 100),
    placeholderData: keepPreviousData
  })

  const failedSubs = failedSubsQuery.data ?? EMPTY_FAILED_SUBS
  const selectableFailedSubs = useMemo(() => failedSubs.filter((s) => s.is_active), [failedSubs])
  const subBulk = useBulkSelection(selectableFailedSubs, getSubId)

  const disableSubsMutation = useMutation({
    mutationFn: (reason?: string) =>
      disableFailedSubscriptions({
        minFailures: 1,
        errorPattern: '%',
        subscriptionIds: [...subBulk.selectedIds],
        reason
      }),
    onSuccess: (res) => {
      toast.success(`Disabled ${res.disabled_count} subscription(s).`)
      setDisableDialogOpen(false)
      subBulk.clearSelection()
      afterPushSubscriptionsMutated(queryClient)
    },
    onError: (err: Error) => toast.error(err.message)
  })

  const deleteInactiveMutation = useMutation({
    mutationFn: (reason?: string) => deleteInactiveSubscriptions(undefined, reason),
    onSuccess: (res) => {
      toast.success(`Deleted ${res.deleted_count} inactive subscription row(s).`)
      setDeleteInactiveOpen(false)
      afterPushSubscriptionsMutated(queryClient)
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
            aria-label="Select all active failed push subscriptions"
            className="checkbox checkbox-xs"
            disabled={selectableFailedSubs.length === 0}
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
            aria-label={
              s.is_active
                ? `Select subscription ${s.subscription_id}`
                : `Subscription ${s.subscription_id} is already inactive`
            }
            className="checkbox checkbox-xs"
            disabled={!s.is_active}
            checked={s.is_active && subBulk.isSelected(s.subscription_id)}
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
            <div className="text-base-content/60 text-xs">{s.platform}</div>
          </div>
        )
      },
      {
        key: 'error_category',
        header: 'Category',
        render: (s) => (
          <span className={`badge badge-xs ${pushCategoryBadge(s.error_category)}`}>
            {s.error_category}
          </span>
        )
      },
      {
        key: 'last_error',
        header: 'Last error',
        render: (s) => (
          <span
            className="text-base-content/70 block max-w-xs truncate text-xs"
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
    [selectableFailedSubs.length, subBulk]
  )

  return (
    <>
      <SectionCard className="space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Failed push subscriptions</h2>
            <p className="text-base-content/60 text-meta">
              Active subscriptions with repeated errors and expired inactive rows.
            </p>
          </div>
          {disabledCount > 0 && (
            <button
              type="button"
              onClick={() => setDeleteInactiveOpen(true)}
              className="btn btn-outline btn-sm gap-1.5">
              <LuTrash2 className="h-3.5 w-3.5" aria-hidden />
              Delete inactive ({disabledCount})
            </button>
          )}
        </div>

        {failedSubsQuery.error && (
          <ErrorBanner
            message={errorMessage(
              failedSubsQuery.error,
              'Failed to load push subscription failures.'
            )}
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
