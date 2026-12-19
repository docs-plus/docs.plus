import { keepPreviousData, useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { useMemo } from 'react'

import { SectionCard } from '@/components/cards/SectionCard'
import { type Column, DataTable } from '@/components/tables/DataTable'
import { Avatar } from '@/components/ui/Avatar'
import { ConnectedAppsBadges } from '@/components/ui/ConnectedAppsBadges'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { NotificationBadges } from '@/components/ui/NotificationBadges'
import { SearchInput } from '@/components/ui/SearchInput'
import { Tooltip } from '@/components/ui/Tooltip'
import { useTableParams } from '@/hooks/useTableParams'
import { resolveUserConnectedApps, useUserConnectedApps } from '@/lib/adminConnectedApps'
import { fetchUsers } from '@/services/api'
import type { User } from '@/types'
import { formatDate, formatRelative, userLabel } from '@/utils/format'

export function UserDirectoryTab() {
  const {
    page,
    search,
    sortKey,
    sortDirection,
    getParam,
    patchQuery,
    setPage,
    setSearch,
    handleSort
  } = useTableParams({ defaultSortKey: 'created_at', defaultSortDirection: 'desc' })

  const role = (getParam('role') === 'admin' ? 'admin' : 'all') as 'all' | 'admin'
  const status = (
    ['active', 'online', 'deleted', 'all'].includes(getParam('status') ?? '')
      ? getParam('status')
      : 'active'
  ) as 'active' | 'online' | 'deleted' | 'all'
  const delivery = (
    ['all', 'push', 'email', 'bounced'].includes(getParam('delivery') ?? '')
      ? getParam('delivery')
      : 'all'
  ) as 'all' | 'push' | 'email' | 'bounced'

  const query = useQuery({
    queryKey: [
      'admin',
      'users',
      'directory',
      { page, search, sortKey, sortDirection, role, status, delivery }
    ],
    queryFn: () =>
      fetchUsers({
        page,
        search,
        sortBy: sortKey ?? 'created_at',
        sortDir: sortDirection,
        role,
        status,
        delivery
      }),
    placeholderData: keepPreviousData
  })

  const connectedAppsState = useUserConnectedApps()

  const columns: Column<User>[] = useMemo(
    () => [
      {
        key: 'username',
        header: 'User',
        sortable: true,
        render: (u) => {
          const name = userLabel(u.full_name || u.username, u.email) || 'Unnamed'
          return (
            <div className="flex min-w-0 items-center gap-2.5">
              <Avatar
                userId={u.id}
                avatarUpdatedAt={u.avatar_updated_at}
                src={u.avatar_url}
                name={u.full_name || u.username}
                email={u.email}
                size="sm"
              />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="max-w-48 truncate font-medium">{name}</span>
                  {u.is_admin && <span className="badge badge-xs badge-primary">Admin</span>}
                  {u.deleted_at && <span className="badge badge-xs badge-error">Erased</span>}
                </div>
                {u.username && (
                  <div className="text-base-content/55 truncate text-xs">@{u.username}</div>
                )}
              </div>
            </div>
          )
        }
      },
      {
        key: 'email',
        header: 'Email',
        sortable: true,
        render: (u) => (
          <span className="text-base-content/80 block max-w-56 truncate text-xs">
            {u.email || '-'}
          </span>
        )
      },
      {
        key: 'status',
        header: 'Presence',
        sortable: true,
        render: (u) =>
          u.status === 'ONLINE' ? (
            <span className="badge badge-xs badge-success">Online</span>
          ) : (
            <span className="text-base-content/60 text-xs tabular-nums">
              {u.online_at ? formatRelative(u.online_at) : 'Never'}
            </span>
          )
      },
      {
        key: 'document_count',
        header: 'Pads',
        align: 'right',
        render: (u) =>
          u.document_count > 0 ? (
            <Link
              href={`/documents?owner=${encodeURIComponent(u.id)}`}
              onClick={(e) => e.stopPropagation()}
              className="link link-hover font-medium tabular-nums">
              {u.document_count.toLocaleString()}
            </Link>
          ) : (
            <span className="text-base-content/45">0</span>
          )
      },
      {
        key: 'notifications',
        header: 'Delivery',
        render: (u) => (
          <NotificationBadges
            web={u.notifications.web}
            ios={u.notifications.ios}
            android={u.notifications.android}
            email={u.notifications.email}
          />
        )
      },
      {
        key: 'connected_apps',
        header: (
          <Tooltip title="Apps with access: granted and not revoked" placement="bottom">
            <span
              tabIndex={0}
              className="rounded-field focus-visible:ring-primary inline-block outline-none focus-visible:ring-2">
              Connected apps
            </span>
          </Tooltip>
        ),
        render: (u) => (
          <ConnectedAppsBadges view={resolveUserConnectedApps(connectedAppsState, u.id)} />
        )
      },
      {
        key: 'created_at',
        header: 'Joined',
        sortable: true,
        className: 'whitespace-nowrap text-xs text-base-content/65 tabular-nums',
        render: (u) => formatDate(u.created_at)
      }
    ],
    [connectedAppsState]
  )

  return (
    <SectionCard className="space-y-4 p-5">
      {query.error && (
        <ErrorBanner
          message={query.error instanceof Error ? query.error.message : 'Failed to fetch users.'}
          onRetry={() => void query.refetch()}
        />
      )}

      <div className="flex flex-wrap items-center gap-3">
        <SearchInput
          value={search}
          onSearch={setSearch}
          placeholder="Search username, name, or email"
          className="w-full sm:max-w-sm"
        />

        <select
          aria-label="Filter by role"
          value={role}
          onChange={(e) =>
            patchQuery({ role: e.target.value === 'all' ? null : e.target.value, page: null })
          }
          className="select select-sm border-base-300">
          <option value="all">Role: All</option>
          <option value="admin">Role: Admins</option>
        </select>

        <select
          aria-label="Filter by account status"
          value={status}
          onChange={(e) =>
            patchQuery({ status: e.target.value === 'active' ? null : e.target.value, page: null })
          }
          className="select select-sm border-base-300">
          <option value="active">Status: Active</option>
          <option value="online">Status: Online now</option>
          <option value="deleted">Status: Erased</option>
          <option value="all">Status: All</option>
        </select>

        <select
          aria-label="Filter by notification channel"
          value={delivery}
          onChange={(e) =>
            patchQuery({ delivery: e.target.value === 'all' ? null : e.target.value, page: null })
          }
          className="select select-sm border-base-300">
          <option value="all">Delivery: All</option>
          <option value="push">Delivery: Active push</option>
          <option value="email">Delivery: Email enabled</option>
          <option value="bounced">Delivery: Bounced email</option>
        </select>
      </div>

      <DataTable
        columns={columns}
        data={query.data?.data ?? []}
        loading={query.isLoading}
        fetching={query.isFetching}
        rowKey={(u) => u.id}
        onRowClick={(u) => patchQuery({ inspect: u.id }, 'push')}
        sorting={{ sortKey, sortDirection, onSort: handleSort }}
        pagination={
          query.data
            ? {
                page,
                totalPages: query.data.totalPages,
                total: query.data.total,
                pageSize: 20,
                onPageChange: setPage
              }
            : undefined
        }
        emptyMessage="No users match these filters."
      />
    </SectionCard>
  )
}
