import { type AiAppProvenanceLabel, isAiAppProvenanceLabel } from '@docs.plus/app-trust'
import { aiAppBrandForLabel } from '@utils/aiAppBrands'
import { twMerge } from '@utils/twMerge'

export function isViaAgent(metadata: unknown): boolean {
  return (
    typeof metadata === 'object' &&
    metadata !== null &&
    (metadata as Record<string, unknown>).via_agent === true
  )
}

/** Resolves the visible AI provenance label for a chat message, or null for human messages. */
export function resolveMessageAiLabel(
  metadata: unknown,
  appBrand?: string | null,
  hydratedBrand?: string | null
): AiAppProvenanceLabel | null {
  if (isAiAppProvenanceLabel(appBrand)) return appBrand
  if (!isViaAgent(metadata)) return null
  if (isAiAppProvenanceLabel(hydratedBrand)) return hydratedBrand
  return 'AI'
}

/** Inline attribution badge rendered on chat messages posted by connected AI apps. */
export function ViaAiBadge({
  label = 'AI',
  className
}: {
  label?: AiAppProvenanceLabel
  className?: string
}) {
  const brand = aiAppBrandForLabel(label)
  const BrandIcon = brand?.component

  return (
    <span
      className={twMerge('text-base-content/60 inline-flex items-center gap-1 text-xs', className)}>
      <span aria-hidden="true" className="inline-flex items-center gap-1">
        {BrandIcon ? (
          <BrandIcon
            size={12}
            className="shrink-0"
            style={brand?.color ? { color: brand.color } : undefined}
          />
        ) : null}
        <span>via {label}</span>
      </span>
      <span className="sr-only">Posted via {label}</span>
    </span>
  )
}
