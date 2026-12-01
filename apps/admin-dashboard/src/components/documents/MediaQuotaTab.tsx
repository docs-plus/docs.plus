import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'

import { MetricTile } from '@/components/cards/MetricTile'
import { SectionCard } from '@/components/cards/SectionCard'
import { type Column, DataTable } from '@/components/tables/DataTable'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { SearchInput } from '@/components/ui/SearchInput'
import { useTableParams } from '@/hooks/useTableParams'
import { fetchMediaStorageList } from '@/services/api'
import type { MediaStorageSortBy, WorkspaceMediaStorageStat } from '@/types'
import { formatBytes } from '@/utils/format'

export function MediaQuotaTab() {
  const { patchQuery } = useTableParams()
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [sortBy, setSortBy] = useState<MediaStorageSortBy>('total_bytes')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')

  const query = useQuery({
    queryKey: ['admin', 'documents', 'media-storage', { page, search, sortBy, sortDir }],
    queryFn: () => fetchMediaStorageList(page, 20, { search, sortBy, sortDir }),
    placeholderData: keepPreviousData
  })

  const columns: Column<WorkspaceMediaStorageStat>[] = useMemo(
    () => [
      {
        key: 'name',
        header: 'Pad / Workspace',
        sortable: true,
        render: (row) => (
          <div className="min-w-0">
            <div className="max-w-64 truncate font-medium">
              {row.document_title || row.name || row.workspace_id}
            </div>
            <div className="text-base-content/55 max-w-64 truncate font-mono text-xs">
              {row.document_slug || row.slug || row.workspace_id}
            </div>
          </div>
        )
      },
      {
        key: 'object_count',
        header: 'Objects',
        sortable: true,
        align: 'right',
        render: (row) => row.object_count.toLocaleString()
      },
      {
        key: 'total_bytes',
        header: 'Used',
        sortable: true,
        align: 'right',
        render: (row) => formatBytes(row.total_bytes)
      },
      {
        key: 'quota',
        header: 'Quota',
        align: 'right',
        render: (row) => {
          const pct = Math.min(100, Math.round(row.usage_percent))
          const barClass =
            row.usage_percent >= 100
              ? 'progress-error'
              : row.usage_percent >= 80
                ? 'progress-warning'
                : 'progress-primary'
          return (
            <div className="ml-auto flex w-36 items-center gap-2">
              <progress className={`progress ${barClass} h-2 flex-1`} value={pct} max={100} />
              <span className="w-10 text-right text-xs tabular-nums">
                {Math.round(row.usage_percent)}%
              </span>
            </div>
          )
        }
      }
    ],
    []
  )

  const summary = query.data?.summary

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <MetricTile
          label="Total chat media"
          value={summary ? formatBytes(summary.total_bytes) : '0 B'}
          meta={summary ? `${summary.total_objects.toLocaleString()} objects` : undefined}
          loading={query.isLoading}
        />
        <MetricTile
          label="Workspaces with media"
          value={summary?.workspace_count ?? 0}
          loading={query.isLoading}
        />
        <MetricTile
          label="Over quota"
          value={summary?.over_quota_count ?? 0}
          tone={(summary?.over_quota_count ?? 0) > 0 ? 'error' : 'default'}
          loading={query.isLoading}
        />
        <MetricTile
          label="Per-workspace quota"
          value={summary ? formatBytes(summary.quota_bytes) : '-'}
          loading={query.isLoading}
        />
      </div>

      <SectionCard className="space-y-4 p-5">
        {query.error && (
          <ErrorBanner
            message={
              query.error instanceof Error
                ? query.error.message
                : 'Failed to load media quota data.'
            }
            onRetry={() => void query.refetch()}
          />
        )}

        <SearchInput
          value={search}
          onSearch={(val) => {
            setSearch(val)
            setPage(1)
          }}
          placeholder="Search workspace slug or name"
          className="w-full sm:max-w-sm"
        />

        <DataTable
          columns={columns}
          data={query.data?.data ?? []}
          loading={query.isLoading}
          fetching={query.isFetching}
          rowKey={(row) => row.workspace_id}
          onRowClick={(row) => {
            if (row.document_slug) patchQuery({ inspect: row.document_slug }, 'push')
          }}
          sorting={{
            sortKey: sortBy,
            sortDirection: sortDir,
            onSort: (key) => {
              const nextKey = key as MediaStorageSortBy
              if (sortBy === nextKey) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
              else {
                setSortBy(nextKey)
                setSortDir('desc')
              }
              setPage(1)
            }
          }}
          pagination={
            query.data
              ? {
                  page,
                  totalPages: query.data.pagination.totalPages,
                  total: query.data.pagination.total,
                  pageSize: 20,
                  onPageChange: setPage
                }
              : undefined
          }
          emptyMessage="No workspaces have uploaded chat media."
        />
      </SectionCard>
    </div>
  )
}
