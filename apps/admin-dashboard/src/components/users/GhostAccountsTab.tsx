import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { LuMail, LuTrash2 } from 'react-icons/lu'

import { MetricTile } from '@/components/cards/MetricTile'
import { SectionCard } from '@/components/cards/SectionCard'
import { BulkActionBar } from '@/components/tables/BulkActionBar'
import { type Column, DataTable } from '@/components/tables/DataTable'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { useBulkSelection } from '@/hooks/useBulkSelection'
import { afterUserErased } from '@/services/adminCache'
import {
  bulkDeleteGhostAccounts,
  deleteGhostAccount,
  fetchGhostAccounts,
  fetchGhostDeletionImpact,
  fetchGhostSummary,
  resendGhostConfirmation
} from '@/services/api'
import type { GhostAccount, GhostType } from '@/types'
import { formatDate } from '@/utils/format'

const EMPTY_GHOSTS: GhostAccount[] = []
const getGhostId = (g: GhostAccount) => g.id

export const GHOST_TYPE_LABELS: Record<GhostType, { label: string; badge: string }> = {
  unconfirmed_magic_link: { label: 'Unconfirmed email', badge: 'badge-warning' },
  stale_unconfirmed: { label: 'Stale unconfirmed (>30d)', badge: 'badge-error' },
  abandoned_sso: { label: 'Abandoned SSO', badge: 'badge-warning' },
  never_signed_in: { label: 'Never signed in', badge: 'badge-info' },
  orphaned_auth: { label: 'Orphaned auth', badge: 'badge-ghost' },
  stale_anonymous: { label: 'Stale anonymous (90d+)', badge: 'badge-ghost' },
  anonymous_session: { label: 'Anonymous session', badge: 'badge-ghost' }
}

export function GhostAccountsTab() {
  const queryClient = useQueryClient()
  const [minAge, setMinAge] = useState(7)
  const [ghostType, setGhostType] = useState('')
  const [page, setPage] = useState(1)
  const [singleTarget, setSingleTarget] = useState<GhostAccount | null>(null)
  const [bulkOpen, setBulkOpen] = useState(false)

  const summaryQuery = useQuery({
    queryKey: ['admin', 'users', 'ghost-summary', minAge],
    queryFn: () => fetchGhostSummary(minAge),
    placeholderData: keepPreviousData,
    staleTime: 2 * 60_000
  })

  const listQuery = useQuery({
    queryKey: ['admin', 'users', 'ghost-accounts', { minAge, ghostType, page }],
    queryFn: () =>
      fetchGhostAccounts({
        minAgeDays: minAge,
        ghostType: ghostType || undefined,
        includeAnonymous: false,
        page,
        perPage: 20
      }),
    placeholderData: keepPreviousData
  })

  const impactQuery = useQuery({
    queryKey: ['admin', 'users', 'ghost-impact', singleTarget?.id],
    queryFn: () => fetchGhostDeletionImpact(singleTarget!.id),
    enabled: Boolean(singleTarget?.id)
  })

  const ghosts = listQuery.data?.ghosts ?? EMPTY_GHOSTS
  const bulk = useBulkSelection(ghosts, getGhostId)

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteGhostAccount(id),
    onSuccess: (res, id) => {
      toast.success(
        res.strategy === 'soft_delete'
          ? 'Account soft-deleted and banned to preserve history.'
          : 'Ghost account deleted.'
      )
      setSingleTarget(null)
      afterUserErased(queryClient, id)
    },
    onError: (err: Error) => toast.error(err.message)
  })

  const bulkDeleteMutation = useMutation({
    mutationFn: ({ ids, reason }: { ids: string[]; reason?: string }) =>
      bulkDeleteGhostAccounts(ids, reason),
    onSuccess: (res) => {
      const done = res.hard_deleted + res.soft_deleted
      toast.success(`Removed ${done} account(s)${res.failed > 0 ? ` (${res.failed} failed)` : ''}.`)
      setBulkOpen(false)
      bulk.clearSelection()
      afterUserErased(queryClient)
    },
    onError: (err: Error) => toast.error(err.message)
  })

  const resendMutation = useMutation({
    mutationFn: (userId: string) => resendGhostConfirmation(userId),
    onSuccess: () => toast.success('Confirmation email resent.'),
    onError: (err: Error) => toast.error(err.message)
  })

  const columns: Column<GhostAccount>[] = useMemo(
    () => [
      {
        key: 'select',
        header: (
          <input
            type="checkbox"
            aria-label="Select all ghost accounts on this page"
            className="checkbox checkbox-xs"
            checked={bulk.isAllSelected}
            ref={(el) => {
              if (el) el.indeterminate = bulk.isPartialSelected
            }}
            onChange={bulk.toggleAll}
          />
        ),
        render: (g) => (
          <input
            type="checkbox"
            aria-label={`Select ${g.email || g.id}`}
            className="checkbox checkbox-xs"
            checked={bulk.isSelected(g.id)}
            onChange={() => bulk.toggleItem(g.id)}
          />
        )
      },
      {
        key: 'email',
        header: 'Account',
        render: (g) => (
          <div className="min-w-0">
            <div className="max-w-60 truncate font-medium">{g.email || 'No email'}</div>
            <div className="text-base-content/55 truncate font-mono text-xs">{g.id}</div>
          </div>
        )
      },
      {
        key: 'ghost_type',
        header: 'Category',
        render: (g) => {
          const meta = GHOST_TYPE_LABELS[g.ghost_type] ?? {
            label: g.ghost_type,
            badge: 'badge-ghost'
          }
          return <span className={`badge badge-xs ${meta.badge}`}>{meta.label}</span>
        }
      },
      {
        key: 'provider',
        header: 'Provider',
        render: (g) => <span className="text-xs capitalize">{g.provider}</span>
      },
      { key: 'age_days', header: 'Age', align: 'right', render: (g) => `${g.age_days}d` },
      {
        key: 'created_at',
        header: 'Created',
        className: 'whitespace-nowrap text-xs text-base-content/65 tabular-nums',
        render: (g) => formatDate(g.created_at)
      },
      {
        key: 'actions',
        header: '',
        align: 'right',
        render: (g) => {
          const canResend =
            Boolean(g.email) &&
            (g.ghost_type === 'unconfirmed_magic_link' || g.ghost_type === 'stale_unconfirmed')
          return (
            <div className="flex items-center justify-end gap-1">
              {canResend && (
                <button
                  type="button"
                  disabled={resendMutation.isPending}
                  onClick={() => resendMutation.mutate(g.id)}
                  className="btn btn-ghost btn-xs gap-1"
                  title="Resend confirmation email">
                  <LuMail className="h-3.5 w-3.5" aria-hidden />
                  Resend
                </button>
              )}
              <button
                type="button"
                onClick={() => setSingleTarget(g)}
                className="btn btn-ghost btn-xs gap-1 text-[var(--error-ink)]">
                <LuTrash2 className="h-3.5 w-3.5" aria-hidden />
                Erase
              </button>
            </div>
          )
        }
      }
    ],
    [bulk, resendMutation]
  )

  const summary = summaryQuery.data

  return (
    <>
      <div className="space-y-5">
        {summaryQuery.error && (
          <ErrorBanner
            message={
              summaryQuery.error instanceof Error
                ? summaryQuery.error.message
                : 'Failed to load ghost summary.'
            }
            onRetry={() => void summaryQuery.refetch()}
          />
        )}

        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <MetricTile
            label="Total ghost accounts"
            value={summary?.total_ghosts ?? 0}
            meta={
              summary ? `Of ${summary.total_auth_users.toLocaleString()} auth accounts` : undefined
            }
            loading={summaryQuery.isLoading}
          />
          <MetricTile
            label="Unconfirmed email"
            value={summary?.unconfirmed_magic_link ?? 0}
            meta={
              summary ? `${summary.stale_unconfirmed.toLocaleString()} older than 30d` : undefined
            }
            loading={summaryQuery.isLoading}
          />
          <MetricTile
            label="Never signed in"
            value={summary?.never_signed_in ?? 0}
            loading={summaryQuery.isLoading}
          />
          <MetricTile
            label="Orphaned auth"
            value={summary?.orphaned_auth ?? 0}
            loading={summaryQuery.isLoading}
          />
        </div>

        <SectionCard className="space-y-4 p-5">
          {listQuery.error && (
            <ErrorBanner
              message={
                listQuery.error instanceof Error
                  ? listQuery.error.message
                  : 'Failed to load ghost accounts.'
              }
              onRetry={() => void listQuery.refetch()}
            />
          )}

          <div className="flex flex-wrap items-center gap-3">
            <select
              aria-label="Minimum account age"
              value={minAge}
              onChange={(e) => {
                setMinAge(Number(e.target.value))
                setPage(1)
              }}
              className="select select-sm border-base-300">
              <option value={0}>Min age: Any (0d+)</option>
              <option value={7}>Min age: 7 days+</option>
              <option value={30}>Min age: 30 days+</option>
              <option value={90}>Min age: 90 days+</option>
            </select>

            <select
              aria-label="Filter by ghost category"
              value={ghostType}
              onChange={(e) => {
                setGhostType(e.target.value)
                setPage(1)
              }}
              className="select select-sm border-base-300">
              <option value="">Category: All ghosts</option>
              <option value="unconfirmed_magic_link">Unconfirmed email</option>
              <option value="stale_unconfirmed">Stale unconfirmed (&gt;30d)</option>
              <option value="never_signed_in">Never signed in</option>
              <option value="orphaned_auth">Orphaned auth</option>
            </select>
          </div>

          <BulkActionBar count={bulk.count} onClear={bulk.clearSelection}>
            <button
              type="button"
              onClick={() => setBulkOpen(true)}
              className="btn btn-error btn-sm gap-1.5">
              <LuTrash2 className="h-3.5 w-3.5" aria-hidden />
              Erase selected
            </button>
          </BulkActionBar>

          <DataTable
            columns={columns}
            data={ghosts}
            loading={listQuery.isLoading}
            fetching={listQuery.isFetching}
            rowKey={getGhostId}
            pagination={
              listQuery.data
                ? {
                    page,
                    totalPages: listQuery.data.totalPages,
                    total: listQuery.data.total,
                    pageSize: 20,
                    onPageChange: setPage
                  }
                : undefined
            }
            emptyMessage="No ghost accounts match these filters."
          />
        </SectionCard>
      </div>

      <ConfirmDialog
        isOpen={Boolean(singleTarget)}
        onClose={() => setSingleTarget(null)}
        onConfirm={() => {
          if (singleTarget) deleteMutation.mutate(singleTarget.id)
        }}
        title="Erase ghost account"
        description={
          singleTarget
            ? `Review dependency impact for ${singleTarget.email || singleTarget.id}. Accounts with messages or owned pads are soft-deleted and banned; empty accounts are hard-deleted.`
            : undefined
        }
        impact={
          impactQuery.isLoading ? (
            <div className="skeleton h-14 w-full" />
          ) : impactQuery.data ? (
            <ul className="space-y-1 text-xs tabular-nums">
              <li>Messages: {impactQuery.data.message_count.toLocaleString()}</li>
              <li>Channel memberships: {impactQuery.data.channel_memberships}</li>
              <li>Push subscriptions: {impactQuery.data.push_subscriptions}</li>
              <li>Queued emails: {impactQuery.data.email_queue_items}</li>
              <li>
                Strategy:{' '}
                <strong>
                  {impactQuery.data.has_blocking_messages
                    ? 'Soft-delete + ban (preserves chat history)'
                    : 'Hard-delete if no owned pads'}
                </strong>
              </li>
            </ul>
          ) : null
        }
        confirmLabel="Erase account"
        confirmTone="error"
        isPending={deleteMutation.isPending}
      />

      <ConfirmDialog
        isOpen={bulkOpen}
        onClose={() => setBulkOpen(false)}
        onConfirm={(reason) => bulkDeleteMutation.mutate({ ids: [...bulk.selectedIds], reason })}
        title={`Erase ${bulk.count} ghost accounts`}
        description="Each selected account is re-verified live before erasure. Admins and active accounts are skipped."
        confirmLabel={`Erase ${bulk.count} accounts`}
        confirmTone="error"
        requireTypedText={`DELETE ${bulk.count}`}
        showReasonInput
        isPending={bulkDeleteMutation.isPending}
      />
    </>
  )
}
