import Router, { useRouter } from 'next/router'
import { useCallback, useMemo } from 'react'

import type { SortDirection } from '@/types'

interface TableParams {
  page: number
  search: string
  sortKey: string | null
  sortDirection: SortDirection
}

interface UseTableParamsOptions {
  defaultSortKey?: string
  defaultSortDirection?: SortDirection
}

/** Table page, search, sort, and custom query flags synced to the URL via shallow replace. */
export function useTableParams(options: UseTableParamsOptions = {}) {
  const router = useRouter()
  const { defaultSortKey = null, defaultSortDirection = 'desc' } = options

  const params: TableParams = useMemo(() => {
    if (!router.isReady) {
      return {
        page: 1,
        search: '',
        sortKey: defaultSortKey,
        sortDirection: defaultSortDirection
      }
    }

    const query = router.query
    const parsedPage = Number.parseInt(String(query.page ?? ''), 10)
    return {
      page: Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1,
      search: typeof query.search === 'string' ? query.search : '',
      sortKey: typeof query.sortKey === 'string' ? query.sortKey : defaultSortKey,
      sortDirection:
        query.sortDir === 'asc' || query.sortDir === 'desc' ? query.sortDir : defaultSortDirection
    }
  }, [router.isReady, router.query, defaultSortKey, defaultSortDirection])

  const patchQuery = useCallback(
    (patch: Record<string, string | null | undefined>, mode: 'replace' | 'push' = 'replace') => {
      const nextQuery = { ...Router.query }
      for (const [key, value] of Object.entries(patch)) {
        if (value === null || value === undefined || value === '') {
          delete nextQuery[key]
        } else {
          nextQuery[key] = value
        }
      }
      const nav = mode === 'push' ? Router.push : Router.replace
      void nav({ pathname: Router.pathname, query: nextQuery }, undefined, { shallow: true })
    },
    []
  )

  const updateParams = useCallback(
    (updates: Partial<TableParams>) => {
      const patch: Record<string, string | null> = {}

      if (updates.page !== undefined) {
        patch.page = updates.page <= 1 ? null : String(updates.page)
      }
      if (updates.search !== undefined) {
        patch.search = updates.search === '' ? null : updates.search
      }
      if (updates.sortKey !== undefined) {
        patch.sortKey =
          !updates.sortKey || updates.sortKey === defaultSortKey ? null : updates.sortKey
      }
      if (updates.sortDirection !== undefined) {
        patch.sortDir =
          updates.sortDirection === defaultSortDirection ? null : updates.sortDirection
      }

      patchQuery(patch, 'replace')
    },
    [defaultSortKey, defaultSortDirection, patchQuery]
  )

  const setPage = useCallback((page: number) => updateParams({ page }), [updateParams])
  const setSearch = useCallback(
    (search: string) => updateParams({ search, page: 1 }),
    [updateParams]
  )

  const handleSort = useCallback(
    (key: string) => {
      if (params.sortKey === key) {
        updateParams({
          sortDirection: params.sortDirection === 'asc' ? 'desc' : 'asc',
          page: 1
        })
      } else {
        updateParams({ sortKey: key, sortDirection: 'desc', page: 1 })
      }
    },
    [params.sortKey, params.sortDirection, updateParams]
  )

  const clearFilters = useCallback(() => {
    updateParams({
      search: '',
      sortKey: defaultSortKey,
      sortDirection: defaultSortDirection,
      page: 1
    })
  }, [updateParams, defaultSortKey, defaultSortDirection])

  const getParam = useCallback(
    (key: string): string | null => {
      if (!router.isReady) return null
      const val = router.query[key]
      return typeof val === 'string' && val.length > 0 ? val : null
    },
    [router.isReady, router.query]
  )

  return {
    ...params,
    isReady: router.isReady,
    getParam,
    patchQuery,
    setPage,
    setSearch,
    handleSort,
    clearFilters,
    updateParams
  }
}
