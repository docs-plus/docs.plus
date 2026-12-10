import {
  type FoldSnapshot,
  getFoldSnapshot,
  hasFoldChange,
  isFoldTransaction,
  isHeadingFolded
} from '@components/TipTap/extensions/heading-fold'
import { useStore } from '@stores'
import type { Transaction } from '@tiptap/pm/state'
import type { TocItem } from '@types'
import throttle from 'lodash/throttle'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'

import { buildNestedToc, type NestedTocNode } from '../utils/buildNestedToc'
import { transactionRequiresTocRebuild } from '../utils/headingTransaction'
import { outlineOf } from '../utils/outline'

const sameItem = (a: TocItem | undefined, b: TocItem): a is TocItem =>
  a !== undefined &&
  a.id === b.id &&
  a.level === b.level &&
  a.textContent === b.textContent &&
  a.open === b.open &&
  a.isTitle === b.isTitle

/** Reuse each unchanged row object, so memoized rows skip a render on an unrelated edit. */
function reuseItems(prev: TocItem[], next: TocItem[]): TocItem[] {
  const byId = new Map(prev.map((item) => [item.id, item]))
  let changed = prev.length !== next.length
  const merged = next.map((item, i) => {
    const old = byId.get(item.id)
    if (!sameItem(old, item)) {
      changed = true
      return item
    }
    if (prev[i] !== old) changed = true
    return old
  })
  return changed ? merged : prev
}

type TocState = { items: TocItem[]; nested: NestedTocNode<TocItem>[] }
const EMPTY_TOC: TocState = { items: [], nested: [] }

export function useToc() {
  const [{ items, nested }, setToc] = useState<TocState>(EMPTY_TOC)

  const editor = useStore((state) => state.settings.editor.instance)

  const foldSnapshotRef = useRef<FoldSnapshot>(getFoldSnapshot(undefined))

  const buildTocItems = useCallback(() => {
    if (!editor || editor.isDestroyed) return

    const foldSnap = getFoldSnapshot(editor.state)

    // An empty heading keeps its row, so the rows match the outline the move planner reads.
    const headings: TocItem[] = outlineOf(editor.state.doc).map((node) => ({
      id: node.id,
      level: node.level,
      textContent: node.text,
      open: !isHeadingFolded(editor.state, node.id),
      isTitle: node.isTitle
    }))

    setToc((prev) => {
      const next = reuseItems(prev.items, headings)
      return next === prev.items ? prev : { items: next, nested: buildNestedToc(next, prev.nested) }
    })
    foldSnapshotRef.current = foldSnap
  }, [editor])

  const toggleSection = useCallback(
    (id: string) => {
      if (!editor) return
      editor.commands.toggleFold(id)
    },
    [editor]
  )

  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) {
      setToc(EMPTY_TOC)
      return
    }

    foldSnapshotRef.current = getFoldSnapshot(editor.state)

    const HEADING_REBUILD_THROTTLE_MS = 100
    const throttledHeadingRebuild = throttle(() => buildTocItems(), HEADING_REBUILD_THROTTLE_MS, {
      leading: true,
      trailing: true
    })

    const handleTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (!transaction.docChanged && !isFoldTransaction(transaction)) return

      const nextSnap = getFoldSnapshot(editor.state)
      if (hasFoldChange(foldSnapshotRef.current, nextSnap)) {
        throttledHeadingRebuild.cancel()
        buildTocItems()
        return
      }
      // Keep reference-equality fast path warm after endAnimation clears `animating`.
      foldSnapshotRef.current = nextSnap

      if (!transactionRequiresTocRebuild(transaction)) return
      throttledHeadingRebuild()
    }

    editor.on('transaction', handleTransaction)
    buildTocItems()
    const initTimer = setTimeout(buildTocItems, 200)

    return () => {
      editor.off('transaction', handleTransaction)
      throttledHeadingRebuild.cancel()
      clearTimeout(initTimer)
    }
  }, [editor, buildTocItems])

  return { items, nested, toggleSection }
}
