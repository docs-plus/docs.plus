import { keepPreviousData, useQuery } from '@tanstack/react-query'
import Head from 'next/head'
import { useMemo, useState } from 'react'

import { MetricTile } from '@/components/cards/MetricTile'
import { SectionCard } from '@/components/cards/SectionCard'
import { LazyTrendAreaChart } from '@/components/charts/LazyTrendAreaChart'
import type { TrendAreaSeries } from '@/components/charts/TrendAreaChart'
import { PageHeader } from '@/components/layout/PageHeader'
import { type Column, DataTable } from '@/components/tables/DataTable'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { SearchInput } from '@/components/ui/SearchInput'
import { fetchMcpUsage } from '@/services/api'
import type { McpUsage } from '@/types'
import { formatDate } from '@/utils/format'

const CLIENTS_PAGE_SIZE = 20

const DAY_CHOICES = [
  { days: 1, label: 'Today' },
  { days: 7, label: '7d' },
  { days: 30, label: '30d' }
] as const

// The server masks 1 to 4 people as '<5'; preserve this privacy floor verbatim.
const formatCallers = (count: McpUsage['callers']): string =>
  count === '<5' ? 'Fewer than 5' : count.toLocaleString()

interface ToolRow {
  tool: string
  ok: number
  toolError: number
  rateLimited: number
  error: number
}

function toToolRows(tools: McpUsage['tools']): ToolRow[] {
  const rows = new Map<string, ToolRow>()
  for (const { tool, outcome, calls } of tools) {
    const row = rows.get(tool) ?? { tool, ok: 0, toolError: 0, rateLimited: 0, error: 0 }
    if (outcome === 'ok') row.ok += calls
    else if (outcome === 'tool-error') row.toolError += calls
    else if (outcome === 'rate-limited') row.rateLimited += calls
    else row.error += calls
    rows.set(tool, row)
  }
  return [...rows.values()].sort((a, b) => a.tool.localeCompare(b.tool))
}

type DayRow = McpUsage['days'][number]
type AppRow = McpUsage['apps'][number]
type ClientRow = NonNullable<McpUsage['registeredApps']>[number]

const EMPTY_DAYS: DayRow[] = []
const EMPTY_APPS: AppRow[] = []
const EMPTY_TOOLS: McpUsage['tools'] = []
const EMPTY_CLIENTS: ClientRow[] = []

const MCP_CALLS_SERIES: TrendAreaSeries<DayRow>[] = [
  {
    yKey: 'calls',
    label: 'Calls',
    color: 'var(--color-primary)',
    gradientId: 'colorMcpCalls'
  }
]

const toolColumns: Column<ToolRow>[] = [
  {
    key: 'tool',
    header: 'Tool',
    render: (row) => <code className="text-xs">{row.tool}</code>
  },
  { key: 'ok', header: 'OK', align: 'right', render: (row) => row.ok.toLocaleString() },
  {
    key: 'toolError',
    header: 'Refused',
    align: 'right',
    render: (row) => row.toolError.toLocaleString()
  },
  {
    key: 'rateLimited',
    header: 'Rate limited',
    align: 'right',
    render: (row) => row.rateLimited.toLocaleString()
  },
  { key: 'error', header: 'Failed', align: 'right', render: (row) => row.error.toLocaleString() }
]

const dayColumns: Column<DayRow>[] = [
  {
    key: 'day',
    header: 'Day (UTC)',
    render: (row) => <span className="tabular-nums">{row.day}</span>
  },
  { key: 'calls', header: 'Calls', align: 'right', render: (row) => row.calls.toLocaleString() },
  {
    key: 'callers',
    header: 'People',
    align: 'right',
    render: (row) => formatCallers(row.callers)
  }
]

const appColumns: Column<AppRow>[] = [
  { key: 'name', header: 'Connected app' },
  { key: 'calls', header: 'Calls', align: 'right', render: (row) => row.calls.toLocaleString() }
]

// Name and origins come from whoever registered the client: plain text, never links.
const clientColumns: Column<ClientRow>[] = [
  { key: 'name', header: 'Connected app' },
  {
    key: 'createdAt',
    header: 'Registered',
    className: 'whitespace-nowrap tabular-nums',
    render: (row) => formatDate(row.createdAt)
  },
  {
    key: 'redirectOrigins',
    header: 'Redirect origins',
    render: (row) => (
      <span className="text-base-content/70 text-xs break-all">
        {row.redirectOrigins.join(', ') || '-'}
      </span>
    )
  }
]

export default function McpUsagePage() {
  const [days, setDays] = useState<1 | 7 | 30>(7)
  const [clientPage, setClientPage] = useState(1)
  const [clientSearch, setClientSearch] = useState('')

  const { data, isLoading, isFetching, error, refetch, dataUpdatedAt } = useQuery({
    queryKey: ['admin', 'mcp', 'usage', days],
    queryFn: () => fetchMcpUsage(days),
    placeholderData: keepPreviousData,
    staleTime: 2 * 60_000
  })

  const reversedDays = useMemo(() => [...(data?.days ?? EMPTY_DAYS)].reverse(), [data?.days])
  const toolRows = useMemo(() => toToolRows(data?.tools ?? EMPTY_TOOLS), [data?.tools])

  const filteredClients = useMemo(() => {
    const clients = data?.registeredApps ?? EMPTY_CLIENTS
    const q = clientSearch.trim().toLowerCase()
    if (!q) return clients
    return clients.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.redirectOrigins.some((origin) => origin.toLowerCase().includes(q))
    )
  }, [data?.registeredApps, clientSearch])

  const totalCalls = data?.totalCalls ?? 0
  const failedCalls = data?.failedCalls ?? 0
  const errorRate = data?.errorRate ?? null

  return (
    <>
      <Head>
        <title>MCP | docs.plus Admin</title>
      </Head>

      <PageHeader
        title="Connected Apps (MCP)"
        subtitle="Tool calls from connected apps. Counts only, kept 35 days."
        updatedAt={dataUpdatedAt}
        onRefresh={() => void refetch()}
        refreshing={isFetching}
        actions={
          <div className="join" role="group" aria-label="Time window">
            {DAY_CHOICES.map((choice) => (
              <button
                key={choice.days}
                type="button"
                className={`join-item btn btn-sm ${
                  days === choice.days ? 'btn-primary' : 'btn-ghost border-base-300 border'
                }`}
                onClick={() => setDays(choice.days)}>
                {choice.label}
              </button>
            ))}
          </div>
        }
      />

      <div className="space-y-6 p-6">
        {error && (
          <ErrorBanner
            message={error instanceof Error ? error.message : 'Failed to load MCP usage.'}
            onRetry={() => void refetch()}
          />
        )}

        {data && !data.available && (
          <ErrorBanner
            tone="warning"
            message="Redis is not configured on the API server, so MCP usage counts are unavailable."
          />
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <MetricTile label="Tool calls" value={totalCalls} loading={isLoading} />
          <MetricTile
            label="People"
            value={formatCallers(data?.callers ?? 0)}
            meta="Counts under 5 are masked"
            loading={isLoading}
          />
          <MetricTile
            label="Error rate"
            value={errorRate !== null ? `${errorRate}%` : '0%'}
            meta={`${failedCalls.toLocaleString()} non-OK calls`}
            tone={errorRate !== null && errorRate >= 5 ? 'warning' : 'default'}
            loading={isLoading}
          />
          <MetricTile
            label="Registered apps"
            value={data?.registeredApps?.length ?? '-'}
            loading={isLoading}
          />
        </div>

        <SectionCard className="p-5">
          <h2 className="mb-4 text-base font-semibold">Calls per day</h2>
          <LazyTrendAreaChart
            data={data?.days ?? EMPTY_DAYS}
            xKey="day"
            series={MCP_CALLS_SERIES}
            emptyMessage="No tool calls recorded in this window."
            loading={isLoading}
            fetching={isFetching}
            height={230}
          />
          <div className="mt-4">
            <DataTable
              columns={dayColumns}
              data={reversedDays}
              loading={isLoading}
              fetching={isFetching}
              rowKey={(row) => row.day}
            />
          </div>
        </SectionCard>

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
          <SectionCard className="p-5">
            <h2 className="mb-3 text-base font-semibold">By tool</h2>
            <DataTable
              columns={toolColumns}
              data={toolRows}
              loading={isLoading}
              fetching={isFetching}
              rowKey={(row) => row.tool}
              emptyMessage="No tool calls in this window."
            />
          </SectionCard>
          <SectionCard className="p-5">
            <h2 className="mb-3 text-base font-semibold">By connected app</h2>
            <DataTable
              columns={appColumns}
              data={data?.apps ?? EMPTY_APPS}
              loading={isLoading}
              fetching={isFetching}
              rowKey={(row) => row.name}
              emptyMessage="No tool calls in this window."
            />
          </SectionCard>
        </div>

        <SectionCard className="p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold">Registered apps</h2>
            <SearchInput
              value={clientSearch}
              onSearch={(val) => {
                setClientSearch(val)
                setClientPage(1)
              }}
              placeholder="Filter by app name or redirect origin"
              className="w-full sm:w-80"
            />
          </div>
          {data && data.registeredApps === null ? (
            <ErrorBanner
              tone="warning"
              message="Supabase Auth could not list registered OAuth apps right now."
            />
          ) : (
            <DataTable
              columns={clientColumns}
              data={filteredClients.slice(
                (clientPage - 1) * CLIENTS_PAGE_SIZE,
                clientPage * CLIENTS_PAGE_SIZE
              )}
              loading={isLoading}
              fetching={isFetching}
              pagination={{
                page: clientPage,
                totalPages: Math.ceil(filteredClients.length / CLIENTS_PAGE_SIZE),
                total: filteredClients.length,
                pageSize: CLIENTS_PAGE_SIZE,
                onPageChange: setClientPage
              }}
              rowKey={(row) => `${row.createdAt}-${row.name}`}
              emptyMessage={
                clientSearch ? 'No registered apps match this filter.' : 'No apps registered.'
              }
            />
          )}
        </SectionCard>
      </div>
    </>
  )
}
