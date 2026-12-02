import { getWorkspaceMemberLastLeft } from '@api'
import * as toast from '@components/toast'
import { useStore } from '@stores'

import type { CompareSinceOrigin } from './types'

/** The newest View owns the slot, whatever order two async reads land in. */
let armToken = 0
let inFlightKey: string | null = null

export interface ArmCompareFromLastLeftOptions {
  /** Frozen `notifications.baseline_at` when available; skips the live member lookup. */
  baselineAt?: string | null
  origin?: CompareSinceOrigin
}

function isValidIso(value: string | null | undefined): value is string {
  if (!value) return false
  return Number.isFinite(Date.parse(value))
}

/**
 * Arms Compare from a frozen `baseline_at` (when present) or the reader's
 * `last_connection_closed_at` (Last left) — never `notification.created_at`.
 * Scopes `pendingCompareSince` by `documentId` so switching pads never arms
 * the wrong document. Detached from the click so navigation is never blocked.
 */
export async function armCompareFromLastLeft(
  documentId: string | null,
  memberId?: string,
  options?: ArmCompareFromLastLeftOptions
): Promise<void> {
  const origin: CompareSinceOrigin = options?.origin ?? 'notification'
  const baselineAt = options?.baselineAt

  if (!documentId) {
    armToken += 1
    inFlightKey = null
    useStore.getState().clearPendingCompare()
    return
  }

  // Prefer the immutable baseline stamped on the notification row so a brief
  // reconnect before clicking never erases the compare window.
  if (isValidIso(baselineAt)) {
    armToken += 1
    inFlightKey = null
    useStore.getState().setPendingCompare({
      kind: 'since',
      documentId,
      since: baselineAt,
      origin
    })
    return
  }

  // No signed-in reader means no membership row to read, and "no earlier visit"
  // would name the wrong reason. Open History with no compare and stay quiet.
  if (!memberId) {
    armToken += 1
    inFlightKey = null
    useStore.getState().clearPendingCompare()
    return
  }

  // Dedupe concurrent clicks + hash arrival for the exact same (documentId, memberId).
  const key = `${documentId}:${memberId}`
  if (inFlightKey === key) return

  const token = ++armToken
  inFlightKey = key
  // Synchronous clear before the async read: a value left by an earlier View
  // would otherwise arm the wrong window while this one is still in flight.
  useStore.getState().clearPendingCompare()

  try {
    const { data, error } = await getWorkspaceMemberLastLeft({ documentId, memberId })
    // A second View started while this read was open, and it names another
    // document. Neither its toast nor its instant belongs to that reader now.
    if (token !== armToken) return
    // Error first: a transport failure also leaves `data` null, and a failed read
    // is not the same fact as this reader having no earlier visit.
    if (error) return

    const lastLeft = data?.last_connection_closed_at
    if (!lastLeft) {
      toast.Info('No earlier visit to compare against.')
      return
    }
    useStore.getState().setPendingCompare({
      kind: 'since',
      documentId,
      since: lastLeft,
      origin
    })
  } finally {
    if (token === armToken) inFlightKey = null
  }
}
