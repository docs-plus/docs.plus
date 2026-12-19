import { type AiAppProvenanceLabel, isAiAppProvenanceLabel } from '@docs.plus/app-trust'

import type { StoreDocumentContext } from '../types/queue.types'
import type { VersionTrigger } from '../types/versionTrigger'

export interface VersionAttribution {
  commitMessage: string
  trigger: VersionTrigger | null
  triggeredBy: string | null
  viaApp: AiAppProvenanceLabel | null
  contributors: string[]
  forceKey?: string
}

/**
 * Only MCP saves may persist a verified `viaApp` brand; human/REST triggers or
 * unknown strings clamp to `null` so unverified labels never reach `"Documents"`.
 */
export const normalizePersistedViaApp = (
  trigger: string | null | undefined,
  viaApp: unknown
): AiAppProvenanceLabel | null =>
  trigger === 'mcp' && isAiAppProvenanceLabel(viaApp) ? viaApp : null

/**
 * Resolves the `viaApp` brand for an MCP actor on creation or live content apply.
 * Present actors default to `'AI'` when unverified; absent actors (service REST) stay `null`.
 */
export const resolveActorViaApp = (
  actor: { viaApp?: unknown } | null | undefined
): AiAppProvenanceLabel | null =>
  actor ? (isAiAppProvenanceLabel(actor.viaApp) ? actor.viaApp : 'AI') : null

/**
 * Extracts normalized version attribution once in the Database `store` hook.
 * Presence of `versionTriggeredBy` wins so an explicit `null` stays unattributed.
 */
export const resolveStoreAttribution = (
  context: StoreDocumentContext,
  commitMessage: string,
  contributors: string[]
): VersionAttribution => {
  const trigger: VersionTrigger = context.versionTrigger ?? 'websocket'
  const triggeredBy =
    'versionTriggeredBy' in context
      ? (context.versionTriggeredBy ?? null)
      : (context.user?.sub ?? null)
  const viaApp = normalizePersistedViaApp(trigger, context.versionViaApp)
  const forceKey = context.versionForceKey

  return {
    commitMessage,
    trigger,
    triggeredBy,
    viaApp,
    contributors,
    ...(forceKey ? { forceKey } : {})
  }
}
