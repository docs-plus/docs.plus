import { useIsFetching, useQueryClient } from '@tanstack/react-query'
import Head from 'next/head'

import { DocumentDrawer } from '@/components/documents/DocumentDrawer'
import { DocumentListTab } from '@/components/documents/DocumentListTab'
import { MediaQuotaTab } from '@/components/documents/MediaQuotaTab'
import { StaleDocumentsTab } from '@/components/documents/StaleDocumentsTab'
import { PageHeader } from '@/components/layout/PageHeader'
import { useTableParams } from '@/hooks/useTableParams'

type DocsTab = 'live' | 'trash' | 'stale' | 'media'

export default function DocumentsPage() {
  const queryClient = useQueryClient()
  const { getParam, patchQuery } = useTableParams()
  const fetchingCount = useIsFetching({ queryKey: ['admin', 'documents'] })

  const rawTab = getParam('tab')
  const tab: DocsTab =
    rawTab === 'trash' || rawTab === 'stale' || rawTab === 'media' ? rawTab : 'live'
  const inspectSlug = getParam('inspect')

  return (
    <>
      <Head>
        <title>Documents | docs.plus Admin</title>
      </Head>

      <PageHeader
        title="Documents"
        subtitle="Manage live pads, Trash, stale cleanup, and chat media quotas."
        onRefresh={() => void queryClient.invalidateQueries({ queryKey: ['admin', 'documents'] })}
        refreshing={fetchingCount > 0}
      />

      <div className="space-y-5 p-6">
        <div
          role="tablist"
          aria-label="Document views"
          className="tabs tabs-border border-base-300 border-b">
          {(
            [
              { id: 'live', label: 'Live' },
              { id: 'trash', label: 'Trash' },
              { id: 'stale', label: 'Stale' },
              { id: 'media', label: 'Media Quota' }
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => patchQuery({ tab: item.id === 'live' ? null : item.id, page: null })}
              className={`tab font-medium ${tab === item.id ? 'tab-active' : ''}`}>
              {item.label}
            </button>
          ))}
        </div>

        {(tab === 'live' || tab === 'trash') && <DocumentListTab status={tab} />}
        {tab === 'stale' && <StaleDocumentsTab />}
        {tab === 'media' && <MediaQuotaTab />}
      </div>

      <DocumentDrawer slug={inspectSlug} onClose={() => patchQuery({ inspect: null }, 'replace')} />
    </>
  )
}
