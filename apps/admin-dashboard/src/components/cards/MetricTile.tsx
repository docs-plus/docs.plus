import Link from 'next/link'
import type { ReactNode } from 'react'

import { twMerge } from '@/utils/twMerge'

interface MetricTileProps {
  label: string
  value: string | number
  meta?: ReactNode
  tone?: 'default' | 'success' | 'warning' | 'error' | 'info'
  loading?: boolean
  href?: string
  onClick?: () => void
  className?: string
}

const VALUE_TONE: Record<NonNullable<MetricTileProps['tone']>, string> = {
  default: 'text-base-content',
  success: 'text-[var(--success-ink)]',
  warning: 'text-[var(--warning-ink)]',
  error: 'text-[var(--error-ink)]',
  info: 'text-[var(--info-ink)]'
}

export function MetricTile({
  label,
  value,
  meta,
  tone = 'default',
  loading = false,
  href,
  onClick,
  className
}: MetricTileProps) {
  const formatted = typeof value === 'number' ? value.toLocaleString() : value
  const interactive = Boolean(href || onClick)

  const body = (
    <>
      <div className="text-base-content/65 text-meta font-medium">{label}</div>
      {loading ? (
        <div className="skeleton mt-2 h-7 w-20" />
      ) : (
        <div className={twMerge('mt-1 text-2xl font-semibold tabular-nums', VALUE_TONE[tone])}>
          {formatted}
        </div>
      )}
      {meta && (
        <div className="text-base-content/60 text-meta mt-1 truncate">
          {loading ? <div className="skeleton h-4 w-28" /> : meta}
        </div>
      )}
    </>
  )

  const cardClass = twMerge(
    'bg-base-100 border-base-300 rounded-box block border p-4 text-left transition-colors',
    interactive && 'hover:border-primary/40 hover:bg-base-200/40 cursor-pointer',
    className
  )

  if (href) {
    return (
      <Link href={href} className={cardClass}>
        {body}
      </Link>
    )
  }

  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={twMerge(cardClass, 'w-full')}>
        {body}
      </button>
    )
  }

  return <div className={cardClass}>{body}</div>
}
