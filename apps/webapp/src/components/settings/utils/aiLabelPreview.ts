import type { AiAppProvenanceLabel } from '@docs.plus/app-trust'

export interface AiLabelPreview {
  selfLabel: AiAppProvenanceLabel | null
  othersLabel: AiAppProvenanceLabel
}

/** Projects the Settings dual preview ("What you see" vs "What others see") for a sample brand. */
export function resolveAiLabelPreview({
  showAiLabels,
  maskAiAppName,
  sampleBrand = 'Claude'
}: {
  showAiLabels: boolean
  maskAiAppName: boolean
  sampleBrand?: AiAppProvenanceLabel
}): AiLabelPreview {
  return {
    selfLabel: showAiLabels ? sampleBrand : null,
    othersLabel: maskAiAppName ? 'AI' : sampleBrand
  }
}
