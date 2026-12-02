import { useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { useState } from 'react'
import { LuExternalLink, LuEye, LuEyeOff, LuLock, LuLockOpen, LuTrash2 } from 'react-icons/lu'

import {
  type DocumentActionTarget,
  DocumentFlagDialog,
  DocumentPurgeDialog
} from '@/components/documents/DocumentActionDialogs'
import { Avatar } from '@/components/ui/Avatar'
import { CopyButton } from '@/components/ui/CopyButton'
import { Drawer } from '@/components/ui/Drawer'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { Loading } from '@/components/ui/Loading'
import { APP_URL } from '@/constants/config'
import { fetchDocumentDetail } from '@/services/api'
import { formatBytes, formatDateTime, formatRelative } from '@/utils/format'

interface DocumentDrawerProps {
  slug: string | null
  onClose: () => void
}

export function DocumentDrawer({ slug, onClose }: DocumentDrawerProps) {
  const [flagField, setFlagField] = useState<'isPrivate' | 'readOnly' | null>(null)
  const [purgeOpen, setPurgeOpen] = useState(false)

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['admin', 'document', slug],
    queryFn: () => fetchDocumentDetail(slug as string),
    enabled: Boolean(slug)
  })

  const isTrashed = Boolean(data?.deletedAt)
  const isOwnerless = !data?.owner?.id
  const canLock = Boolean(data && !isTrashed && !isOwnerless)

  const actionTarget: DocumentActionTarget | null = data
    ? {
        id: data.id,
        slug: data.slug,
        title: data.title,
        isPrivate: data.isPrivate,
        readOnly: data.readOnly
      }
    : null

  return (
    <>
      <Drawer
        isOpen={Boolean(slug)}
        onClose={onClose}
        title={data?.title || slug || 'Pad'}
        subtitle={data ? data.slug : undefined}
        headerActions={
          data && !isTrashed ? (
            <a
              href={`${APP_URL}/${encodeURIComponent(data.slug)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-ghost btn-sm gap-1">
              <LuExternalLink className="h-3.5 w-3.5" aria-hidden />
              Open
            </a>
          ) : undefined
        }>
        {isLoading && <Loading />}

        {error && (
          <ErrorBanner
            message={error instanceof Error ? error.message : 'Failed to load pad details.'}
            onRetry={() => void refetch()}
          />
        )}

        {data && (
          <div className="space-y-6">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className={`badge badge-sm ${isTrashed ? 'badge-error' : 'badge-success'}`}>
                  {isTrashed ? 'In Trash' : 'Live'}
                </span>
                <span
                  className={`badge badge-sm ${data.isPrivate ? 'badge-warning' : 'badge-ghost'}`}>
                  {data.isPrivate ? 'Invite only' : 'Public'}
                </span>
                {data.readOnly && <span className="badge badge-sm badge-info">Read-only</span>}
                {data.isLargeHead && (
                  <span className="badge badge-sm badge-warning">Large head (&ge; 4 MB)</span>
                )}
              </div>

              <div className="text-base-content/65 space-y-1 font-mono text-xs">
                <div className="flex items-center gap-1">
                  <span className="text-base-content/50">Slug:</span>
                  <span className="truncate">{data.slug}</span>
                  <CopyButton value={data.slug} label="Copy slug" />
                </div>
                <div className="flex items-center gap-1">
                  <span className="text-base-content/50">ID:</span>
                  <span className="truncate">{data.documentId}</span>
                  <CopyButton value={data.documentId} label="Copy document ID" />
                </div>
              </div>
            </div>

            <div className="border-base-300 rounded-field flex items-center justify-between gap-3 border p-3">
              {data.owner ? (
                <>
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Avatar
                      userId={data.owner.id}
                      avatarUpdatedAt={data.owner.avatarUpdatedAt}
                      src={data.owner.avatarUrl}
                      name={data.owner.fullName || data.owner.username}
                      email={data.owner.email}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium">
                        {data.owner.fullName || data.owner.username || data.owner.email}
                      </div>
                      {data.owner.email && (
                        <div className="text-base-content/60 truncate text-xs">
                          {data.owner.email}
                        </div>
                      )}
                    </div>
                  </div>
                  {data.owner.id && (
                    <Link
                      href={`/users?inspect=${encodeURIComponent(data.owner.id)}`}
                      onClick={onClose}
                      className="btn btn-ghost btn-xs shrink-0">
                      Inspect user
                    </Link>
                  )}
                </>
              ) : (
                <span className="text-base-content/60 text-xs">Ownerless pad</span>
              )}
            </div>

            <dl className="bg-base-200/70 border-base-300 rounded-field grid grid-cols-2 gap-3 border p-3 text-xs">
              <div>
                <dt className="text-base-content/60">Versions</dt>
                <dd className="mt-0.5 font-medium tabular-nums">
                  {data.versionCount.toLocaleString()}
                </dd>
              </div>
              <div>
                <dt className="text-base-content/60">Head size</dt>
                <dd className="mt-0.5 font-medium tabular-nums">{formatBytes(data.headBytes)}</dd>
              </div>
              <div>
                <dt className="text-base-content/60">All versions size</dt>
                <dd className="mt-0.5 font-medium tabular-nums">
                  {formatBytes(data.totalVersionBytes)}
                </dd>
              </div>
              <div>
                <dt className="text-base-content/60">Views (7d / 30d)</dt>
                <dd className="mt-0.5 font-medium tabular-nums">
                  {(data.views?.views_7d ?? 0).toLocaleString()} /{' '}
                  {(data.views?.views_30d ?? 0).toLocaleString()}
                </dd>
              </div>
              <div>
                <dt className="text-base-content/60">Created</dt>
                <dd className="mt-0.5 tabular-nums">{formatDateTime(data.createdAt)}</dd>
              </div>
              <div>
                <dt className="text-base-content/60">Updated</dt>
                <dd className="mt-0.5 tabular-nums">{formatRelative(data.updatedAt)}</dd>
              </div>
              {data.deletedAt && (
                <div className="col-span-2">
                  <dt className="text-[var(--error-ink)]">Trashed at</dt>
                  <dd className="mt-0.5 tabular-nums">{formatDateTime(data.deletedAt)}</dd>
                </div>
              )}
            </dl>

            {Object.keys(data.saveTriggers).length > 0 && (
              <div className="space-y-1.5">
                <h3 className="text-sm font-semibold">Version triggers</h3>
                <div className="flex flex-wrap gap-2">
                  {Object.entries(data.saveTriggers).map(([trigger, count]) => (
                    <span
                      key={trigger}
                      className="badge badge-sm badge-ghost border-base-300 border tabular-nums">
                      {trigger}: {count.toLocaleString()}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-2">
              <h3 className="text-sm font-semibold">Chat and media footprint</h3>
              {data.chat.hasWorkspace ? (
                <dl className="border-base-300 rounded-field grid grid-cols-3 gap-3 border p-3 text-xs">
                  <div>
                    <dt className="text-base-content/60">Channels</dt>
                    <dd className="mt-0.5 font-medium tabular-nums">{data.chat.channels}</dd>
                  </div>
                  <div>
                    <dt className="text-base-content/60">Messages</dt>
                    <dd className="mt-0.5 font-medium tabular-nums">
                      {data.chat.messages.toLocaleString()}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-base-content/60">Members</dt>
                    <dd className="mt-0.5 font-medium tabular-nums">{data.chat.members}</dd>
                  </div>
                  <div className="border-base-300/60 col-span-3 border-t pt-2">
                    <span className="text-base-content/60">Chat media: </span>
                    <span className="font-medium tabular-nums">
                      {formatBytes(data.chat.mediaBytes)} across{' '}
                      {data.chat.mediaObjects.toLocaleString()} objects
                    </span>
                  </div>
                </dl>
              ) : (
                <p className="text-base-content/60 text-xs">
                  No chat workspace created for this pad.
                </p>
              )}
            </div>

            <div className="border-base-300 rounded-field space-y-3 border p-3.5">
              <div className="text-sm font-semibold">Access controls</div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={isTrashed || (!data.isPrivate && isOwnerless)}
                  onClick={() => setFlagField('isPrivate')}
                  className="btn btn-outline btn-sm gap-1.5">
                  {data.isPrivate ? (
                    <>
                      <LuLockOpen className="h-3.5 w-3.5" aria-hidden />
                      Make public
                    </>
                  ) : (
                    <>
                      <LuLock className="h-3.5 w-3.5" aria-hidden />
                      Set invite only
                    </>
                  )}
                </button>
                <button
                  type="button"
                  disabled={isTrashed || data.isPrivate || (!data.readOnly && isOwnerless)}
                  onClick={() => setFlagField('readOnly')}
                  className="btn btn-outline btn-sm gap-1.5">
                  {data.readOnly ? (
                    <>
                      <LuEyeOff className="h-3.5 w-3.5" aria-hidden />
                      Allow editing
                    </>
                  ) : (
                    <>
                      <LuEye className="h-3.5 w-3.5" aria-hidden />
                      Set read-only
                    </>
                  )}
                </button>
              </div>
              {!canLock && (
                <p className="text-base-content/60 text-xs">
                  {isTrashed
                    ? 'Trashed pads cannot change access flags.'
                    : 'Assign an owner before turning on Invite only or Read-only.'}
                </p>
              )}
            </div>

            <div className="border-error/30 bg-error/5 rounded-field space-y-2 border p-3.5">
              <div className="text-sm font-semibold text-[var(--error-ink)]">Permanent purge</div>
              <p className="text-base-content/75 text-xs">
                Removes the pad, all saved versions, chat workspace, messages, and media attachments
                across both databases. This cannot be undone.
              </p>
              <button
                type="button"
                onClick={() => setPurgeOpen(true)}
                className="btn btn-error btn-sm gap-1.5">
                <LuTrash2 className="h-3.5 w-3.5" aria-hidden />
                Purge permanently
              </button>
            </div>
          </div>
        )}
      </Drawer>

      <DocumentFlagDialog
        target={flagField && actionTarget ? { doc: actionTarget, field: flagField } : null}
        onClose={() => setFlagField(null)}
      />

      <DocumentPurgeDialog
        target={purgeOpen && actionTarget ? actionTarget : null}
        onClose={() => setPurgeOpen(false)}
        onPurged={onClose}
      />
    </>
  )
}
