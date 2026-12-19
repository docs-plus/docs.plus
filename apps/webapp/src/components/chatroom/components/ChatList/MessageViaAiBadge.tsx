import { type AiAppProvenanceLabel, isAiAppProvenanceLabel } from '@docs.plus/app-trust'
import { useShowAiLabels } from '@hooks/useNotificationPreferences'
import { useAuthStore } from '@stores'
import { useQuery } from '@tanstack/react-query'
import type { TGroupedMsgRow } from '@types'
import { supabaseClient } from '@utils/supabase'

import { isViaAgent, resolveMessageAiLabel, ViaAiBadge } from './ViaAiBadge'

const MESSAGE_PROVENANCE_STALE_MS = 60_000
const PROVENANCE_BATCH_CHUNK_SIZE = 50

type PendingBrandEntry = {
  resolvers: Array<(brand: AiAppProvenanceLabel | null) => void>
}

const pendingByViewer = new Map<string, Map<string, PendingBrandEntry>>()

function flushViewerProvenanceBatch(viewerKey: string): void {
  const bucket = pendingByViewer.get(viewerKey)
  if (!bucket) return
  pendingByViewer.delete(viewerKey)

  const ids = Array.from(bucket.keys())
  if (ids.length === 0) return

  const settle = (resolved: Map<string, AiAppProvenanceLabel>) => {
    for (const [id, entry] of bucket) {
      const brand = resolved.get(id) ?? null
      for (const resolve of entry.resolvers) resolve(brand)
    }
  }

  if (typeof supabaseClient?.from !== 'function') {
    settle(new Map())
    return
  }

  void (async () => {
    const resolved = new Map<string, AiAppProvenanceLabel>()
    for (let i = 0; i < ids.length; i += PROVENANCE_BATCH_CHUNK_SIZE) {
      const chunk = ids.slice(i, i + PROVENANCE_BATCH_CHUNK_SIZE)
      try {
        const { data, error } = await supabaseClient
          .from('message_agent_provenance')
          .select('message_id, app_brand')
          .in('message_id', chunk)
        if (!error && Array.isArray(data)) {
          for (const row of data) {
            if (typeof row?.message_id === 'string' && isAiAppProvenanceLabel(row.app_brand)) {
              resolved.set(row.message_id, row.app_brand)
            }
          }
        }
      } catch {
        // Fail closed per chunk: unresolved rows stay on 'via AI'.
      }
    }
    settle(resolved)
  })()
}

function batchFetchMessageAgentBrand(
  viewerKey: string,
  messageId: string
): Promise<AiAppProvenanceLabel | null> {
  return new Promise((resolve) => {
    let bucket = pendingByViewer.get(viewerKey)
    const shouldSchedule = !bucket
    if (!bucket) {
      bucket = new Map()
      pendingByViewer.set(viewerKey, bucket)
    }
    const existing = bucket.get(messageId)
    if (existing) {
      existing.resolvers.push(resolve)
    } else {
      bucket.set(messageId, { resolvers: [resolve] })
    }
    if (shouldSchedule) {
      queueMicrotask(() => flushViewerProvenanceBatch(viewerKey))
    }
  })
}

/**
 * Resolves a message's AI badge label. RPC-loaded rows carry `app_brand` directly;
 * live `postgres_changes` rows show `'AI'` first and hydrate in a microtask-coalesced
 * RLS-gated batch lookup (keyed per viewer so auth switches never mix sessions).
 */
export function useMessageAiLabel(
  message: Pick<TGroupedMsgRow, 'id' | 'metadata' | 'app_brand' | 'status'>,
  showAiLabels: boolean
): AiAppProvenanceLabel | null {
  const viewerId = useAuthStore((s) => s.profile?.id)
  const viewerKey = viewerId ?? 'anon'
  const viaAgent = isViaAgent(message.metadata)
  const needsHydration =
    showAiLabels &&
    viaAgent &&
    message.app_brand === undefined &&
    Boolean(message.id) &&
    message.status !== 'pending'

  const { data: hydratedBrand } = useQuery({
    queryKey: ['message-agent-provenance', message.id, viewerKey],
    queryFn: () => batchFetchMessageAgentBrand(viewerKey, message.id),
    enabled: needsHydration,
    staleTime: MESSAGE_PROVENANCE_STALE_MS,
    retry: false
  })

  if (!showAiLabels) return null
  return resolveMessageAiLabel(message.metadata, message.app_brand, hydratedBrand)
}

/**
 * Leaf-scoped AI provenance badge so Realtime brand hydration and `show_ai_labels`
 * toggles re-render only the badge without replacing virtualized rows.
 */
export function MessageViaAiBadge({
  message,
  className
}: {
  message: Pick<TGroupedMsgRow, 'id' | 'metadata' | 'app_brand' | 'status'>
  className?: string
}) {
  const showAiLabels = useShowAiLabels()
  const aiLabel = useMessageAiLabel(message, showAiLabels)
  if (!aiLabel) return null
  return <ViaAiBadge label={aiLabel} className={className} />
}
