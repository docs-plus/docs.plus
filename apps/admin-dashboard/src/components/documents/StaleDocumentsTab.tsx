import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { LuTrash2 } from 'react-icons/lu'

import { MetricTile } from '@/components/cards/MetricTile'
import { SectionCard } from '@/components/cards/SectionCard'
import { BulkActionBar } from '@/components/tables/BulkActionBar'
import { type Column, DataTable } from '@/components/tables/DataTable'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { useBulkSelection } from '@/hooks/useBulkSelection'
import { useTableParams } from '@/hooks/useTableParams'
import { afterStaleDocumentsPurged } from '@/services/adminCache'
import {
  bulkDeleteStaleDocuments,
  fetchStaleDocuments,
  fetchStaleDocumentsSummary
} from '@/services/api'
import type { StaleDocument } from '@/types'
import { formatBytes } from '@/utils/format'

const EMPTY_STALE: StaleDocument[] = []
const getStaleSlug = (d: StaleDocument) => d.slug

export function StaleDocumentsTab() {
  const queryClient = useQueryClient()
  const { patchQuery } = useTableParams()

  const [minAge, setMinAge] = useState(7)
  const [minScore, setMinScore] = useState(0)
  const [maxVersions, setMaxVersions] = useState<number | undefined>(undefined)
  const [page, setPage] = useState(1)
  const [sortKey, setSortKey] = useState('stale_score')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')
  const [bulkOpen, setBulkOpen] = useState(false)
  const [dryRunSummary, setDryRunSummary] = useState<{ found: number; refused: number } | null>(
    null
  )

  const summaryQuery = useQuery({
    queryKey: ['admin', 'documents', 'stale-summary'],
    queryFn: fetchStaleDocumentsSummary,
    placeholderData: keepPreviousData,
    staleTime: 2 * 60_000
  })

  const listQuery = useQuery({
    queryKey: [
      'admin',
      'documents',
      'stale-list',
      { page, minAge, minScore, maxVersions, sortKey, sortDir }
    ],
    queryFn: () =>
      fetchStaleDocuments(page, 20, {
        minAgeDays: minAge,
        minScore,
        maxVersions,
        sortBy: sortKey,
        sortDir
      }),
    placeholderData: keepPreviousData
  })

  const items = listQuery.data?.data ?? EMPTY_STALE
  const bulk = useBulkSelection(items, getStaleSlug)

  const dryRunMutation = useMutation({
    mutationFn: (slugs: string[]) => bulkDeleteStaleDocuments(slugs, true),
    onSuccess: (res) => {
      setDryRunSummary({
        found: res.documentsFound ?? 0,
        refused: res.failedDocuments?.length ?? 0
      })
      setBulkOpen(true)
    },
    onError: (err: Error) => toast.error(err.message)
  })

  const purgeMutation = useMutation({
    mutationFn: ({ slugs, reason }: { slugs: string[]; reason?: string }) =>
      bulkDeleteStaleDocuments(slugs, false, reason),
    onSuccess: (res) => {
      toast.success(
        `Purged ${res.deleted ?? 0} pad(s)${(res.failed ?? 0) > 0 ? ` (${res.failed} refused/failed)` : ''}.`
      )
      setBulkOpen(false)
      setDryRunSummary(null)
      bulk.clearSelection()
      afterStaleDocumentsPurged(
        queryClient,
        res.deletedDocuments?.map((d) => d.slug)
      )
    },
    onError: (err: Error) => toast.error(err.message)
  })

  const columns: Column<StaleDocument>[] = useMemo(
    () => [
      {
        key: 'select',
        header: (
          <input
            type="checkbox"
            aria-label="Select all stale pads on this page"
            className="checkbox checkbox-xs"
            checked={bulk.isAllSelected}
            ref={(el) => {
              if (el) el.indeterminate = bulk.isPartialSelected
            }}
            onChange={bulk.toggleAll}
          />
        ),
        render: (d) => (
          <input
            type="checkbox"
            aria-label={`Select ${d.title || d.slug}`}
            className="checkbox checkbox-xs"
            checked={bulk.isSelected(d.slug)}
            onClick={(e) => e.stopPropagation()}
            onChange={() => bulk.toggleItem(d.slug)}
          />
        )
      },
      {
        key: 'title',
        header: 'Pad title',
        render: (d) => (
          <div className="min-w-0">
            <div className="max-w-56 truncate font-medium">{d.title || d.slug}</div>
            <div className="text-base-content/55 max-w-56 truncate font-mono text-xs">{d.slug}</div>
          </div>
        )
      },
      {
        key: 'stale_score',
        header: 'Score',
        sortable: true,
        align: 'right',
        render: (d) => (
          <div className="text-right">
            <span
              className={`badge badge-xs tabular-nums ${
                d.stale_score >= 90 ? 'badge-error' : 'badge-warning'
              }`}>
              {d.stale_score}
            </span>
            <div className="text-base-content/55 text-[11px]">{d.stale_reason}</div>
          </div>
        )
      },
      {
        key: 'version_count',
        header: 'Versions',
        sortable: true,
        align: 'right',
        render: (d) => d.version_count.toLocaleString()
      },
      {
        key: 'head_bytes',
        header: 'Head size',
        sortable: true,
        align: 'right',
        render: (d) => formatBytes(d.head_bytes)
      },
      {
        key: 'days_inactive',
        header: 'Inactive',
        sortable: true,
        align: 'right',
        render: (d) => `${d.days_inactive}d`
      },
      {
        key: 'age_days',
        header: 'Age',
        sortable: true,
        align: 'right',
        render: (d) => `${d.age_days}d`
      }
    ],
    [bulk]
  )

  const summary = summaryQuery.data

  return (
    <>
      <div className="space-y-5">
        {summaryQuery.error && (
          <ErrorBanner
            message={
              summaryQuery.error instanceof Error
                ? summaryQuery.error.message
                : 'Failed to load stale summary.'
            }
            onRetry={() => void summaryQuery.refetch()}
          />
        )}

        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <MetricTile
            label="Stale pads"
            value={summary?.total_stale ?? 0}
            meta={
              summary
                ? `${summary.stale_percentage}% of ${summary.total_documents.toLocaleString()} live`
                : undefined
            }
            loading={summaryQuery.isLoading}
          />
          <MetricTile
            label="Abandoned (90d+)"
            value={summary?.abandoned_90d ?? 0}
            loading={summaryQuery.isLoading}
          />
          <MetricTile
            label="Ghost pads (<=1 ver)"
            value={summary?.ghost_docs ?? 0}
            meta="Minimum age floor: 7 days"
            loading={summaryQuery.isLoading}
          />
          <MetricTile
            label="Recoverable storage"
            value={summary ? formatBytes(summary.recoverable_bytes) : '0 B'}
            loading={summaryQuery.isLoading}
          />
        </div>

        <SectionCard className="space-y-4 p-5">
          {listQuery.error && (
            <ErrorBanner
              message={
                listQuery.error instanceof Error
                  ? listQuery.error.message
                  : 'Failed to load stale pads.'
              }
              onRetry={() => void listQuery.refetch()}
            />
          )}

          <div className="flex flex-wrap items-center gap-3">
            <select
              aria-label="Minimum stale pad age"
              value={minAge}
              onChange={(e) => {
                setMinAge(Number(e.target.value))
                setPage(1)
              }}
              className="select select-sm border-base-300">
              <option value={7}>Min age: 7 days (floor)</option>
              <option value={14}>Min age: 14 days</option>
              <option value={30}>Min age: 30 days</option>
              <option value={90}>Min age: 90 days</option>
            </select>

            <select
              aria-label="Minimum stale score"
              value={minScore}
              onChange={(e) => {
                setMinScore(Number(e.target.value))
                setPage(1)
              }}
              className="select select-sm border-base-300">
              <option value={0}>Score: All stale</option>
              <option value={50}>Score: 50+</option>
              <option value={70}>Score: 70+</option>
              <option value={90}>Score: 90+</option>
              <option value={100}>Score: 100 (Abandoned)</option>
            </select>

            <select
              aria-label="Maximum version count"
              value={maxVersions ?? ''}
              onChange={(e) => {
                setMaxVersions(e.target.value ? Number(e.target.value) : undefined)
                setPage(1)
              }}
              className="select select-sm border-base-300">
              <option value="">Versions: Any</option>
              <option value="1">Versions: &le; 1</option>
              <option value="3">Versions: &le; 3</option>
            </select>
          </div>

          <BulkActionBar count={bulk.count} onClear={bulk.clearSelection}>
            <button
              type="button"
              disabled={dryRunMutation.isPending}
              onClick={() => dryRunMutation.mutate([...bulk.selectedIds])}
              className="btn btn-error btn-sm gap-1.5">
              {dryRunMutation.isPending ? (
                <span className="loading loading-spinner loading-xs" />
              ) : (
                <LuTrash2 className="h-3.5 w-3.5" aria-hidden />
              )}
              Review and purge
            </button>
          </BulkActionBar>

          <DataTable
            columns={columns}
            data={items}
            loading={listQuery.isLoading}
            fetching={listQuery.isFetching}
            rowKey={getStaleSlug}
            onRowClick={(d) => patchQuery({ inspect: d.slug }, 'push')}
            sorting={{
              sortKey,
              sortDirection: sortDir,
              onSort: (key) => {
                if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
                else {
                  setSortKey(key)
                  setSortDir('desc')
                }
                setPage(1)
              }
            }}
            pagination={
              listQuery.data
                ? {
                    page,
                    totalPages: listQuery.data.pagination.totalPages,
                    total: listQuery.data.pagination.total,
                    pageSize: 20,
                    onPageChange: setPage
                  }
                : undefined
            }
            emptyMessage="No stale pads match these filters."
          />
        </SectionCard>
      </div>

      <ConfirmDialog
        isOpen={bulkOpen}
        onClose={() => {
          setBulkOpen(false)
          setDryRunSummary(null)
        }}
        onConfirm={(reason) => purgeMutation.mutate({ slugs: [...bulk.selectedIds], reason })}
        title={`Purge ${dryRunSummary?.found ?? bulk.count} stale pads`}
        description="Live view counts and the 7-day minimum age floor are re-verified before deletion. This cannot be undone."
        impact={
          dryRunSummary ? (
            <div className="text-xs tabular-nums">
              <div>Eligible to purge: {dryRunSummary.found}</div>
              {dryRunSummary.refused > 0 && (
                <div className="text-[var(--warning-ink)]">
                  Skipped (recently viewed or under 7d): {dryRunSummary.refused}
                </div>
              )}
            </div>
          ) : undefined
        }
        confirmLabel={`Purge ${dryRunSummary?.found ?? bulk.count} pads`}
        confirmTone="error"
        requireTypedText={`DELETE ${dryRunSummary?.found ?? bulk.count}`}
        confirmDisabled={dryRunSummary?.found === 0}
        showReasonInput
        isPending={purgeMutation.isPending}
      />
    </>
  )
}
