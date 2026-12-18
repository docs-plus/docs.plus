import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { LuMail, LuRefreshCw } from 'react-icons/lu'

import { SectionCard } from '@/components/cards/SectionCard'
import { type Column, DataTable } from '@/components/tables/DataTable'
import { CopyButton } from '@/components/ui/CopyButton'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { useAdminAuth } from '@/contexts/AdminAuthContext'
import { fetchEmailSetup, sendTestEmail } from '@/services/api'
import type { EmailSetup, TestSendResult, VapidStatus } from '@/types'
import { errorMessage, formatRelative } from '@/utils/format'

export const SERVICE_STATUS_BADGE: Record<VapidStatus, { className: string; text: string }> = {
  ready: { className: 'badge-success', text: 'Ready' },
  off: { className: 'badge-ghost', text: 'Off' },
  invalid: { className: 'badge-error', text: 'Invalid' }
}

const EMAIL_STATUS_TEXT: Record<EmailSetup['status'], string> = {
  ready: 'Email is configured and active.',
  off: 'Email is off. Queued messages are marked skipped.',
  invalid: 'Email configuration has errors. Fix the problems below.'
}

const SECRET_STATE_BADGE: Record<
  'set' | 'missing' | 'invalid',
  { className: string; label: string }
> = {
  set: { className: 'badge-success', label: 'Set' },
  missing: { className: 'badge-warning', label: 'Missing' },
  invalid: { className: 'badge-error', label: 'Invalid' }
}

interface EnvValueRow {
  name: string
  value: string
  state?: 'set' | 'missing' | 'invalid'
  derived?: boolean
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

function toEnvRows(setup: EmailSetup): EnvValueRow[] {
  const isSmtp = setup.provider?.toLowerCase() === 'smtp'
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
  if (!isSmtp) {
    rows.push({
      name: 'RESEND_WEBHOOK_SECRET',
      value: setup.webhook.secret,
      state: setup.webhook.secret
    })
  }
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
        <span className={`badge badge-xs ${SECRET_STATE_BADGE[row.state].className}`}>
          {SECRET_STATE_BADGE[row.state].label}
        </span>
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

export function EmailSetupCard() {
  const queryClient = useQueryClient()
  const { user: currentAdmin } = useAdminAuth()

  const emailSetupQuery = useQuery({
    queryKey: ['admin', 'delivery', 'email-setup'],
    queryFn: ({ signal }) => fetchEmailSetup({ signal }),
    staleTime: 5 * 60_000
  })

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

  const setup = emailSetupQuery.data
  const envBlock = setup?.envToAdd.join('\n') ?? ''
  const isSmtp = setup?.provider?.toLowerCase() === 'smtp'
  const canSendTestEmail = setup?.status === 'ready'

  return (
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
            disabled={testSendMutation.isPending || !canSendTestEmail}
            aria-busy={testSendMutation.isPending}
            title={
              !canSendTestEmail
                ? 'Email setup must be ready before sending a test email.'
                : undefined
            }
            onClick={() => testSendMutation.mutate()}
            className="btn btn-outline btn-sm gap-1.5">
            {testSendMutation.isPending ? (
              <span className="loading loading-spinner loading-xs" />
            ) : (
              <LuMail className="h-3.5 w-3.5" aria-hidden />
            )}
            Send test email
          </button>
          {currentAdmin?.email && (
            <span className="text-base-content/60 text-meta">To {currentAdmin.email}</span>
          )}
        </div>
      </div>

      {emailSetupQuery.error && (
        <ErrorBanner
          message={errorMessage(emailSetupQuery.error, 'Failed to load email setup.')}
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
              <span className={`badge badge-sm ${SERVICE_STATUS_BADGE[setup.status].className}`}>
                {SERVICE_STATUS_BADGE[setup.status].text}
              </span>
              <span className="font-medium">{EMAIL_STATUS_TEXT[setup.status]}</span>
            </div>
            <div className="text-base-content/70 text-xs">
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
            {!isSmtp && (
              <div>
                <span className="text-base-content/60">Resend webhook URL: </span>
                <code className="break-all">
                  {setup.webhook.url ?? 'Set PUBLIC_RESTAPI_URL first'}
                </code>
              </div>
            )}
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
  )
}
