import { useQuery } from '@tanstack/react-query'

import { MetricTile } from '@/components/cards/MetricTile'
import { SectionCard } from '@/components/cards/SectionCard'
import { DeliveryHealthCard } from '@/components/delivery/DeliveryHealthCard'
import { DigestSettingsCard } from '@/components/delivery/DigestSettingsCard'
import { EmailSetupCard, SERVICE_STATUS_BADGE } from '@/components/delivery/EmailSetupCard'
import { type Column, DataTable } from '@/components/tables/DataTable'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { fetchPushRecentActivity } from '@/services/api'
import type { DeliverySummaryResponse, PushRecentActivity, VapidStatus } from '@/types'
import { errorMessage, formatRelative } from '@/utils/format'

const recentPushColumns: Column<PushRecentActivity>[] = [
  {
    key: 'user',
    header: 'User',
    render: (r) => (
      <span className="block max-w-44 truncate text-xs font-medium">
        {r.username || r.email || r.user_id?.slice(0, 8) || '-'}
      </span>
    )
  },
  {
    key: 'platform',
    header: 'Device',
    render: (r) => (
      <span className="text-xs">
        {r.device_name || r.platform} <span className="text-base-content/60">({r.platform})</span>
      </span>
    )
  },
  {
    key: 'is_active',
    header: 'State',
    render: (r) => (
      <span className={`badge badge-xs ${r.is_active ? 'badge-success' : 'badge-ghost'}`}>
        {r.is_active ? 'Active' : 'Inactive'}
      </span>
    )
  },
  {
    key: 'last_used_at',
    header: 'Last used',
    align: 'right',
    className: 'whitespace-nowrap text-xs text-base-content/60',
    render: (r) => (r.last_used_at ? formatRelative(r.last_used_at) : '-')
  }
]

interface DeliveryConfigTabProps {
  summary: DeliverySummaryResponse | undefined
  summaryLoading: boolean
}

export function DeliveryConfigTab({ summary, summaryLoading }: DeliveryConfigTabProps) {
  const recentPushQuery = useQuery({
    queryKey: ['admin', 'delivery', 'push-recent'],
    queryFn: () => fetchPushRecentActivity(15)
  })

  const vapidStatus: VapidStatus =
    summary?.pushGateway?.vapid_status ?? (summary?.pushGateway?.vapid_configured ? 'ready' : 'off')

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricTile
          label="Emails accepted (7d)"
          value={summary?.sentLog7d?.emailSent7d ?? 0}
          meta="Queued via EmailSentLog"
          loading={summaryLoading}
        />
        <MetricTile
          label="Push deliveries (7d)"
          value={summary?.sentLog7d?.pushDeliveries7d ?? 0}
          meta={
            summary?.sentLog7d ? `${summary.sentLog7d.pushJobs7d.toLocaleString()} jobs` : undefined
          }
          loading={summaryLoading}
        />
        <MetricTile
          label="Push queue depth"
          value={summary?.pushQueue?.queueDepth ?? 0}
          meta={
            summary?.pushQueue
              ? `Consumer: ${summary.pushQueue.consumerStatus} · Oldest: ${summary.pushQueue.oldestMessageAge}s`
              : undefined
          }
          tone={
            summary?.pushQueue?.consumerStatus === 'critical'
              ? 'error'
              : summary?.pushQueue?.consumerStatus === 'backlog'
                ? 'warning'
                : 'default'
          }
          loading={summaryLoading}
        />
        <MetricTile
          label="Active push devices"
          value={summary?.pushQueue?.activeSubscriptions ?? 0}
          meta={
            summary?.pushSummary
              ? `Web ${summary.pushSummary.by_platform.web} · iOS ${summary.pushSummary.by_platform.ios} · Android ${summary.pushSummary.by_platform.android}`
              : undefined
          }
          loading={summaryLoading}
        />
      </div>

      <DeliveryHealthCard
        health={summary?.deliveryHealth7d ?? null}
        optOuts={summary?.optOuts ?? null}
        loading={summaryLoading}
      />

      <EmailSetupCard />

      <DigestSettingsCard />

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <SectionCard className="space-y-4 p-5">
          <h2 className="text-base font-semibold">Push gateway and categories</h2>

          {summary?.pushGateway && (
            <dl className="bg-base-200/70 border-base-300 rounded-field grid grid-cols-2 gap-3 border p-3 text-xs">
              <div>
                <dt className="text-base-content/60">VAPID status</dt>
                <dd className="mt-0.5">
                  <span className={`badge badge-xs ${SERVICE_STATUS_BADGE[vapidStatus].className}`}>
                    {SERVICE_STATUS_BADGE[vapidStatus].text}
                  </span>
                </dd>
              </div>
              <div>
                <dt className="text-base-content/60">Delivery pipeline</dt>
                <dd className="mt-0.5 font-medium">Direct via pgmq</dd>
              </div>
              <div>
                <dt className="text-base-content/60">Sent last hour</dt>
                <dd className="mt-0.5 font-medium tabular-nums">
                  {summary.pushGateway.sent_last_hour.toLocaleString()}
                </dd>
              </div>
              <div>
                <dt className="text-base-content/60">Last push sent</dt>
                <dd className="mt-0.5 tabular-nums">
                  {summary.pushQueue?.lastPushSent
                    ? formatRelative(summary.pushQueue.lastPushSent)
                    : 'Never'}
                </dd>
              </div>
            </dl>
          )}

          {summary?.notifications && (
            <div className="space-y-2">
              <div className="text-base-content/70 text-meta flex items-center justify-between">
                <span>Notification categories</span>
                <span className="tabular-nums">
                  {summary.notifications.total.toLocaleString()} total ·{' '}
                  {summary.notifications.readRate}% read
                </span>
              </div>
              <div className="divide-base-300/60 divide-y text-xs">
                {Object.entries(summary.notifications.byType)
                  .sort((a, b) => b[1] - a[1])
                  .map(([type, count]) => (
                    <div key={type} className="flex items-center justify-between py-1.5">
                      <code className="text-xs">{type}</code>
                      <span className="font-medium tabular-nums">{count.toLocaleString()}</span>
                    </div>
                  ))}
              </div>
            </div>
          )}
        </SectionCard>

        <SectionCard className="space-y-3 p-5">
          <h2 className="text-base font-semibold">Recently active push devices</h2>
          {recentPushQuery.error && (
            <ErrorBanner
              message={errorMessage(recentPushQuery.error, 'Failed to load recent push activity.')}
              onRetry={() => void recentPushQuery.refetch()}
            />
          )}
          <DataTable
            columns={recentPushColumns}
            data={recentPushQuery.data ?? []}
            loading={recentPushQuery.isLoading}
            rowKey={(r) => r.id}
            emptyMessage="No push devices used yet."
          />
        </SectionCard>
      </div>
    </div>
  )
}
