import { twMerge } from '@utils/twMerge'

export function isViaAgent(metadata: unknown): boolean {
  return (
    typeof metadata === 'object' &&
    metadata !== null &&
    (metadata as Record<string, unknown>).via_agent === true
  )
}

/** Inline attribution badge rendered on chat messages posted by connected AI apps. */
export function ViaAiBadge({ className }: { className?: string }) {
  return (
    <span className={twMerge('text-base-content/60 text-xs', className)}>
      <span aria-hidden="true">via AI</span>
      <span className="sr-only">Posted via AI</span>
    </span>
  )
}
