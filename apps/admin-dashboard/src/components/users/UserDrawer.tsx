import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Link from 'next/link'
import { useState } from 'react'
import toast from 'react-hot-toast'
import { LuShield, LuShieldOff, LuTrash2 } from 'react-icons/lu'

import { Avatar } from '@/components/ui/Avatar'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { ConnectedAppsBadges } from '@/components/ui/ConnectedAppsBadges'
import { CopyButton } from '@/components/ui/CopyButton'
import { Drawer } from '@/components/ui/Drawer'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { Loading } from '@/components/ui/Loading'
import { useAdminAuth } from '@/contexts/AdminAuthContext'
import { resolveUserConnectedApps, useUserConnectedApps } from '@/lib/adminConnectedApps'
import { afterAdminRoleChanged, afterUserErased } from '@/services/adminCache'
import { deleteUserAccount, fetchUserDetail, setAdminRole } from '@/services/api'
import { formatBytes, formatDateTime, formatRelative, userLabel } from '@/utils/format'

interface UserDrawerProps {
  userId: string | null
  onClose: () => void
}

export function UserDrawer({ userId, onClose }: UserDrawerProps) {
  const queryClient = useQueryClient()
  const { user: currentAdmin } = useAdminAuth()
  const [roleDialogOpen, setRoleDialogOpen] = useState(false)
  const [eraseDialogOpen, setEraseDialogOpen] = useState(false)

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['admin', 'users', 'detail', userId],
    queryFn: () => fetchUserDetail(userId as string),
    enabled: Boolean(userId)
  })

  const connectedAppsState = useUserConnectedApps({ enabled: Boolean(userId) })
  const connectedAppsView = resolveUserConnectedApps(connectedAppsState, userId)

  const roleMutation = useMutation({
    mutationFn: ({
      targetUserId,
      grant,
      reason
    }: {
      targetUserId: string
      grant: boolean
      reason?: string
    }) => setAdminRole(targetUserId, grant, reason),
    onSuccess: (res, vars) => {
      toast.success(res.is_admin ? 'Admin access granted.' : 'Admin access revoked.')
      setRoleDialogOpen(false)
      afterAdminRoleChanged(queryClient, vars.targetUserId)
    },
    onError: (err: Error) => {
      toast.error(err.message)
    }
  })

  const eraseMutation = useMutation({
    mutationFn: (targetUserId: string) => deleteUserAccount(targetUserId),
    onSuccess: (_res, targetUserId) => {
      toast.success('Account erased and banned.')
      setEraseDialogOpen(false)
      afterUserErased(queryClient, targetUserId)
    },
    onError: (err: Error) => {
      toast.error(err.message)
    }
  })

  const displayName = data
    ? userLabel(data.fullName || data.username, data.email) || data.id
    : 'User'
  const isSelf = Boolean(userId && currentAdmin?.id === userId)
  const isErased = Boolean(data?.deletedAt)
  const isBanned = Boolean(data?.auth?.bannedUntil && new Date(data.auth.bannedUntil) > new Date())
  const canGrant = Boolean(data && !isSelf && !isErased && !isBanned && !data.auth?.isAnonymous)
  const confirmEraseToken = data?.email || data?.username || 'ERASE'

  return (
    <>
      <Drawer
        isOpen={Boolean(userId)}
        onClose={onClose}
        title={displayName}
        subtitle={data?.email ?? userId ?? undefined}>
        {isLoading && <Loading />}

        {error && (
          <ErrorBanner
            message={error instanceof Error ? error.message : 'Failed to load user details.'}
            onRetry={() => void refetch()}
          />
        )}

        {data && (
          <div className="space-y-6">
            <div className="flex items-start gap-3">
              <Avatar
                userId={data.id}
                avatarUpdatedAt={data.avatarUpdatedAt}
                src={data.avatarUrl}
                name={data.fullName || data.username}
                email={data.email}
                size="lg"
              />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold">{displayName}</span>
                  {data.isAdmin && <span className="badge badge-xs badge-primary">Admin</span>}
                  {isErased && <span className="badge badge-xs badge-error">Erased</span>}
                  {isBanned && <span className="badge badge-xs badge-warning">Banned</span>}
                  {data.auth?.isAnonymous && (
                    <span className="badge badge-xs badge-ghost">Anonymous</span>
                  )}
                </div>
                <div className="text-base-content/65 flex items-center gap-1 font-mono text-xs">
                  <span className="truncate">{data.id}</span>
                  <CopyButton value={data.id} label="Copy user ID" />
                </div>
                {data.email && (
                  <div className="text-base-content/75 flex items-center gap-1 text-xs">
                    <span className="truncate">{data.email}</span>
                    <CopyButton value={data.email} label="Copy email" />
                  </div>
                )}
              </div>
            </div>

            <dl className="bg-base-200/70 border-base-300 rounded-field grid grid-cols-2 gap-3 border p-3 text-xs">
              <div>
                <dt className="text-base-content/60">Status</dt>
                <dd className="mt-0.5 font-medium">{data.status}</dd>
              </div>
              <div>
                <dt className="text-base-content/60">Auth provider</dt>
                <dd className="mt-0.5 font-medium">{data.auth?.provider ?? '-'}</dd>
              </div>
              <div>
                <dt className="text-base-content/60">Created</dt>
                <dd className="mt-0.5 tabular-nums">
                  {data.createdAt ? formatDateTime(data.createdAt) : '-'}
                </dd>
              </div>
              <div>
                <dt className="text-base-content/60">Last sign-in</dt>
                <dd className="mt-0.5 tabular-nums">
                  {data.auth?.lastSignInAt ? formatRelative(data.auth.lastSignInAt) : 'Never'}
                </dd>
              </div>
              <div>
                <dt className="text-base-content/60">Email confirmed</dt>
                <dd className="mt-0.5">
                  {data.auth?.emailConfirmedAt
                    ? formatDateTime(data.auth.emailConfirmedAt)
                    : 'Unconfirmed'}
                </dd>
              </div>
              <div>
                <dt className="text-base-content/60">Joined workspaces</dt>
                <dd className="mt-0.5 tabular-nums">{data.joinedWorkspacesCount}</dd>
              </div>
            </dl>

            <div className="border-base-300 rounded-field flex items-center justify-between gap-3 border p-3.5">
              <div>
                <div className="text-sm font-medium">Administrator access</div>
                <p className="text-base-content/60 text-xs">
                  {isSelf
                    ? 'You cannot change your own admin role.'
                    : data.isAdmin
                      ? 'This account can access and mutate admin routes.'
                      : canGrant
                        ? 'Grant full dashboard access to this account.'
                        : 'Erased, banned, or anonymous accounts cannot be admins.'}
                </p>
              </div>
              <button
                type="button"
                disabled={isSelf || (!data.isAdmin && !canGrant)}
                onClick={() => setRoleDialogOpen(true)}
                className={`btn btn-sm shrink-0 gap-1.5 ${
                  data.isAdmin ? 'btn-outline' : 'btn-primary'
                }`}>
                {data.isAdmin ? (
                  <>
                    <LuShieldOff className="h-3.5 w-3.5" aria-hidden />
                    Revoke admin
                  </>
                ) : (
                  <>
                    <LuShield className="h-3.5 w-3.5" aria-hidden />
                    Grant admin
                  </>
                )}
              </button>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">
                  Owned pads ({data.documents.liveCount} live
                  {data.documents.trashedCount > 0 ? `, ${data.documents.trashedCount} trash` : ''})
                </h3>
                {data.documents.liveCount > 0 && (
                  <Link
                    href={`/documents?owner=${encodeURIComponent(data.id)}`}
                    className="link link-primary text-xs">
                    Open in Documents
                  </Link>
                )}
              </div>

              {data.documents.items.length === 0 ? (
                <p className="text-base-content/60 text-xs">No owned pads.</p>
              ) : (
                <ul className="divide-base-300/70 border-base-300 rounded-field divide-y border text-xs">
                  {data.documents.items.slice(0, 10).map((doc) => (
                    <li key={doc.id} className="flex items-center justify-between gap-2 px-3 py-2">
                      <div className="min-w-0">
                        <Link
                          href={`/documents?inspect=${encodeURIComponent(doc.slug)}`}
                          className="hover:text-primary block truncate font-medium">
                          {doc.title || doc.slug}
                        </Link>
                        <div className="text-base-content/55 truncate font-mono">{doc.slug}</div>
                      </div>
                      <div className="text-base-content/65 flex shrink-0 items-center gap-2 tabular-nums">
                        {doc.deletedAt && <span className="badge badge-xs badge-ghost">Trash</span>}
                        {doc.isPrivate && (
                          <span className="badge badge-xs badge-warning">Invite only</span>
                        )}
                        <span>{formatBytes(doc.headBytes)}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-semibold">Notification delivery</h3>
              <div className="text-base-content/75 text-xs">
                Email notifications:{' '}
                <span className="font-medium">
                  {data.delivery.emailEnabled
                    ? `Enabled (${data.delivery.emailFrequency ?? 'default'})`
                    : 'Off'}
                </span>
              </div>

              {data.delivery.pushDevices.length > 0 && (
                <ul className="divide-base-300/70 border-base-300 rounded-field divide-y border text-xs">
                  {data.delivery.pushDevices.map((sub) => (
                    <li key={sub.id} className="space-y-0.5 px-3 py-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium">
                          {sub.device_name || sub.platform}{' '}
                          <span className="text-base-content/55 font-normal">({sub.platform})</span>
                        </span>
                        <span
                          className={`badge badge-xs ${
                            sub.is_active ? 'badge-success' : 'badge-ghost'
                          }`}>
                          {sub.is_active ? 'Active' : 'Inactive'}
                        </span>
                      </div>
                      {sub.last_error && (
                        <div className="truncate text-[var(--error-ink)]">
                          {sub.failed_count} failures: {sub.last_error}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              {data.delivery.bounces.length > 0 && (
                <div className="space-y-1 pt-1">
                  <div className="text-xs font-medium text-[var(--error-ink)]">
                    Recent email bounces ({data.delivery.bounces.length})
                  </div>
                  <ul className="divide-base-300/70 border-base-300 rounded-field divide-y border text-xs">
                    {data.delivery.bounces.map((b) => (
                      <li
                        key={b.id}
                        className="flex items-center justify-between gap-2 px-3 py-1.5">
                        <span className="truncate">
                          <span className="font-medium">{b.bounce_type}</span>
                          {b.reason ? ` — ${b.reason}` : ''}
                        </span>
                        <span className="text-base-content/55 shrink-0 tabular-nums">
                          {formatRelative(b.created_at)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-semibold">
                Connected apps
                {connectedAppsView.kind === 'apps' ? ` (${connectedAppsView.apps.length})` : ''}
              </h3>
              <ConnectedAppsBadges view={connectedAppsView} variant="list" />
            </div>

            <div className="border-error/30 bg-error/5 rounded-field space-y-2 border p-3.5">
              <div className="text-sm font-semibold text-[var(--error-ink)]">Erase account</div>
              <p className="text-base-content/75 text-xs">
                Clears profile fields, removes avatar files, deletes push subscriptions and pending
                emails, and permanently bans sign-in. Owned pads remain intact.
              </p>
              <button
                type="button"
                disabled={data.isAdmin || isErased}
                onClick={() => setEraseDialogOpen(true)}
                className="btn btn-error btn-sm gap-1.5">
                <LuTrash2 className="h-3.5 w-3.5" aria-hidden />
                {isErased ? 'Account already erased' : 'Erase account'}
              </button>
              {data.isAdmin && (
                <p className="text-base-content/60 text-xs">Revoke admin access before erasing.</p>
              )}
            </div>
          </div>
        )}
      </Drawer>

      <ConfirmDialog
        isOpen={roleDialogOpen}
        onClose={() => setRoleDialogOpen(false)}
        onConfirm={(reason) => {
          if (userId) roleMutation.mutate({ targetUserId: userId, grant: !data?.isAdmin, reason })
        }}
        title={data?.isAdmin ? 'Revoke admin access' : 'Grant admin access'}
        description={
          data?.isAdmin
            ? `Remove administrator access from ${displayName}. Their active session loses admin routes immediately.`
            : `Grant full administrator access to ${displayName}.`
        }
        confirmLabel={data?.isAdmin ? 'Revoke admin' : 'Grant admin'}
        confirmTone={data?.isAdmin ? 'warning' : 'primary'}
        showReasonInput
        isPending={roleMutation.isPending}
      />

      <ConfirmDialog
        isOpen={eraseDialogOpen}
        onClose={() => setEraseDialogOpen(false)}
        onConfirm={() => {
          if (userId) eraseMutation.mutate(userId)
        }}
        title="Erase user account"
        description={`This soft-deletes ${displayName}, removes their avatar and push devices, and permanently bans sign-in.`}
        confirmLabel="Erase account"
        confirmTone="error"
        requireTypedText={confirmEraseToken}
        isPending={eraseMutation.isPending}
      />
    </>
  )
}
