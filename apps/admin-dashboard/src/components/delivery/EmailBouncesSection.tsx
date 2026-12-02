import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { LuUserCheck } from 'react-icons/lu'

import { SectionCard } from '@/components/cards/SectionCard'
import { type Column, DataTable } from '@/components/tables/DataTable'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { fetchEmailBounces, unsuppressBouncedUser } from '@/services/api'
import type { EmailBounce } from '@/types'
import { errorMessage, formatRelative } from '@/utils/format'

export function EmailBouncesSection() {
  const queryClient = useQueryClient()
  const [bounceType, setBounceType] = useState('')
  const [bounceDays, setBounceDays] = useState(30)
  const [unsuppressTarget, setUnsuppressTarget] = useState<EmailBounce | null>(null)

  const bouncesQuery = useQuery({
    queryKey: ['admin', 'delivery', 'bounces', { bounceType, bounceDays }],
    queryFn: () =>
      fetchEmailBounces({ bounceType: bounceType || undefined, days: bounceDays, limit: 100 }),
    placeholderData: keepPreviousData
  })

  const unsuppressMutation = useMutation({
    mutationFn: ({ userId, reason }: { userId: string; reason?: string }) =>
      unsuppressBouncedUser(userId, reason),
    onSuccess: () => {
      toast.success('Email suppression cleared and email notifications re-enabled.')
      setUnsuppressTarget(null)
      void queryClient.invalidateQueries({ queryKey: ['admin', 'delivery'] })
      void queryClient.invalidateQueries({ queryKey: ['admin', 'users'] })
    },
    onError: (err: Error) => toast.error(err.message)
  })

  const bounceColumns: Column<EmailBounce>[] = useMemo(
    () => [
      {
        key: 'email',
        header: 'Recipient',
        render: (b) => (
          <div className="min-w-0">
            <div className="text-xs font-medium">{b.email}</div>
            {b.username && <div className="text-base-content/60 text-xs">@{b.username}</div>}
          </div>
        )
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
            className="text-base-content/70 block max-w-sm truncate text-xs"
            title={b.reason ?? ''}>
            {b.reason || '-'}
          </span>
        )
      },
      {
        key: 'bounced_at',
        header: 'When',
        align: 'right',
        className: 'whitespace-nowrap text-xs text-base-content/60',
        render: (b) => formatRelative(b.bounced_at)
      },
      {
        key: 'actions',
        header: 'Actions',
        align: 'right',
        className: 'whitespace-nowrap',
        render: (b) =>
          b.user_id && (b.bounce_type === 'hard' || b.bounce_type === 'complaint') ? (
            <button
              type="button"
              onClick={() => setUnsuppressTarget(b)}
              className="btn btn-outline btn-xs gap-1">
              <LuUserCheck className="h-3.5 w-3.5" aria-hidden />
              Unsuppress
            </button>
          ) : (
            <span className="text-base-content/60 text-xs">-</span>
          )
      }
    ],
    []
  )

  return (
    <>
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
            message={errorMessage(bouncesQuery.error, 'Failed to load email bounces.')}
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

      <ConfirmDialog
        isOpen={unsuppressTarget !== null}
        onClose={() => setUnsuppressTarget(null)}
        onConfirm={(reason) => {
          if (!unsuppressTarget?.user_id) return
          unsuppressMutation.mutate({ userId: unsuppressTarget.user_id, reason })
        }}
        title="Unsuppress bounced user"
        description={
          unsuppressTarget ? (
            <p>
              Clear bounce suppression for{' '}
              <span className="font-medium">{unsuppressTarget.email}</span>
              {unsuppressTarget.username ? ` (@${unsuppressTarget.username})` : ''}? This sets{' '}
              <code>email_enabled = true</code>, clears <code>email_bounce_info</code>, and stamps{' '}
              <code>email_reenabled_at = now()</code> while keeping bounce history intact.
            </p>
          ) : undefined
        }
        confirmLabel="Unsuppress email"
        confirmTone="warning"
        showReasonInput
        isPending={unsuppressMutation.isPending}
      />
    </>
  )
}
