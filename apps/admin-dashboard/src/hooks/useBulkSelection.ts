import { useCallback, useMemo, useRef, useState } from 'react'

const defaultGetKey = <T>(item: T): string => (item as { id: string }).id

/**
 * Bulk-selection state for data tables. Selection is pruned to the current `items`
 * so a filter change or refetch never leaves phantom ids in a bulk action.
 */
export function useBulkSelection<T>(items: T[], getKey: (item: T) => string = defaultGetKey) {
  const [rawSelectedIds, setRawSelectedIds] = useState<Set<string>>(() => new Set())
  const getKeyRef = useRef(getKey)
  getKeyRef.current = getKey

  const validIds = useMemo(() => new Set(items.map((item) => getKeyRef.current(item))), [items])

  const selectedIds = useMemo(
    () => new Set([...rawSelectedIds].filter((id) => validIds.has(id))),
    [rawSelectedIds, validIds]
  )

  const toggleItem = useCallback((id: string) => {
    setRawSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) {
        next.delete(id)
      } else {
        next.add(id)
      }
      return next
    })
  }, [])

  const toggleAll = useCallback(() => {
    setRawSelectedIds((prev) => {
      const visible = new Set([...prev].filter((id) => validIds.has(id)))
      if (visible.size === items.length && items.length > 0) {
        return new Set()
      }
      return new Set(items.map((item) => getKeyRef.current(item)))
    })
  }, [items, validIds])

  const clearSelection = useCallback(() => {
    setRawSelectedIds(new Set())
  }, [])

  const selectItems = useCallback((ids: string[]) => {
    setRawSelectedIds(new Set(ids))
  }, [])

  const selectedItems = useMemo(
    () => items.filter((i) => selectedIds.has(getKeyRef.current(i))),
    [items, selectedIds]
  )

  const isSelected = useCallback((id: string) => selectedIds.has(id), [selectedIds])

  const isAllSelected = useMemo(
    () => selectedIds.size === items.length && items.length > 0,
    [selectedIds.size, items.length]
  )

  const isPartialSelected = useMemo(
    () => selectedIds.size > 0 && selectedIds.size < items.length,
    [selectedIds.size, items.length]
  )

  return {
    selectedIds,
    selectedItems,
    count: selectedIds.size,
    isSelected,
    isAllSelected,
    isPartialSelected,
    toggleItem,
    toggleAll,
    clearSelection,
    selectItems
  }
}
