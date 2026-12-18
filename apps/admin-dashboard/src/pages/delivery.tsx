import { keepPreviousData, useIsFetching, useQuery, useQueryClient } from '@tanstack/react-query'
import Head from 'next/head'
import { useMemo } from 'react'

import { DeliveryConfigTab } from '@/components/delivery/DeliveryConfigTab'
import { DeliveryFailuresTab } from '@/components/delivery/DeliveryFailuresTab'
import { PageHeader } from '@/components/layout/PageHeader'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { useTableParams } from '@/hooks/useTableParams'
import { fetchDeliverySummary } from '@/services/api'

type DeliveryTab = 'config' | 'failures'

export default function DeliveryPage() {
  const queryClient = useQueryClient()
  const { getParam, patchQuery } = useTableParams()
  const tab: DeliveryTab = getParam('tab') === 'failures' ? 'failures' : 'config'
  const fetchingCount = useIsFetching({ queryKey: ['admin', 'delivery'] })

  const summaryQuery = useQuery({
    queryKey: ['admin', 'delivery', 'summary'],
    queryFn: fetchDeliverySummary,
    placeholderData: keepPreviousData,
    staleTime: 2 * 60_000
  })

  const failureBadgeCount = useMemo(() => {
    const data = summaryQuery.data
    if (!data) return 0
    return (
      (data.health?.push.failed_subscriptions ?? 0) +
      (data.health?.email.failed ?? 0) +
      (data.emailDlqCount ?? 0)
    )
  }, [summaryQuery.data])

  return (
    <>
      <Head>
        <title>Delivery | docs.plus Admin</title>
      </Head>

      <PageHeader
        title="Delivery"
        subtitle="Email setup, change digest rules, push pipeline, and failure queues."
        updatedAt={summaryQuery.data?.refreshedAt ?? summaryQuery.dataUpdatedAt}
        onRefresh={() => void queryClient.invalidateQueries({ queryKey: ['admin', 'delivery'] })}
        refreshing={fetchingCount > 0}
      />

      <div className="space-y-5 p-6">
        <div
          role="tablist"
          aria-label="Delivery views"
          className="tabs tabs-border border-base-300 border-b">
          {(
            [
              { id: 'config', label: 'Configuration' },
              { id: 'failures', label: 'Failures & DLQ' }
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => patchQuery({ tab: item.id === 'config' ? null : item.id })}
              className={`tab font-medium ${tab === item.id ? 'tab-active' : ''}`}>
              <span>{item.label}</span>
              {item.id === 'failures' && failureBadgeCount > 0 && (
                <span className="badge badge-xs badge-error ml-1.5 tabular-nums">
                  {failureBadgeCount.toLocaleString()}
                </span>
              )}
            </button>
          ))}
        </div>

        {summaryQuery.error && (
          <ErrorBanner
            message={
              summaryQuery.error instanceof Error
                ? summaryQuery.error.message
                : 'Failed to load delivery summary.'
            }
            onRetry={() => void summaryQuery.refetch()}
          />
        )}

        {summaryQuery.data && summaryQuery.data.errors.length > 0 && (
          <ErrorBanner
            tone="warning"
            message={`Some delivery checks could not be loaded: ${summaryQuery.data.errors.join(', ')}.`}
          />
        )}

        {tab === 'config' ? (
          <DeliveryConfigTab summary={summaryQuery.data} summaryLoading={summaryQuery.isLoading} />
        ) : (
          <DeliveryFailuresTab
            summary={summaryQuery.data}
            summaryLoading={summaryQuery.isLoading}
          />
        )}
      </div>
    </>
  )
}
