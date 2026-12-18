import { keepPreviousData, useQuery } from '@tanstack/react-query'
import Head from 'next/head'
import Link from 'next/link'
import Router, { useRouter } from 'next/router'
import { useMemo } from 'react'
import { LuExternalLink } from 'react-icons/lu'

import { MetricTile } from '@/components/cards/MetricTile'
import { SectionCard } from '@/components/cards/SectionCard'
import { LazyTrendAreaChart } from '@/components/charts/LazyTrendAreaChart'
import type { TrendAreaSeries } from '@/components/charts/TrendAreaChart'
import { PageHeader } from '@/components/layout/PageHeader'
import { type Column, DataTable } from '@/components/tables/DataTable'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { APP_URL } from '@/constants/config'
import { fetchOverview } from '@/services/api'
import type { TopViewedDocument, ViewsTrendPoint } from '@/types'
import { formatBytes } from '@/utils/format'

const WINDOWS: Array<{ days: 7 | 30 | 90; label: string }> = [
  { days: 7, label: '7d' },
  { days: 30, label: '30d' },
  { days: 90, label: '90d' }
]

function parseWindow(raw: string | string[] | undefined): 7 | 30 | 90 {
  if (raw === '7') return 7
  if (raw === '90') return 90
  return 30
}

function formatDuration(ms: number | undefined): string {
  if (!ms || ms <= 0) return '0s'
  const sec = Math.round(ms / 1000)
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  return rem > 0 ? `${min}m ${rem}s` : `${min}m`
}

interface GrowthPoint {
  day: string
  signups: number
  documents: number
}

const EMPTY_VIEWS_TREND: ViewsTrendPoint[] = []
const EMPTY_TOP_DOCUMENTS: TopViewedDocument[] = []

const VIEWS_CHART_SERIES: TrendAreaSeries<ViewsTrendPoint>[] = [
  {
    yKey: 'views',
    label: 'Views',
    color: 'var(--color-primary)',
    gradientId: 'overviewViews'
  },
  {
    yKey: 'unique_visitors',
    label: 'Readers',
    color: 'var(--color-secondary)',
    gradientId: 'overviewVisitors'
  }
]

const GROWTH_CHART_SERIES: TrendAreaSeries<GrowthPoint>[] = [
  {
    yKey: 'signups',
    label: 'Signups',
    color: 'var(--color-primary)',
    gradientId: 'overviewSignups'
  },
  {
    yKey: 'documents',
    label: 'New pads',
    color: 'var(--color-secondary)',
    gradientId: 'overviewDocs'
  }
]

const topDocColumns: Column<TopViewedDocument>[] = [
  {
    key: 'title',
    header: 'Pad title',
    render: (doc) => (
      <div className="flex min-w-0 items-center gap-2">
        <div className="min-w-0 flex-1">
          {doc.slug ? (
            <Link
              href={`/documents?inspect=${encodeURIComponent(doc.slug)}`}
              className="hover:text-primary block max-w-xs truncate font-medium">
              {doc.title || doc.slug}
            </Link>
          ) : (
            <span className="text-base-content/70 block max-w-xs truncate font-medium">
              {doc.title || doc.document_slug}
            </span>
          )}
          <div className="text-base-content/55 truncate font-mono text-xs">
            {doc.slug ?? doc.document_slug}
          </div>
        </div>
        {doc.slug && (
          <a
            href={`${APP_URL}/${encodeURIComponent(doc.slug)}`}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open ${doc.title || doc.slug} in new tab`}
            className="btn btn-ghost btn-xs btn-square shrink-0">
            <LuExternalLink className="h-3.5 w-3.5 opacity-60" aria-hidden />
          </a>
        )}
      </div>
    )
  },
  {
    key: 'views',
    header: 'Views',
    align: 'right',
    render: (doc) => doc.views.toLocaleString()
  },
  {
    key: 'unique_visitors',
    header: 'Readers',
    align: 'right',
    render: (doc) => doc.unique_visitors.toLocaleString()
  },
  {
    key: 'avg_duration_ms',
    header: 'Avg time',
    align: 'right',
    render: (doc) => formatDuration(doc.avg_duration_ms)
  },
  {
    key: 'bounce_rate',
    header: 'Bounce',
    align: 'right',
    render: (doc) => `${Math.round(doc.bounce_rate ?? 0)}%`
  }
]

export default function OverviewPage() {
  const router = useRouter()
  const days = parseWindow(router.query.days)

  const setDays = (next: 7 | 30 | 90) => {
    const query = { ...Router.query }
    if (next === 30) delete query.days
    else query.days = String(next)
    void Router.replace({ pathname: '/', query }, undefined, { shallow: true })
  }

  const { data, isLoading, isFetching, error, refetch, dataUpdatedAt } = useQuery({
    queryKey: ['admin', 'overview', days],
    queryFn: () => fetchOverview(days),
    placeholderData: keepPreviousData,
    staleTime: 2 * 60_000
  })

  const windowViews =
    days === 7
      ? (data?.viewsSummary?.views_7d ?? 0)
      : days === 90
        ? (data?.viewsSummary?.views_90d ?? 0)
        : (data?.viewsSummary?.views_30d ?? 0)

  const windowVisitors =
    days === 7
      ? (data?.viewsSummary?.unique_visitors_7d ?? 0)
      : days === 90
        ? (data?.viewsSummary?.unique_visitors_90d ?? 0)
        : (data?.viewsSummary?.unique_visitors_30d ?? 0)

  const growthSeries = useMemo(() => {
    const byDay = new Map<string, GrowthPoint>()
    for (const s of data?.signupsTrend ?? []) {
      byDay.set(s.day, { day: s.day, signups: s.signups, documents: 0 })
    }
    for (const d of data?.documentCreationTrend ?? []) {
      const existing = byDay.get(d.day)
      if (existing) existing.documents = d.documents
      else byDay.set(d.day, { day: d.day, signups: 0, documents: d.documents })
    }
    return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day))
  }, [data?.signupsTrend, data?.documentCreationTrend])

  const docs = data?.documents
  const platform = data?.platform
  const activeUsers = data?.activeUsers
  const lifecycle = data?.lifecycleSegments
  const mcp = data?.mcpSummary
  const viewsSummary = data?.viewsSummary

  return (
    <>
      <Head>
        <title>Overview | docs.plus Admin</title>
      </Head>

      <PageHeader
        title="Overview"
        subtitle="Platform health, reading activity, and growth."
        updatedAt={data?.refreshedAt ?? dataUpdatedAt}
        onRefresh={() => void refetch()}
        refreshing={isFetching}
        actions={
          <div className="join" role="group" aria-label="Time window">
            {WINDOWS.map((choice) => (
              <button
                key={choice.days}
                type="button"
                onClick={() => setDays(choice.days)}
                className={`join-item btn btn-sm ${
                  days === choice.days ? 'btn-primary' : 'btn-ghost border-base-300 border'
                }`}>
                {choice.label}
              </button>
            ))}
          </div>
        }
      />

      <div className="space-y-6 p-6">
        {error && (
          <ErrorBanner
            message={error instanceof Error ? error.message : 'Failed to load overview.'}
            onRetry={() => void refetch()}
          />
        )}

        {data && data.errors.length > 0 && (
          <ErrorBanner
            tone="warning"
            message={`Some sections could not be loaded: ${data.errors.join(', ')}.`}
            onRetry={() => void refetch()}
          />
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <MetricTile
            label="Users"
            value={platform?.users.total ?? 0}
            meta={
              platform
                ? `${platform.users.newThisWeek.toLocaleString()} new (7d) · ${platform.users.online.toLocaleString()} online`
                : undefined
            }
            href="/users"
            loading={isLoading}
          />

          <MetricTile
            label="Live pads"
            value={docs?.total ?? 0}
            meta={
              docs
                ? `${docs.trashed.toLocaleString()} in trash · ${formatBytes(docs.totalHeadBytes)} heads${
                    docs.largeHeadCount > 0 ? ` · ${docs.largeHeadCount} >= 4 MB` : ''
                  }`
                : undefined
            }
            tone={docs && docs.largeHeadCount > 0 ? 'warning' : 'default'}
            href="/documents"
            loading={isLoading}
          />

          <MetricTile
            label={`Pad views (${days}d)`}
            value={windowViews}
            meta={
              viewsSummary
                ? `${windowVisitors.toLocaleString()} readers · ${formatDuration(viewsSummary.avg_duration_ms)} avg`
                : undefined
            }
            loading={isLoading}
          />

          <MetricTile
            label={`Connected apps (${mcp?.windowDays ?? Math.min(days, 35)}d)`}
            value={mcp?.available ? mcp.totalCalls : 'No Redis'}
            meta={
              mcp?.available
                ? `${mcp.errorRate !== null ? `${mcp.errorRate}% errors` : '0% errors'} · ${mcp.registeredAppsCount ?? '-'} apps`
                : 'Redis is not configured'
            }
            tone={mcp?.errorRate !== null && (mcp?.errorRate ?? 0) >= 5 ? 'warning' : 'default'}
            href="/mcp"
            loading={isLoading}
          />
        </div>

        <SectionCard className="p-5">
          <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold">Pad views and distinct readers</h2>
              <p className="text-base-content/60 text-meta">
                Exact UTC calendar days over the last {days} days.
              </p>
            </div>
            {viewsSummary && (
              <div className="text-base-content/70 text-meta flex items-center gap-4 tabular-nums">
                <span>Today: {viewsSummary.views_today.toLocaleString()}</span>
                <span>All-time: {viewsSummary.total_views.toLocaleString()}</span>
              </div>
            )}
          </div>
          <LazyTrendAreaChart
            data={data?.viewsTrend ?? EMPTY_VIEWS_TREND}
            xKey="view_date"
            series={VIEWS_CHART_SERIES}
            emptyMessage="No pad views recorded in this window."
            loading={isLoading}
            fetching={isFetching}
            height={250}
          />
        </SectionCard>

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
          <SectionCard className="p-5 xl:col-span-2">
            <div className="mb-4">
              <h2 className="text-base font-semibold">Signups and new pads</h2>
              <p className="text-base-content/60 text-meta">
                Daily account creations and non-trashed pads over {days} days.
              </p>
            </div>
            <LazyTrendAreaChart
              data={growthSeries}
              xKey="day"
              series={GROWTH_CHART_SERIES}
              emptyMessage="No signups or new pads in this window."
              loading={isLoading}
              fetching={isFetching}
              height={230}
            />
          </SectionCard>

          <SectionCard className="space-y-5 p-5">
            <div>
              <h2 className="text-base font-semibold">Active users</h2>
              <p className="text-base-content/60 text-meta">
                Direct 7-day and 30-day counts from chat, reading, and presence.
              </p>
            </div>

            {isLoading ? (
              <div className="space-y-3">
                <div className="skeleton h-10 w-full" />
                <div className="skeleton h-10 w-full" />
                <div className="skeleton h-10 w-full" />
              </div>
            ) : activeUsers ? (
              <dl className="divide-base-300/70 divide-y text-sm">
                <div className="flex items-center justify-between py-2.5">
                  <dt className="text-base-content/75">Active chatters</dt>
                  <dd className="font-medium tabular-nums">
                    {activeUsers.active_chatters_7d.toLocaleString()}{' '}
                    <span className="text-base-content/55 font-normal">
                      / {activeUsers.active_chatters_30d.toLocaleString()} (30d)
                    </span>
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <dt className="text-base-content/75">Active readers</dt>
                  <dd className="font-medium tabular-nums">
                    {activeUsers.active_readers_7d.toLocaleString()}{' '}
                    <span className="text-base-content/55 font-normal">
                      / {activeUsers.active_readers_30d.toLocaleString()} (30d)
                    </span>
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <dt className="text-base-content/75">Seen recently</dt>
                  <dd className="font-medium tabular-nums">
                    {activeUsers.seen_recently_7d.toLocaleString()}{' '}
                    <span className="text-base-content/55 font-normal">
                      / {activeUsers.seen_recently_30d.toLocaleString()} (30d)
                    </span>
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <dt className="text-base-content/75">Messages today</dt>
                  <dd className="font-medium tabular-nums">
                    {(platform?.messages.today ?? 0).toLocaleString()}{' '}
                    <span className="text-base-content/55 font-normal">
                      ({(platform?.messages.total ?? 0).toLocaleString()} total)
                    </span>
                  </dd>
                </div>
              </dl>
            ) : (
              <p className="text-base-content/60 text-sm">Activity counts unavailable.</p>
            )}

            {lifecycle && lifecycle.total > 0 && (
              <div className="border-base-300 space-y-2 border-t pt-4">
                <div className="text-base-content/70 text-meta font-medium">Lifecycle segments</div>
                <div className="bg-base-200 flex h-2.5 overflow-hidden rounded-full">
                  <div
                    style={{ width: `${lifecycle.new_pct}%` }}
                    className="bg-info"
                    title={`New (<7d): ${lifecycle.new}`}
                  />
                  <div
                    style={{ width: `${lifecycle.active_pct}%` }}
                    className="bg-success"
                    title={`Active (<=7d): ${lifecycle.active}`}
                  />
                  <div
                    style={{ width: `${lifecycle.at_risk_pct}%` }}
                    className="bg-warning"
                    title={`At risk (7–30d): ${lifecycle.at_risk}`}
                  />
                  <div
                    style={{ width: `${lifecycle.churned_pct}%` }}
                    className="bg-base-content/30"
                    title={`Churned (>30d): ${lifecycle.churned}`}
                  />
                </div>
                <div className="text-meta grid grid-cols-2 gap-x-3 gap-y-1 pt-1 tabular-nums">
                  <div className="flex items-center justify-between">
                    <span className="text-base-content/70">New (&lt;7d)</span>
                    <span className="font-medium">{lifecycle.new.toLocaleString()}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-base-content/70">Active (&le;7d)</span>
                    <span className="font-medium">{lifecycle.active.toLocaleString()}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-base-content/70">At risk (7–30d)</span>
                    <span className="font-medium">{lifecycle.at_risk.toLocaleString()}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-base-content/70">Churned (&gt;30d)</span>
                    <span className="font-medium">{lifecycle.churned.toLocaleString()}</span>
                  </div>
                </div>
              </div>
            )}
          </SectionCard>
        </div>

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
          <SectionCard className="p-5 xl:col-span-2">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold">Top viewed pads ({days}d)</h2>
                <p className="text-base-content/60 text-meta">
                  Ranked by views in the selected window. Click a pad to inspect it.
                </p>
              </div>
              <Link href="/documents" className="link link-primary text-meta">
                All pads
              </Link>
            </div>
            <DataTable
              columns={topDocColumns}
              data={data?.topDocuments ?? EMPTY_TOP_DOCUMENTS}
              loading={isLoading}
              fetching={isFetching}
              rowKey={(doc) => doc.document_slug}
              emptyMessage="No viewed pads in this window."
            />
          </SectionCard>

          <SectionCard className="space-y-5 p-5">
            <div>
              <h2 className="text-base font-semibold">Audience breakdown</h2>
              <p className="text-base-content/60 text-meta">
                All-time view share by visitor type and device.
              </p>
            </div>

            {viewsSummary ? (
              <div className="space-y-4 text-sm">
                <div className="space-y-1.5">
                  <div className="text-base-content/65 text-meta font-medium">Visitor type</div>
                  {(
                    [
                      ['Signed in', viewsSummary.user_types.authenticated],
                      ['Anonymous', viewsSummary.user_types.anonymous],
                      ['Guest', viewsSummary.user_types.guest]
                    ] as const
                  ).map(([label, count]) => (
                    <div key={label} className="flex items-center justify-between tabular-nums">
                      <span className="text-base-content/80">{label}</span>
                      <span className="font-medium">{count.toLocaleString()}</span>
                    </div>
                  ))}
                </div>

                <div className="border-base-300 space-y-1.5 border-t pt-4">
                  <div className="text-base-content/65 text-meta font-medium">Device</div>
                  {(
                    [
                      ['Desktop', viewsSummary.devices.desktop],
                      ['Mobile', viewsSummary.devices.mobile],
                      ['Tablet', viewsSummary.devices.tablet]
                    ] as const
                  ).map(([label, count]) => (
                    <div key={label} className="flex items-center justify-between tabular-nums">
                      <span className="text-base-content/80">{label}</span>
                      <span className="font-medium">{count.toLocaleString()}</span>
                    </div>
                  ))}
                </div>

                {docs && (
                  <div className="border-base-300 space-y-1.5 border-t pt-4">
                    <div className="text-base-content/65 text-meta font-medium">Pad access</div>
                    <div className="flex items-center justify-between tabular-nums">
                      <span className="text-base-content/80">Invite only</span>
                      <span className="font-medium">{docs.private.toLocaleString()}</span>
                    </div>
                    <div className="flex items-center justify-between tabular-nums">
                      <span className="text-base-content/80">Read-only</span>
                      <span className="font-medium">{docs.readOnly.toLocaleString()}</span>
                    </div>
                    <div className="flex items-center justify-between tabular-nums">
                      <span className="text-base-content/80">Version storage</span>
                      <span className="font-medium">{formatBytes(docs.totalVersionBytes)}</span>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="skeleton h-40 w-full" />
            )}
          </SectionCard>
        </div>
      </div>
    </>
  )
}
