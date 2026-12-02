import { useQuery } from '@tanstack/react-query'

import { MetricTile } from '@/components/cards/MetricTile'
import { SectionCard } from '@/components/cards/SectionCard'
import { EmailBouncesSection } from '@/components/delivery/EmailBouncesSection'
import { EmailDlqSection } from '@/components/delivery/EmailDlqSection'
import { pushCategoryBadge, PushFailuresSection } from '@/components/delivery/PushFailuresSection'
import { type Column, DataTable } from '@/components/tables/DataTable'
import { fetchDLQContents } from '@/services/api'
import type { DeliverySummaryResponse, EmailFailureSummary, PushFailureSummary } from '@/types'
import { formatPercent, formatRelative } from '@/utils/format'

const DLQ_PAGE_LIMIT = 25

function emailCategoryBadge(category: string): { className: string; label: string } {
  switch (category) {
    case 'OPERATOR':
      return { className: 'badge-error', label: 'Operator' }
    case 'TRANSIENT':
      return { className: 'badge-info', label: 'Transient' }
    case 'HARD_BOUNCE':
    case 'HARD':
    case 'SPAM_COMPLAINT':
    case 'COMPLAINT':
    case 'PERMANENT_FAILURE':
      return { className: 'badge-error', label: category }
    case 'SOFT_BOUNCE':
    case 'SOFT':
    case 'RATE_LIMITED':
    case 'TIMEOUT':
      return { className: 'badge-warning', label: category }
    default:
      return { className: 'badge-ghost', label: category }
  }
}

const pushFailureSummaryColumns: Column<PushFailureSummary>[] = [
  {
    key: 'error_category',
    header: 'Category',
    render: (r) => (
      <span className={`badge badge-xs ${pushCategoryBadge(r.error_category)}`}>
        {r.error_category}
      </span>
    )
  },
  {
    key: 'platform',
    header: 'Platform',
    render: (r) => <span className="text-base-content/70 text-xs">{r.platform}</span>
  },
  {
    key: 'failure_count',
    header: 'Failures',
    align: 'right',
    render: (r) => r.failure_count.toLocaleString()
  },
  {
    key: 'affected_users',
    header: 'Users',
    align: 'right',
    render: (r) => r.affected_users.toLocaleString()
  },
  {
    key: 'sample_errors',
    header: 'Sample error',
    render: (r) => (
      <span
        className="text-base-content/70 block max-w-48 truncate text-xs"
        title={r.sample_errors[0] ?? ''}>
        {r.sample_errors[0] || '-'}
      </span>
    )
  },
  {
    key: 'last_failure_at',
    header: 'Last seen',
    align: 'right',
    className: 'whitespace-nowrap text-xs text-base-content/60',
    render: (r) => (r.last_failure_at ? formatRelative(r.last_failure_at) : '-')
  }
]

const emailFailureSummaryColumns: Column<EmailFailureSummary>[] = [
  {
    key: 'source',
    header: 'Source',
    render: (r) => (
      <span className="badge badge-xs badge-ghost">
        {r.source === 'queue' ? 'Queue' : 'Bounce'}
      </span>
    )
  },
  {
    key: 'error_category',
    header: 'Category',
    render: (r) => {
      const badge = emailCategoryBadge(r.error_category)
      return <span className={`badge badge-xs ${badge.className}`}>{badge.label}</span>
    }
  },
  {
    key: 'failure_count',
    header: 'Count',
    align: 'right',
    render: (r) => r.failure_count.toLocaleString()
  },
  {
    key: 'affected_users',
    header: 'Users',
    align: 'right',
    render: (r) => r.affected_users.toLocaleString()
  },
  {
    key: 'last_failure_at',
    header: 'Last seen',
    align: 'right',
    className: 'whitespace-nowrap text-xs text-base-content/60',
    render: (r) => (r.last_failure_at ? formatRelative(r.last_failure_at) : '-')
  }
]

interface DeliveryFailuresTabProps {
  summary: DeliverySummaryResponse | undefined
  summaryLoading: boolean
}

export function DeliveryFailuresTab({ summary, summaryLoading }: DeliveryFailuresTabProps) {
  const dlqQuery = useQuery({
    queryKey: ['admin', 'delivery', 'dlq'],
    queryFn: () => fetchDLQContents(DLQ_PAGE_LIMIT)
  })

  const emailDlqJobs = dlqQuery.data?.email.jobs ?? []
  const emailDlqCount = dlqQuery.data?.email.count ?? summary?.emailDlqCount ?? 0

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <MetricTile
          label="Push delivery rate"
          value={formatPercent(summary?.health?.push.delivery_rate)}
          meta={
            summary?.health
              ? `${summary.health.push.failed_subscriptions} subscriptions with errors`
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
          value={formatPercent(summary?.health?.email.delivery_rate)}
          meta={
            summary?.health
              ? `${summary.health.email.hard_bounces} hard bounces · ${summary.health.email.complaints} complaints`
              : undefined
          }
          loading={summaryLoading}
        />
        <MetricTile
          label="Email DLQ"
          value={emailDlqCount}
          meta={dlqQuery.data ? 'Parked in BullMQ' : undefined}
          tone={emailDlqCount > 0 ? 'error' : 'default'}
          loading={dlqQuery.isLoading && summary?.emailDlqCount === undefined}
        />
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <SectionCard className="space-y-3 p-5">
          <div>
            <h2 className="text-base font-semibold">Push failure summary</h2>
            <p className="text-base-content/60 text-meta">
              Grouped by error category and platform across failing subscriptions.
            </p>
          </div>
          <DataTable
            columns={pushFailureSummaryColumns}
            data={summary?.pushFailures ?? []}
            loading={summaryLoading}
            rowKey={(r) => `${r.error_category}-${r.platform}`}
            emptyMessage="No push failures recorded."
          />
        </SectionCard>

        <SectionCard className="space-y-3 p-5">
          <div>
            <h2 className="text-base font-semibold">Email failure summary</h2>
            <p className="text-base-content/60 text-meta">
              Queue failures (including Operator and Transient buckets) and bounce counts.
            </p>
          </div>
          <DataTable
            columns={emailFailureSummaryColumns}
            data={summary?.emailFailures ?? []}
            loading={summaryLoading}
            rowKey={(r) => `${r.source}-${r.error_category}`}
            emptyMessage="No email failures or bounces recorded."
          />
        </SectionCard>
      </div>

      <PushFailuresSection disabledCount={summary?.health?.push.disabled_subscriptions ?? 0} />

      <EmailBouncesSection />

      <EmailDlqSection
        jobs={emailDlqJobs}
        count={emailDlqCount}
        loading={dlqQuery.isLoading}
        fetching={dlqQuery.isFetching}
        error={dlqQuery.error}
        queueError={dlqQuery.data?.error}
        onRetry={() => void dlqQuery.refetch()}
      />
    </div>
  )
}
