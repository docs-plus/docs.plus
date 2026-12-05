import { useAuthStore, useStore } from '@stores'
import type { Editor } from '@tiptap/core'
import type { Transaction } from '@tiptap/pm/state'
import { useEffect, useState } from 'react'

import {
  type AwarenessLike,
  collectSectionEditors,
  type SectionEditor
} from '../utils/resolveSectionEditors'

const SYNC_THROTTLE_MS = 300
const EMPTY: SectionEditor[] = []

type EditorsListener = (editors: SectionEditor[]) => void

interface SharedWatcher {
  editors: SectionEditor[]
  listeners: Set<EditorsListener>
  destroy: () => void
}

const watchers = new Map<string, SharedWatcher>()

function areEditorsEqual(a: readonly SectionEditor[], b: readonly SectionEditor[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id || a[i].name !== b[i].name || a[i].color !== b[i].color) {
      return false
    }
  }
  return true
}

function createSharedWatcher(headingId: string, selfUserId: string | null): SharedWatcher {
  const listeners = new Set<EditorsListener>()
  let current: SectionEditor[] = EMPTY
  let timer: number | null = null
  let attachedEditor: Editor | null = null
  let attachedAwareness: AwarenessLike | null = null

  const runSync = () => {
    const { editor, hocuspocusProvider } = useStore.getState().settings
    const next = collectSectionEditors(editor.instance, hocuspocusProvider, headingId, selfUserId)
    if (areEditorsEqual(current, next)) return
    current = next
    watcher.editors = next
    listeners.forEach((listener) => listener(next))
  }

  const scheduleSync = () => {
    if (timer !== null) return
    timer = window.setTimeout(() => {
      timer = null
      runSync()
    }, SYNC_THROTTLE_MS)
  }

  const onTransaction = ({ transaction }: { transaction: Transaction }) => {
    // Only document mutations shift heading ranges; ignore pure selection/caret transactions.
    if (!transaction.docChanged) return
    scheduleSync()
  }

  const detachListeners = () => {
    if (attachedAwareness?.off) {
      attachedAwareness.off('change', scheduleSync)
    }
    attachedAwareness = null
    if (attachedEditor && !attachedEditor.isDestroyed) {
      attachedEditor.off('transaction', onTransaction)
    }
    attachedEditor = null
  }

  const syncAttachments = (nextEditor: Editor | null, nextAwareness: AwarenessLike | null) => {
    if (nextEditor === attachedEditor && nextAwareness === attachedAwareness) return false
    detachListeners()
    if (nextAwareness?.on) {
      nextAwareness.on('change', scheduleSync)
      attachedAwareness = nextAwareness
    }
    if (nextEditor && !nextEditor.isDestroyed) {
      nextEditor.on('transaction', onTransaction)
      attachedEditor = nextEditor
    }
    runSync()
    return true
  }

  const initial = useStore.getState().settings
  const watcher: SharedWatcher = {
    editors: current,
    listeners,
    destroy: () => {
      unsubscribeStore()
      detachListeners()
      if (timer !== null) {
        window.clearTimeout(timer)
        timer = null
      }
    }
  }

  // Only inspect editor/awareness references; fast-path ignores unrelated store updates.
  const unsubscribeStore = useStore.subscribe((state) => {
    const nextEditor = state.settings.editor.instance ?? null
    const nextAwareness = state.settings.hocuspocusProvider?.awareness ?? null
    if (nextEditor === attachedEditor && nextAwareness === attachedAwareness) return
    syncAttachments(nextEditor, nextAwareness)
  })

  if (
    !syncAttachments(initial.editor.instance ?? null, initial.hocuspocusProvider?.awareness ?? null)
  ) {
    runSync()
  }

  return watcher
}

function subscribeSectionEditors(
  headingId: string,
  selfUserId: string | null,
  listener: EditorsListener
): () => void {
  const key = `${headingId}\0${selfUserId ?? ''}`
  let watcher = watchers.get(key)
  if (!watcher) {
    watcher = createSharedWatcher(headingId, selfUserId)
    watchers.set(key, watcher)
  }
  watcher.listeners.add(listener)
  listener(watcher.editors)

  return () => {
    const active = watchers.get(key)
    if (!active) return
    active.listeners.delete(listener)
    if (active.listeners.size === 0) {
      active.destroy()
      watchers.delete(key)
    }
  }
}

/**
 * Tracks remote collaborators whose document caret sits inside `headingId`.
 * Ref-counts a shared awareness + `docChanged` transaction watcher per `(headingId, selfUserId)`
 * only while `enabled` (Full Chat Mode toolbar or open Peek popover) and never retains
 * editor/provider instances in React render closures.
 */
export function useSectionEditors(headingId: string | null, enabled: boolean): SectionEditor[] {
  const selfUserId = useAuthStore((state) => state.profile?.id ?? null)
  const [editors, setEditors] = useState<SectionEditor[]>(EMPTY)

  useEffect(() => {
    if (!enabled || !headingId) {
      setEditors((prev) => (prev.length === 0 ? prev : EMPTY))
      return
    }
    return subscribeSectionEditors(headingId, selfUserId, (next) => {
      setEditors((prev) => (areEditorsEqual(prev, next) ? prev : next))
    })
  }, [enabled, headingId, selfUserId])

  return editors
}
