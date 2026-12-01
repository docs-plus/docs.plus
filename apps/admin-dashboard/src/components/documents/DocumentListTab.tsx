import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { LuX } from 'react-icons/lu'

import { SectionCard } from '@/components/cards/SectionCard'
import { ActionsDropdown } from '@/components/documents/ActionsDropdown'
import {
  type DocumentActionTarget,
  DocumentFlagDialog,
  DocumentPurgeDialog
} from '@/components/documents/DocumentActionDialogs'
import { type Column, DataTable } from '@/components/tables/DataTable'
import { Avatar } from '@/components/ui/Avatar'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { SearchInput } from '@/components/ui/SearchInput'
import { useTableParams } from '@/hooks/useTableParams'
import { fetchDocuments } from '@/services/api'
import type { Document } from '@/types'
import { formatBytes, formatRelative } from '@/utils/format'

const LARGE_HEAD_BYTES = 4 * 1024 * 1024

const toTarget = (doc: Document): DocumentActionTarget => ({
  id: doc.id,
  slug: doc.docId,
  title: doc.title,
  isPrivate: doc.isPrivate,
  readOnly: doc.readOnly
})

interface DocumentListTabProps {
  status: 'live' | 'trash'
}

export function DocumentListTab({ status }: DocumentListTabProps) {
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
  } = useTableParams({ defaultSortKey: 'updatedAt', defaultSortDirection: 'desc' })

  const ownerId = getParam('owner') ?? undefined
  const [flagDialog, setFlagDialog] = useState<{
    doc: DocumentActionTarget
    field: 'isPrivate' | 'readOnly'
  } | null>(null)
  const [purgeTarget, setPurgeTarget] = useState<DocumentActionTarget | null>(null)

  const query = useQuery({
    queryKey: [
      'admin',
      'documents',
      'list',
      { status, page, search, sortKey, sortDirection, ownerId }
    ],
    queryFn: () =>
      fetchDocuments({
        page,
        limit: 20,
        status,
        sortBy: sortKey ?? 'updatedAt',
        sortDir: sortDirection,
        search,
        ownerId
      }),
    placeholderData: keepPreviousData
  })

  const columns: Column<Document>[] = useMemo(
    () => [
      {
        key: 'title',
        header: 'Pad title',
        sortable: true,
        render: (doc) => (
          <div className="min-w-0">
            <div className="max-w-64 truncate font-medium">{doc.title || doc.docId}</div>
            <div className="text-base-content/55 max-w-64 truncate font-mono text-xs">
              {doc.docId}
            </div>
          </div>
        )
      },
      {
        key: 'owner',
        header: 'Owner',
        render: (doc) =>
          doc.ownerId ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                patchQuery({ owner: doc.ownerId, page: null })
              }}
              className="hover:text-primary flex max-w-44 items-center gap-2 text-left">
              <Avatar
                userId={doc.ownerId}
                avatarUpdatedAt={doc.ownerAvatarUpdatedAt}
                src={doc.ownerAvatarUrl}
                name={doc.ownerName}
                email={doc.ownerEmail}
                size="xs"
              />
              <span className="truncate text-xs">
                {doc.ownerName || doc.ownerEmail || doc.ownerId.slice(0, 8)}
              </span>
            </button>
          ) : (
            <span className="text-base-content/45 text-xs">Ownerless</span>
          )
      },
      {
        key: 'access',
        header: 'Access',
        render: (doc) => (
          <div className="flex flex-wrap gap-1">
            {doc.isPrivate ? (
              <span className="badge badge-xs badge-warning">Invite only</span>
            ) : (
              <span className="badge badge-xs badge-ghost">Public</span>
            )}
            {doc.readOnly && <span className="badge badge-xs badge-info">Read-only</span>}
          </div>
        )
      },
      {
        key: 'versionCount',
        header: 'Versions',
        sortable: true,
        align: 'right',
        render: (doc) => doc.versionCount.toLocaleString()
      },
      {
        key: 'headBytes',
        header: 'Head size',
        sortable: true,
        align: 'right',
        render: (doc) => (
          <span
            className={
              doc.headBytes >= LARGE_HEAD_BYTES
                ? 'font-medium text-[var(--warning-ink)]'
                : undefined
            }>
            {formatBytes(doc.headBytes)}
          </span>
        )
      },
      {
        key: 'views7d',
        header: 'Views (7d)',
        align: 'right',
        render: (doc) => doc.views7d.toLocaleString()
      },
      {
        key: 'updatedAt',
        header: status === 'trash' ? 'Trashed' : 'Updated',
        sortable: true,
        className: 'whitespace-nowrap text-xs text-base-content/65 tabular-nums',
        render: (doc) => formatRelative(doc.deletedAt ?? doc.updatedAt)
      },
      {
        key: 'actions',
        header: '',
        align: 'right',
        render: (doc) => (
          <ActionsDropdown
            doc={doc}
            isUpdating={false}
            onInspect={() => patchQuery({ inspect: doc.docId }, 'push')}
            onTogglePrivate={() => setFlagDialog({ doc: toTarget(doc), field: 'isPrivate' })}
            onToggleReadOnly={() => setFlagDialog({ doc: toTarget(doc), field: 'readOnly' })}
            onDelete={() => setPurgeTarget(toTarget(doc))}
          />
        )
      }
    ],
    [status, patchQuery]
  )

  return (
    <>
      <SectionCard className="space-y-4 p-5">
        {query.error && (
          <ErrorBanner
            message={query.error instanceof Error ? query.error.message : 'Failed to fetch pads.'}
            onRetry={() => void query.refetch()}
          />
        )}

        <div className="flex flex-wrap items-center gap-3">
          <SearchInput
            value={search}
            onSearch={setSearch}
            placeholder="Search pad title, slug, owner name, or email"
            className="w-full sm:max-w-md"
          />
          {ownerId && (
            <span className="badge badge-soft badge-primary gap-1.5 py-3">
              <span className="font-mono text-xs">Owner: {ownerId.slice(0, 8)}</span>
              <button
                type="button"
                aria-label="Clear owner filter"
                onClick={() => patchQuery({ owner: null, page: null })}
                className="hover:opacity-75">
                <LuX className="h-3 w-3" aria-hidden />
              </button>
            </span>
          )}
        </div>

        <DataTable
          columns={columns}
          data={query.data?.data ?? []}
          loading={query.isLoading}
          fetching={query.isFetching}
          rowKey={(d) => String(d.id)}
          onRowClick={(d) => patchQuery({ inspect: d.docId }, 'push')}
          sorting={{ sortKey, sortDirection, onSort: handleSort }}
          pagination={
            query.data
              ? {
                  page,
                  totalPages: query.data.pagination.totalPages,
                  total: query.data.pagination.total,
                  pageSize: 20,
                  onPageChange: setPage
                }
              : undefined
          }
          emptyMessage={
            status === 'trash' ? 'Trash is empty.' : 'No live pads match these filters.'
          }
        />
      </SectionCard>

      <DocumentFlagDialog target={flagDialog} onClose={() => setFlagDialog(null)} />
      <DocumentPurgeDialog target={purgeTarget} onClose={() => setPurgeTarget(null)} />
    </>
  )
}
