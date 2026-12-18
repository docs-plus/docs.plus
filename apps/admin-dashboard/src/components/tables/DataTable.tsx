import type { ReactNode } from 'react'
import {
  LuArrowDown,
  LuArrowUp,
  LuArrowUpDown,
  LuChevronLeft,
  LuChevronRight
} from 'react-icons/lu'

import type { SortDirection } from '@/types'
import { twMerge } from '@/utils/twMerge'

export interface Column<T> {
  key: keyof T | string
  header: ReactNode
  render?: (item: T) => ReactNode
  className?: string
  headerClassName?: string
  sortable?: boolean
  align?: 'left' | 'right'
}

interface DataTableProps<T> {
  columns: Column<T>[]
  data: T[]
  loading?: boolean
  fetching?: boolean
  pagination?: {
    page: number
    totalPages: number
    total: number
    pageSize?: number
    onPageChange: (page: number) => void
  }
  sorting?: {
    sortKey: string | null
    sortDirection: SortDirection
    onSort: (key: string) => void
  }
  rowKey: (item: T) => string
  onRowClick?: (item: T) => void
  emptyMessage?: string
}

export function DataTable<T extends object>({
  columns,
  data,
  loading,
  fetching = false,
  pagination,
  sorting,
  rowKey,
  onRowClick,
  emptyMessage = 'No records found.'
}: DataTableProps<T>) {
  const renderSortIcon = (colKey: string) => {
    if (!sorting) return null
    if (sorting.sortKey !== colKey) {
      return <LuArrowUpDown className="text-base-content/45 h-3.5 w-3.5" aria-hidden />
    }
    return sorting.sortDirection === 'asc' ? (
      <LuArrowUp className="text-primary h-3.5 w-3.5" aria-hidden />
    ) : (
      <LuArrowDown className="text-primary h-3.5 w-3.5" aria-hidden />
    )
  }

  const ariaSort = (colKey: string) => {
    if (sorting?.sortKey !== colKey) return 'none'
    return sorting.sortDirection === 'asc' ? 'ascending' : 'descending'
  }

  if (!loading && data.length === 0) {
    if (pagination && pagination.page > 1 && pagination.total > 0) {
      const targetPage = Math.max(1, Math.min(pagination.page - 1, pagination.totalPages || 1))
      return (
        <div
          className={twMerge(
            'flex flex-col items-center gap-3 py-10 text-center',
            fetching && 'opacity-70 transition-opacity'
          )}>
          <p className="text-base-content/60 text-sm">
            No records on page {pagination.page} ({pagination.total.toLocaleString()} total).
          </p>
          <button
            type="button"
            className="btn btn-sm btn-ghost border-base-300 gap-1.5 border"
            onClick={() => pagination.onPageChange(targetPage)}>
            <LuChevronLeft className="h-4 w-4" aria-hidden />
            {targetPage === pagination.page - 1 ? 'Previous page' : `Go to page ${targetPage}`}
          </button>
        </div>
      )
    }
    return <div className="text-base-content/60 py-10 text-center text-sm">{emptyMessage}</div>
  }

  const pageSize = pagination?.pageSize || 20
  const start = pagination ? (pagination.page - 1) * pageSize + 1 : 0
  const end = pagination ? Math.min(pagination.page * pageSize, pagination.total) : 0

  return (
    <div className={fetching && !loading ? 'opacity-70 transition-opacity' : undefined}>
      <div className="overflow-x-auto">
        <table className="table-sm table">
          <thead>
            <tr className="border-base-300 text-base-content/65">
              {columns.map((col) => {
                const key = String(col.key)
                const alignClass = col.align === 'right' ? 'text-right' : 'text-left'
                if (loading || !col.sortable || !sorting) {
                  return (
                    <th
                      key={key}
                      className={twMerge(alignClass, col.headerClassName, col.className)}>
                      {col.header}
                    </th>
                  )
                }
                return (
                  <th
                    key={key}
                    className={twMerge(alignClass, col.headerClassName, col.className)}
                    aria-sort={ariaSort(key)}>
                    <button
                      type="button"
                      onClick={() => sorting.onSort(key)}
                      className={twMerge(
                        'rounded-field hover:bg-base-200 focus-visible:ring-primary -mx-1.5 -my-1 inline-flex cursor-pointer items-center gap-1 px-1.5 py-1 transition-colors outline-none select-none focus-visible:ring-2',
                        col.align === 'right' && 'flex-row-reverse'
                      )}>
                      <span>{col.header}</span>
                      {renderSortIcon(key)}
                    </button>
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {loading
              ? [...Array(6)].map((_, i) => (
                  <tr key={i} className="border-base-300/60">
                    {columns.map((col) => (
                      <td key={String(col.key)}>
                        <div className="skeleton h-4 w-full" />
                      </td>
                    ))}
                  </tr>
                ))
              : data.map((item) => (
                  <tr
                    key={rowKey(item)}
                    onClick={onRowClick ? () => onRowClick(item) : undefined}
                    className={twMerge(
                      'border-base-300/60 hover:bg-base-200/70 transition-colors',
                      onRowClick && 'cursor-pointer'
                    )}>
                    {columns.map((col) => (
                      <td
                        key={String(col.key)}
                        className={twMerge(
                          col.align === 'right' && 'text-right tabular-nums',
                          col.className
                        )}>
                        {col.render ? col.render(item) : String(item[col.key as keyof T] ?? '-')}
                      </td>
                    ))}
                  </tr>
                ))}
          </tbody>
        </table>
      </div>

      {!loading && pagination && pagination.totalPages > 1 && (
        <div className="border-base-300 mt-3 flex items-center justify-between border-t px-2 pt-3">
          <p className="text-base-content/60 text-meta tabular-nums">
            Showing {start.toLocaleString()}–{end.toLocaleString()} of{' '}
            {pagination.total.toLocaleString()}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="btn btn-sm btn-ghost border-base-300 btn-square border"
              aria-label="Previous page"
              disabled={pagination.page <= 1}
              onClick={() => pagination.onPageChange(pagination.page - 1)}>
              <LuChevronLeft className="h-4 w-4" aria-hidden />
            </button>
            <span className="text-meta tabular-nums">
              {pagination.page} / {pagination.totalPages}
            </span>
            <button
              type="button"
              className="btn btn-sm btn-ghost border-base-300 btn-square border"
              aria-label="Next page"
              disabled={pagination.page >= pagination.totalPages}
              onClick={() => pagination.onPageChange(pagination.page + 1)}>
              <LuChevronRight className="h-4 w-4" aria-hidden />
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
