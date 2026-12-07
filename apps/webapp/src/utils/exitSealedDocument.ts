import { useStore } from '@stores'

export const SEALED_IDB_WIPE_TIMEOUT_MS = 500

export interface ClearableMirror {
  clearData: () => Promise<unknown>
}

const defaultNavigate = (to: string) => window.location.assign(to)

function deleteIndexedDatabase(documentId: string): Promise<void> {
  if (
    !documentId ||
    typeof window === 'undefined' ||
    typeof window.indexedDB?.deleteDatabase !== 'function'
  ) {
    return Promise.resolve()
  }

  return new Promise<void>((resolve) => {
    try {
      const request = window.indexedDB.deleteDatabase(documentId)
      request.onsuccess = () => resolve()
      request.onerror = () => resolve()
      request.onblocked = () => resolve()
    } catch {
      resolve()
    }
  })
}

export async function wipeSealedMirror(
  documentId: string | undefined,
  persistence: ClearableMirror | null | undefined,
  timeoutMs = SEALED_IDB_WIPE_TIMEOUT_MS
): Promise<void> {
  const wipe = (async () => {
    if (persistence) {
      try {
        await persistence.clearData()
      } catch {
        // Fall through to deleteDatabase below.
      }
    }
    // y-indexeddb.clearData() does not return its deleteDB() promise, so wait for deletion here too.
    if (documentId) {
      await deleteIndexedDatabase(documentId)
    }
  })()

  let timer: ReturnType<typeof setTimeout> | null = null
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, Math.max(0, timeoutMs))
  })

  try {
    await Promise.race([wipe, timeout])
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

/** Tear down collab, wipe local IndexedDB under a timeout, then hard-nav. */
export async function exitSealedDocument(args: {
  to: string
  documentId?: string
  persistence?: ClearableMirror | null
  stopReconnect: () => void
  destroyProvider: () => void
  timeoutMs?: number
  navigate?: (to: string) => void
}): Promise<void> {
  args.stopReconnect()
  args.destroyProvider()
  useStore.getState().setWorkspaceSetting('hocuspocusProvider', null)
  await wipeSealedMirror(
    args.documentId,
    args.persistence,
    args.timeoutMs ?? SEALED_IDB_WIPE_TIMEOUT_MS
  )
  ;(args.navigate ?? defaultNavigate)(args.to)
}
