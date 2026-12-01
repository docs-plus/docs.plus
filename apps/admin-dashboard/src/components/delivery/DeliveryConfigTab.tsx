import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { LuCheck, LuMail, LuRefreshCw } from 'react-icons/lu'

import { MetricTile } from '@/components/cards/MetricTile'
import { SectionCard } from '@/components/cards/SectionCard'
import { type Column, DataTable } from '@/components/tables/DataTable'
import { CopyButton } from '@/components/ui/CopyButton'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import {
  fetchDigestGrouping,
  fetchEmailSetup,
  fetchPushRecentActivity,
  saveDigestGrouping,
  sendTestEmail
} from '@/services/api'
import type {
  DeliverySummaryResponse,
  DigestGrouping,
  EmailSetup,
  PushRecentActivity,
  TestSendResult
} from '@/types'
import { formatRelative } from '@/utils/format'

const EMAIL_STATUS_BADGE: Record<EmailSetup['status'], { className: string; text: string }> = {
  ready: { className: 'badge-success', text: 'Ready' },
  off: { className: 'badge-ghost', text: 'Off' },
  invalid: { className: 'badge-error', text: 'Invalid' }
}

const EMAIL_STATUS_TEXT: Record<EmailSetup['status'], string> = {
  ready: 'Email is configured and active.',
  off: 'Email is off. Queued messages are marked skipped.',
  invalid: 'Email configuration has errors. Fix the problems below.'
}

function connectionText(connection: EmailSetup['connection']): string {
  switch (connection.state) {
    case 'ok':
      return connection.note === 'send_only_key' ? 'Connected (send-only key)' : 'Connected'
    case 'failed':
      return `Failed: ${connection.kind} ${connection.code}`
    case 'timeout':
      return 'Timed out waiting for provider'
    case 'skipped':
      return 'Not checked'
  }
}

interface EnvValueRow {
  name: string
  value: string
  state?: 'set' | 'missing' | 'invalid'
  derived?: boolean
}

const STATE_BADGE = { set: 'badge-success', missing: 'badge-warning', invalid: 'badge-error' }
const STATE_LABEL = { set: 'Set', missing: 'Missing', invalid: 'Invalid' }

function toEnvRows(setup: EmailSetup): EnvValueRow[] {
  const rows: EnvValueRow[] = [
    { name: 'EMAIL_PROVIDER', value: setup.provider ?? '-' },
    { name: 'EMAIL_FROM', value: setup.from ?? '-' },
    { name: 'Key namespace', value: setup.namespace ?? '-', derived: true },
    { name: 'PUBLIC_RESTAPI_URL', value: setup.publicUrl ?? '-' },
    { name: 'SMTP_HOST', value: setup.smtp.host ?? '-' },
    { name: 'SMTP_PORT', value: String(setup.smtp.port) }
  ]
  for (const [name, state] of Object.entries(setup.secrets)) {
    rows.push({ name, value: state, state })
  }
  rows.push({
    name: 'RESEND_WEBHOOK_SECRET',
    value: setup.webhook.secret,
    state: setup.webhook.secret
  })
  return rows
}

const envColumns: Column<EnvValueRow>[] = [
  {
    key: 'name',
    header: 'Setting',
    render: (row) =>
      row.derived ? (
        <span className="text-xs">{row.name}</span>
      ) : (
        <code className="text-xs">{row.name}</code>
      )
  },
  {
    key: 'value',
    header: 'Value',
    render: (row) =>
      row.state ? (
        <span className={`badge badge-xs ${STATE_BADGE[row.state]}`}>{STATE_LABEL[row.state]}</span>
      ) : (
        <span className="text-xs break-all">{row.value}</span>
      )
  }
]

function testSendAnnouncement(result: TestSendResult | undefined, error: Error | null): string {
  if (error) return error.message
  if (!result) return ''
  return result.sent ? `Sent to ${result.to}.` : `Not sent: ${result.kind} ${result.code}`
}

interface DeliveryConfigTabProps {
  summary: DeliverySummaryResponse | undefined
  summaryLoading: boolean
}

export function DeliveryConfigTab({ summary, summaryLoading }: DeliveryConfigTabProps) {
  const queryClient = useQueryClient()
  const [digestGrouping, setDigestGrouping] = useState<DigestGrouping>('document')
  const [digestMaxKb, setDigestMaxKb] = useState<string>('90')
  const [digestDirty, setDigestDirty] = useState(false)

  const emailSetupQuery = useQuery({
    queryKey: ['admin', 'delivery', 'email-setup'],
    queryFn: ({ signal }) => fetchEmailSetup({ signal })
  })

  const digestQuery = useQuery({
    queryKey: ['admin', 'delivery', 'digest-grouping'],
    queryFn: fetchDigestGrouping
  })

  const recentPushQuery = useQuery({
    queryKey: ['admin', 'delivery', 'push-recent'],
    queryFn: () => fetchPushRecentActivity(15)
  })

  useEffect(() => {
    if (digestQuery.data && !digestDirty) {
      setDigestGrouping(digestQuery.data.grouping)
      setDigestMaxKb(String(digestQuery.data.maxKb))
    }
  }, [digestQuery.data, digestDirty])

  const liveProbeMutation = useMutation({
    mutationFn: () => fetchEmailSetup({ probe: true }),
    onSuccess: (fresh) => {
      queryClient.setQueryData(['admin', 'delivery', 'email-setup'], fresh)
      toast.success(
        fresh.connection.state === 'ok'
          ? 'Provider connection verified.'
          : `Connection check: ${connectionText(fresh.connection)}`
      )
    },
    onError: (err: Error) => toast.error(err.message)
  })

  const testSendMutation = useMutation({ mutationFn: sendTestEmail })

  const saveDigestMutation = useMutation({
    mutationFn: () => {
      const parsedKb = Number.parseInt(digestMaxKb, 10)
      if (!Number.isFinite(parsedKb) || parsedKb < 20 || parsedKb > 1024) {
        throw new Error('Max size must be a whole number between 20 and 1024 KB.')
      }
      return saveDigestGrouping({ grouping: digestGrouping, maxKb: parsedKb })
    },
    onSuccess: (saved) => {
      queryClient.setQueryData(['admin', 'delivery', 'digest-grouping'], saved)
      setDigestDirty(false)
      toast.success('Change digest settings saved.')
    },
    onError: (err: Error) => toast.error(err.message)
  })

  const recentPushColumns: Column<PushRecentActivity>[] = useMemo(
    () => [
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
            {r.device_name || r.platform}{' '}
            <span className="text-base-content/55">({r.platform})</span>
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
        className: 'whitespace-nowrap text-xs text-base-content/65',
        render: (r) => (r.last_used_at ? formatRelative(r.last_used_at) : '-')
      }
    ],
    []
  )

  const setup = emailSetupQuery.data
  const envBlock = setup?.envToAdd.join('\n') ?? ''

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

      <SectionCard className="space-y-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Email setup</h2>
            <p className="text-base-content/60 text-meta">
              Read-only. Every value comes from the host env file.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={liveProbeMutation.isPending}
              onClick={() => liveProbeMutation.mutate()}
              className="btn btn-outline btn-sm gap-1.5">
              <LuRefreshCw
                className={`h-3.5 w-3.5 ${liveProbeMutation.isPending ? 'animate-spin' : ''}`}
                aria-hidden
              />
              Test connection
            </button>
            <button
              type="button"
              disabled={testSendMutation.isPending}
              aria-busy={testSendMutation.isPending}
              onClick={() => testSendMutation.mutate()}
              className="btn btn-primary btn-sm gap-1.5">
              {testSendMutation.isPending ? (
                <span className="loading loading-spinner loading-xs" />
              ) : (
                <LuMail className="h-3.5 w-3.5" aria-hidden />
              )}
              Send test email
            </button>
          </div>
        </div>

        {emailSetupQuery.error && (
          <ErrorBanner
            message={
              emailSetupQuery.error instanceof Error
                ? emailSetupQuery.error.message
                : 'Failed to load email setup.'
            }
            onRetry={() => void emailSetupQuery.refetch()}
          />
        )}

        {testSendMutation.data?.sent === true && (
          <p className="text-sm text-[var(--success-ink)]">
            Sent test email to {testSendMutation.data.to}. Message id:{' '}
            <code>{testSendMutation.data.messageId}</code>
          </p>
        )}
        {testSendMutation.data?.sent === false && (
          <p className="text-sm text-[var(--error-ink)]">
            Test email failed: {testSendMutation.data.kind} {testSendMutation.data.code}
          </p>
        )}
        {testSendMutation.error && (
          <p className="text-sm text-[var(--error-ink)]">{testSendMutation.error.message}</p>
        )}
        <p role="status" className="sr-only">
          {testSendAnnouncement(testSendMutation.data, testSendMutation.error)}
        </p>

        {emailSetupQuery.isLoading && <div className="skeleton h-32 w-full" />}

        {setup && (
          <>
            <div className="bg-base-200/70 border-base-300 rounded-field space-y-1.5 border p-3.5 text-sm">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className={`badge badge-sm ${EMAIL_STATUS_BADGE[setup.status].className}`}>
                  {EMAIL_STATUS_BADGE[setup.status].text}
                </span>
                <span className="font-medium">{EMAIL_STATUS_TEXT[setup.status]}</span>
              </div>
              <div className="text-base-content/75 text-xs">
                Connection: <span className="font-medium">{connectionText(setup.connection)}</span>
                {' · '}Queue:{' '}
                {setup.queue.connected ? `${setup.queue.pending} pending` : 'disconnected'}
                {' · '}DLQ: {setup.queue.dlqDepth ?? '-'}
              </div>
              {setup.problems.length > 0 && (
                <ul className="list-inside list-disc text-xs text-[var(--error-ink)]">
                  {setup.problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              )}
            </div>

            <DataTable columns={envColumns} data={toEnvRows(setup)} rowKey={(r) => r.name} />

            <div className="border-base-300 space-y-1 border-t pt-3 text-xs">
              <div>
                <span className="text-base-content/60">Resend webhook URL: </span>
                <code className="break-all">
                  {setup.webhook.url ?? 'Set PUBLIC_RESTAPI_URL first'}
                </code>
              </div>
              <div className="text-base-content/70">
                {setup.latestBounce.state === 'found'
                  ? `Newest bounce: ${setup.latestBounce.email} (${setup.latestBounce.bounceType}, ${formatRelative(setup.latestBounce.bouncedAt)})`
                  : setup.latestBounce.state === 'none'
                    ? 'No bounce recorded in the last year.'
                    : 'Bounce list unavailable right now.'}
              </div>
            </div>

            {setup.envToAdd.length > 0 && (
              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold">Missing env lines</span>
                  <CopyButton value={envBlock} label="Copy missing env lines" />
                </div>
                <pre className="bg-base-200 rounded-field overflow-x-auto p-3 text-xs select-all">
                  {envBlock}
                </pre>
              </div>
            )}
          </>
        )}
      </SectionCard>

      <SectionCard className="space-y-4 p-5">
        <div>
          <h2 className="text-base font-semibold">Change digest settings</h2>
          <p className="text-base-content/60 text-meta">
            Runtime Redis configuration controlling how change digest emails group and cap size.
          </p>
        </div>

        {digestQuery.error && (
          <ErrorBanner
            message={
              digestQuery.error instanceof Error
                ? digestQuery.error.message
                : 'Failed to load change digest settings.'
            }
          />
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault()
            saveDigestMutation.mutate()
          }}
          className="flex flex-wrap items-end gap-4">
          <label className="space-y-1">
            <span className="text-base-content/70 text-meta block font-medium">Grouping</span>
            <select
              value={digestGrouping}
              onChange={(e) => {
                setDigestGrouping(e.target.value as DigestGrouping)
                setDigestDirty(true)
              }}
              className="select select-sm border-base-300">
              <option value="document">One email per pad</option>
              <option value="aggregate">Single combined digest</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-base-content/70 text-meta block font-medium">
              Max email size (KB)
            </span>
            <input
              type="number"
              min={20}
              max={1024}
              value={digestMaxKb}
              onChange={(e) => {
                setDigestMaxKb(e.target.value)
                setDigestDirty(true)
              }}
              className="input input-sm w-32 tabular-nums"
            />
          </label>

          <button
            type="submit"
            disabled={!digestDirty || saveDigestMutation.isPending}
            className="btn btn-primary btn-sm gap-1.5">
            {saveDigestMutation.isPending ? (
              <span className="loading loading-spinner loading-xs" />
            ) : (
              <LuCheck className="h-3.5 w-3.5" aria-hidden />
            )}
            Save settings
          </button>
        </form>
      </SectionCard>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <SectionCard className="space-y-4 p-5">
          <h2 className="text-base font-semibold">Push gateway and categories</h2>

          {summary?.pushGateway && (
            <dl className="bg-base-200/70 border-base-300 rounded-field grid grid-cols-2 gap-3 border p-3 text-xs">
              <div>
                <dt className="text-base-content/60">VAPID configured</dt>
                <dd className="mt-0.5 font-medium">
                  {summary.pushGateway.vapid_configured ? 'Yes' : 'No'}
                </dd>
              </div>
              <div>
                <dt className="text-base-content/60">BullMQ queue</dt>
                <dd className="mt-0.5 font-medium">
                  {summary.pushGateway.queue_connected ? 'Connected' : 'Disconnected'}
                </dd>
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
              <div className="text-base-content/65 text-meta flex items-center justify-between">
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
              message={
                recentPushQuery.error instanceof Error
                  ? recentPushQuery.error.message
                  : 'Failed to load recent push activity.'
              }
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
