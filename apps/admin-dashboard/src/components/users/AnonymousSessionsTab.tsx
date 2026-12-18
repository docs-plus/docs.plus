import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { LuTrash2 } from 'react-icons/lu'

import { MetricTile } from '@/components/cards/MetricTile'
import { SectionCard } from '@/components/cards/SectionCard'
import { type Column, DataTable } from '@/components/tables/DataTable'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { afterAnonymousSessionsCleaned } from '@/services/adminCache'
import { cleanupAnonymousSessions, fetchGhostAccounts, fetchGhostSummary } from '@/services/api'
import type { GhostAccount } from '@/types'
import { errorMessage, formatDate, formatRelative } from '@/utils/format'

import { GHOST_TYPE_LABELS } from './GhostAccountsTab'

export function AnonymousSessionsTab() {
  const queryClient = useQueryClient()
  const [minAge, setMinAge] = useState(90)
  const [page, setPage] = useState(1)
  const [cleanupOpen, setCleanupOpen] = useState(false)

  const summaryQuery = useQuery({
    queryKey: ['admin', 'users', 'ghost-summary', 7],
    queryFn: () => fetchGhostSummary(7),
    placeholderData: keepPreviousData,
    staleTime: 2 * 60_000
  })

  const listQuery = useQuery({
    queryKey: ['admin', 'users', 'anonymous-sessions', { minAge, page }],
    queryFn: () =>
      fetchGhostAccounts({
        minAgeDays: minAge,
        ghostType: 'all_anonymous',
        includeAnonymous: true,
        page,
        perPage: 20
      }),
    placeholderData: keepPreviousData
  })

  const cleanupMutation = useMutation({
    mutationFn: ({ minAgeDays, reason }: { minAgeDays: number; reason?: string }) =>
      cleanupAnonymousSessions(minAgeDays, reason),
    onSuccess: (res) => {
      toast.success(
        `Deleted ${res.deleted} anonymous session(s)${res.remaining > 0 ? `. ${res.remaining} remaining.` : '.'}`
      )
      setCleanupOpen(false)
      afterAnonymousSessionsCleaned(queryClient)
    },
    onError: (err: Error) => toast.error(err.message)
  })

  const columns: Column<GhostAccount>[] = useMemo(
    () => [
      { key: 'id', header: 'Session ID', render: (g) => <code className="text-xs">{g.id}</code> },
      {
        key: 'ghost_type',
        header: 'State',
        render: (g) => (
          <span className="badge badge-xs badge-ghost">
            {GHOST_TYPE_LABELS[g.ghost_type]?.label ?? g.ghost_type}
          </span>
        )
      },
      { key: 'age_days', header: 'Age', align: 'right', render: (g) => `${g.age_days}d` },
      {
        key: 'created_at',
        header: 'Created',
        className: 'whitespace-nowrap text-xs text-base-content/65 tabular-nums',
        render: (g) => formatDate(g.created_at)
      },
      {
        key: 'last_sign_in_at',
        header: 'Last seen',
        className: 'whitespace-nowrap text-xs text-base-content/65 tabular-nums',
        render: (g) => (g.last_sign_in_at ? formatRelative(g.last_sign_in_at) : 'Never')
      }
    ],
    []
  )

  const summary = summaryQuery.data

  return (
    <>
      <div className="space-y-5">
        {summaryQuery.error && (
          <ErrorBanner
            message={errorMessage(summaryQuery.error, 'Failed to load ghost summary.')}
            onRetry={() => void summaryQuery.refetch()}
          />
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <MetricTile
            label="Anonymous auth sessions"
            value={summary?.total_anonymous ?? 0}
            loading={summaryQuery.isLoading}
          />
          <MetricTile
            label="Stale anonymous (90d+)"
            value={summary?.stale_anonymous_90d ?? 0}
            loading={summaryQuery.isLoading}
          />
          <MetricTile
            label="Soft-deleted profiles"
            value={summary?.soft_deleted_public ?? 0}
            loading={summaryQuery.isLoading}
          />
        </div>

        <SectionCard className="space-y-4 p-5">
          {listQuery.error && (
            <ErrorBanner
              message={errorMessage(listQuery.error, 'Failed to load anonymous sessions.')}
              onRetry={() => void listQuery.refetch()}
            />
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <select
              aria-label="Minimum anonymous session age"
              value={minAge}
              onChange={(e) => {
                setMinAge(Number(e.target.value))
                setPage(1)
              }}
              className="select select-sm border-base-300">
              <option value={30}>Older than 30 days</option>
              <option value={60}>Older than 60 days</option>
              <option value={90}>Older than 90 days</option>
              <option value={180}>Older than 180 days</option>
            </select>

            <button
              type="button"
              disabled={!listQuery.data || listQuery.data.total === 0}
              onClick={() => setCleanupOpen(true)}
              className="btn btn-warning btn-sm gap-1.5">
              <LuTrash2 className="h-3.5 w-3.5" aria-hidden />
              Clean up up to 50 sessions
            </button>
          </div>

          <DataTable
            columns={columns}
            data={listQuery.data?.ghosts ?? []}
            loading={listQuery.isLoading}
            fetching={listQuery.isFetching}
            rowKey={(g) => g.id}
            pagination={
              listQuery.data
                ? {
                    page,
                    totalPages: listQuery.data.totalPages,
                    total: listQuery.data.total,
                    pageSize: 20,
                    onPageChange: setPage
                  }
                : undefined
            }
            emptyMessage="No stale anonymous sessions found for this age window."
          />
        </SectionCard>
      </div>

      <ConfirmDialog
        isOpen={cleanupOpen}
        onClose={() => setCleanupOpen(false)}
        onConfirm={(reason) => cleanupMutation.mutate({ minAgeDays: minAge, reason })}
        title="Clean up stale anonymous sessions"
        description={`Deletes up to 50 anonymous auth sessions older than ${minAge} days.`}
        confirmLabel="Delete batch"
        confirmTone="warning"
        showReasonInput
        isPending={cleanupMutation.isPending}
      />
    </>
  )
}
