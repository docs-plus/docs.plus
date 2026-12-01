import type { ReactNode } from 'react'
import { LuRefreshCw } from 'react-icons/lu'

import { formatRelative, formatTime } from '@/utils/format'

interface PageHeaderProps {
  title: string
  subtitle?: string
  updatedAt?: number | string | null
  onRefresh?: () => void
  refreshing?: boolean
  actions?: ReactNode
}

export function PageHeader({
  title,
  subtitle,
  updatedAt,
  onRefresh,
  refreshing = false,
  actions
}: PageHeaderProps) {
  const updatedDate =
    typeof updatedAt === 'number' && updatedAt > 0
      ? new Date(updatedAt)
      : typeof updatedAt === 'string' && updatedAt
        ? new Date(updatedAt)
        : null

  return (
    <header className="bg-base-100 border-base-300 sticky top-0 z-20 border-b px-6 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          {subtitle && <p className="text-base-content/65 text-meta mt-0.5">{subtitle}</p>}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {updatedDate && !Number.isNaN(updatedDate.getTime()) && (
            <span
              className="text-base-content/55 text-meta hidden tabular-nums sm:inline"
              title={`Last updated at ${formatTime(updatedDate)}`}>
              Updated {formatRelative(updatedDate)}
            </span>
          )}
          {actions}
          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              className="btn btn-ghost btn-sm border-base-300 gap-1.5 border">
              <LuRefreshCw
                className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
                aria-hidden
              />
              <span>Refresh</span>
            </button>
          )}
        </div>
      </div>
    </header>
  )
}
