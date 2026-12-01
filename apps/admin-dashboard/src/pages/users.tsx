import { useIsFetching, useQueryClient } from '@tanstack/react-query'
import Head from 'next/head'

import { PageHeader } from '@/components/layout/PageHeader'
import { AnonymousSessionsTab } from '@/components/users/AnonymousSessionsTab'
import { GhostAccountsTab } from '@/components/users/GhostAccountsTab'
import { UserDirectoryTab } from '@/components/users/UserDirectoryTab'
import { UserDrawer } from '@/components/users/UserDrawer'
import { useTableParams } from '@/hooks/useTableParams'

type UsersTab = 'directory' | 'ghosts' | 'anonymous'

export default function UsersPage() {
  const queryClient = useQueryClient()
  const { getParam, patchQuery } = useTableParams()
  const fetchingCount = useIsFetching({ queryKey: ['admin', 'users'] })

  const rawTab = getParam('tab')
  const tab: UsersTab = rawTab === 'ghosts' || rawTab === 'anonymous' ? rawTab : 'directory'
  const inspectUserId = getParam('inspect')

  return (
    <>
      <Head>
        <title>Users | docs.plus Admin</title>
      </Head>

      <PageHeader
        title="Users"
        subtitle="Account directory, administrator access, and inactive account cleanup."
        onRefresh={() => void queryClient.invalidateQueries({ queryKey: ['admin', 'users'] })}
        refreshing={fetchingCount > 0}
      />

      <div className="space-y-5 p-6">
        <div
          role="tablist"
          aria-label="User views"
          className="tabs tabs-border border-base-300 border-b">
          {(
            [
              { id: 'directory', label: 'Directory' },
              { id: 'ghosts', label: 'Ghost Accounts' },
              { id: 'anonymous', label: 'Anonymous Sessions' }
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() =>
                patchQuery({ tab: item.id === 'directory' ? null : item.id, page: null })
              }
              className={`tab font-medium ${tab === item.id ? 'tab-active' : ''}`}>
              {item.label}
            </button>
          ))}
        </div>

        {tab === 'directory' && <UserDirectoryTab />}
        {tab === 'ghosts' && <GhostAccountsTab />}
        {tab === 'anonymous' && <AnonymousSessionsTab />}
      </div>

      <UserDrawer userId={inspectUserId} onClose={() => patchQuery({ inspect: null }, 'replace')} />
    </>
  )
}
